import { reportError } from '../errorReports.ts'
import { parseCardScope } from '../../shared/cardScope.ts'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  getTableName,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { db, type Db } from './index.ts'
import * as t from './schema.ts'
import { extractAssetIds } from '../assets.ts'
import type { Pin } from '../pinState.ts'
import { AGENT_ROLES, roleByAgentName } from '../../shared/agents.ts'
import { framePageId } from '../../shared/pages.ts'
import type { AttestationRow } from '../../shared/designCompleteness.ts'
import { isCommunityCategory } from '../../shared/types.ts'
import { storedLinkAccess, type CanvasRole, type LinkAccess } from '../../shared/canvasRole.ts'
import { MAX_COMPONENT_HISTORY } from '../../shared/components.ts'
import type { ComponentDef, ComponentSnapshot, LibraryComponent } from '../../shared/components.ts'
import type { DesignToken, TokenType } from '../../shared/designTokens.ts'
import { parseRunnerPick } from '../../shared/agentRunner.ts'
import { byStack } from '../../shared/frameStack.ts'
import { frameMountSource } from '../../shared/mountPages.ts'
import { unloadHtml } from '../frameHtml.ts'
import { definitionSerial, restingHtml } from '../frameRest.ts'
import { WorkBudgetError } from '../workBudget.ts'
import type {
  ActivityItem,
  ActorKind,
  AgentTask,
  Canvas,
  DeletedPage,
  DesignDecision,
  ElementComment,
  Frame,
  FrameVersion,
  FrameVersionInfo,
  GuidelineDoc,
  MemoryProposal,
  MemoryReference,
  PageSnapshot,
  RepoCardKind,
  RepoCardPayload,
  TaskFeedback,
} from '../../shared/types.ts'

/**
 * Write-through persistence: the in-memory maps stay the source of truth and
 * the hot path; every committed mutation is mirrored here asynchronously.
 * Nothing on the live path (presence, cursors, reveal ticks) awaits the DB.
 */

/** the pool, or one open transaction: what a write that may join a transaction runs on */
type Exec = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

/* the writes nobody awaits, while they run: what `settleWrites` waits for */
const unawaitedWrites = new Set<Promise<unknown>>()

function swallow(p: Promise<unknown>) {
  const write = p.catch((err: unknown) => reportError(err, { where: 'db.write' }))
  unawaitedWrites.add(write)
  void write.finally(() => unawaitedWrites.delete(write))
}

/* the writes a caller awaits (a copy, a comment that must land before what names it), while they
   run: `settleWrites` waits for them too, since the request that started one may have gone (its
   client disconnected) while its handler still awaits the write */
const awaitedWrites = new Set<Promise<unknown>>()

function awaited<T>(p: Promise<T>): Promise<T> {
  const settled = p.then(
    () => undefined,
    () => undefined,
  )
  awaitedWrites.add(settled)
  void settled.finally(() => awaitedWrites.delete(settled))
  return p
}

/* Frames at rest (server/frameRest.ts): the HTML of a frame's row, and of a version of it,
   holds each component instance as a reference, rendered from its component when the frame
   is read. What a frame is stored as depends on its canvas's components, which the store
   holds: the server hands them over (server/index.ts). Without that (a script, a test of
   this file alone) HTML is stored as given. */
let componentsOf: ((canvasId: string) => readonly ComponentDef[] | undefined) | undefined

/** Store frames at rest as references into these components: `components(canvasId)` is
 *  what the canvas has now, undefined for a canvas whose frames are stored as given (one
 *  on an actor, one the store does not hold). */
export function restFramesThrough(components: (canvasId: string) => readonly ComponentDef[] | undefined) {
  componentsOf = components
}

/* Definitions the database holds as they stand: what boot read, and every one whose write
   has landed. A reference is only as good as the row it renders from after a restart, so
   an instance of a definition not in here is stored written out. */
const storedDefs = new WeakSet<ComponentDef>()

const isStored = (def: ComponentDef) => storedDefs.has(def)

/* What a frame's HTML was last stored as, by a hash of that HTML and the state of its canvas's
   definitions: a write that changed no HTML (a move, a rename, a sign-off, a version of the
   same document) does not parse the frame again. */
const MAX_KEPT_RESTING = 300
const keptResting = new Map<string, string>()

function restingKey(
  canvasId: string,
  html: string,
  defs: readonly ComponentDef[],
  stored: (def: ComponentDef) => boolean,
) {
  const state = defs.map((def) => `${definitionSerial(def)}${stored(def) ? '' : '!'}`).join(',')
  return createHash('sha1').update(`${canvasId}\u0000${state}\u0000${html}`).digest('base64')
}

/** A frame's HTML as its row keeps it. Never fails a save: out of budget, or anything the
 *  engine trips over, the rendered HTML is stored, which is always a form a read accepts. */
function atRest(canvasId: string, html: string, defs = componentsOf?.(canvasId), stored = isStored): string {
  if (!defs || !html) return html
  try {
    const key = restingKey(canvasId, html, defs, stored)
    const kept = keptResting.get(key)
    if (kept !== undefined) return kept
    const resting = restingHtml(html, defs, { stored })
    keptResting.set(key, resting)
    if (keptResting.size > MAX_KEPT_RESTING) keptResting.delete(keptResting.keys().next().value ?? '')
    return resting
  } catch (error) {
    if (!(error instanceof WorkBudgetError)) console.error('[db] a frame could not be made compact', canvasId, error)
    return html
  }
}

/** every mutable canvas column but the access and listing ones, so insert and upsert can't drift apart */
function canvasColumns(c: Canvas) {
  return {
    name: c.name,
    pages: c.pages ?? null,
    guides: c.guides?.length ? c.guides : null,
    tokenThemes: c.tokenThemes?.length ? c.tokenThemes : null,
    copyCount: c.copyCount ?? 0,
    thumbnailFrameId: c.thumbnailFrameId ?? null,
    previewFrameId: c.previewFrameId ?? null,
    projectId: c.projectId ?? null,
    updatedAt: c.updatedAt,
  }
}

/** Who may open the canvas: written when the row is made and when one of them changes
 *  (`writeCanvasAccess`), never by a content save, so a change made in the database is not put
 *  back by the next edit. */
function accessColumns(c: Canvas) {
  return {
    ownerId: c.ownerId ?? null,
    linkAccess: storedLinkAccess(c.linkAccess) ?? null,
    workspaceId: c.workspaceId ?? null,
    folderId: c.folderId ?? null,
  }
}

/** Its Community listing: written when the row is made and when the listing changes
 *  (`writeCanvasListing`, `writeCanvasAccess`), never by a content save, like the access columns. */
function listingColumns(c: Canvas) {
  return {
    publishedAt: c.publishedAt ?? null,
    description: c.description ?? null,
    category: c.category ?? null,
  }
}

/** A canvas's row as it is first made: every column. */
function insertColumns(c: Canvas) {
  return {
    id: c.id,
    ...canvasColumns(c),
    ...listingColumns(c),
    ...accessColumns(c),
    createdAt: c.createdAt,
  }
}

/** The canvas's content columns; its row is made with every column the first time. */
export function saveCanvas(c: Canvas) {
  /* the row as committed now: a later operation may change the canvas and be undone before a
     queued or retried write runs */
  const row = insertColumns(c)
  const set = canvasColumns(c)
  queueRowWrite(t.canvases, c.id, c.id, () =>
    db.insert(t.canvases).values(row).onConflictDoUpdate({ target: t.canvases.id, set }),
  )
}

export async function saveCanvasTrash(
  id: string,
  previous: number | undefined,
  deletedAt: number | null,
  deletedBy: string | null,
) {
  const rows = await inRowOrder(t.canvases, id, id, () =>
    db
      .update(t.canvases)
      .set({ deletedAt, deletedBy })
      .where(
        and(
          eq(t.canvases.id, id),
          previous === undefined ? isNull(t.canvases.deletedAt) : eq(t.canvases.deletedAt, previous),
        ),
      )
      .returning({ id: t.canvases.id }),
  )
  return rows.length > 0
}

/** A canvas's deleted pages (soft delete, CHE-5306). Kept off `saveCanvas` so
 * the many ordinary canvas writes cannot overwrite the column. */
export function saveDeletedPages(canvasId: string, pages: DeletedPage[]) {
  /* in the canvas row's order, so a canvas delete waits for it */
  queueRowWrite(t.canvases, canvasId, canvasId, () =>
    db
      .update(t.canvases)
      .set({ deletedPages: pages.length ? pages : null })
      .where(eq(t.canvases.id, canvasId)),
  )
}

/** Ledger rows of a write that has no frame to carry them (a page restored empty). Like `saveDeletedPages`, it
 * is fire and forget: a failed write is logged, and the mirror already holds the row. */
export function savePageAuthors(authors: PageAuthorInput[]) {
  if (!authors.length) return
  rememberAuthors(authors)
  swallow(db.transaction((tx) => insertAuthors(tx, authors)))
}

/** A change of who may open a canvas: the columns named, as they are to be. */
export interface CanvasAccessChange {
  ownerId?: string
  linkAccess?: LinkAccess
  workspaceId?: string | null
  folderId?: string | null
  /** take it out of the Community gallery too */
  unlist?: true
}

/** Write a change of the canvas's access (its owner, share link, workspace or folder) now, and
 *  only the columns it names: awaited by the store before memory changes (server/accessReads.ts
 *  `accessWrite`). A canvas with no row fails, so the change is refused rather than lost.
 *
 *  The workspace the canvas ends up in is read under a share lock, so a change of its link-sharing
 *  policy (server/workspaces.ts) waits for this write or this one for it: a link is never opened in
 *  a workspace that has stopped sharing (that fails), and a canvas moved into one loses its open
 *  link (`linkClosed`) and its gallery listing (`unlisted`) in the same write. */
export async function writeCanvasAccess(
  canvasId: string,
  change: CanvasAccessChange,
): Promise<{ linkClosed: boolean; unlisted: boolean }> {
  return db.transaction(async (tx) => {
    /* rows are locked workspace, folder, canvas: the order a workspace's sharing policy takes
       its row and its canvases' in (server/workspaces.ts `setLinkSharing`), so the two never
       wait on each other. Which workspace is read first, without a lock */
    const [filed] = await tx
      .select({ workspaceId: t.canvases.workspaceId })
      .from(t.canvases)
      .where(eq(t.canvases.id, canvasId))
    if (!filed) throw new Error(`canvas ${canvasId} has no row`)
    const workspaceId = change.workspaceId !== undefined ? change.workspaceId : filed.workspaceId
    const [workspace] = workspaceId
      ? await tx
          .select({ linkSharing: t.workspaces.linkSharing })
          .from(t.workspaces)
          .where(eq(t.workspaces.id, workspaceId))
          .for('share')
      : []
    /* a folder it is filed in is held too: one deleted meanwhile takes no canvas
       (server/folders.ts `deleteFolder` takes the same row) */
    if (change.folderId) await holdFolder(tx, change.folderId)
    const [row] = await tx
      .select({ workspaceId: t.canvases.workspaceId, linkAccess: t.canvases.linkAccess })
      .from(t.canvases)
      .where(eq(t.canvases.id, canvasId))
      .for('update')
    if (!row) throw new Error(`canvas ${canvasId} has no row`)
    /* moved between the two reads: the policy read above is another workspace's */
    if (change.workspaceId === undefined && row.workspaceId !== filed.workspaceId)
      throw new Error(`canvas ${canvasId} changed workspace while its access was written`)
    const { linkAccess, unlist, ...rest } = change
    const stored = linkAccess !== undefined ? (storedLinkAccess(linkAccess) ?? null) : row.linkAccess
    const closed = workspace?.linkSharing === 'off'
    if (closed && linkAccess !== undefined && stored) throw new Error(`workspace ${workspaceId} does not share links`)
    const linkClosed = closed && !!stored
    const set = {
      ...rest,
      ...(linkAccess !== undefined || linkClosed ? { linkAccess: linkClosed ? null : stored } : {}),
      ...(unlist || closed ? { publishedAt: null, description: null, category: null } : {}),
    }
    await tx.update(t.canvases).set(set).where(eq(t.canvases.id, canvasId))
    return { linkClosed, unlisted: !!unlist || closed }
  })
}

/** Give an unowned canvas its owner, now, only while its row has none: false when another claim
 *  (or a change made in the database) got there first. */
export async function claimCanvasRow(canvasId: string, ownerId: string): Promise<boolean> {
  const rows = await db
    .update(t.canvases)
    .set({ ownerId })
    .where(and(eq(t.canvases.id, canvasId), isNull(t.canvases.ownerId)))
    .returning({ id: t.canvases.id })
  return rows.length > 0
}

/** Make a new canvas's row now, with every column: awaited before the canvas is handed out, so
 *  every canvas a request can see has a row to decide its access from. */
export function insertCanvas(c: Canvas): Promise<unknown> {
  const row = insertColumns(c)
  return awaited(inRowOrder(t.canvases, c.id, c.id, () => insertCanvasRow(row)))
}

/* a canvas made in a folder holds the folder's row as a move into it does (`writeCanvasAccess`),
   so one deleted since the request checked it takes no canvas */
function insertCanvasRow(row: ReturnType<typeof insertColumns>): Promise<unknown> {
  const { folderId } = row
  if (!folderId) return db.insert(t.canvases).values(row)
  return db.transaction(async (tx) => {
    await holdFolder(tx, folderId)
    await tx.insert(t.canvases).values(row)
  })
}

/** Hold a folder's row for the transaction, so it is not deleted under a canvas being filed in it
 *  (server/folders.ts `deleteFolder` takes the same row); one already gone fails the write. */
async function holdFolder(tx: Pick<Db, 'select'>, folderId: string): Promise<void> {
  const [folder] = await tx.select({ id: t.folders.id }).from(t.folders).where(eq(t.folders.id, folderId)).for('share')
  if (!folder) throw new Error(`folder ${folderId} is gone`)
}

/** List a canvas in the Community gallery or describe it again (keeping its first listing date),
 *  or take it out (null), now: the listing columns only, awaited by the store before memory
 *  changes (server/accessReads.ts `accessWrite`). Returns when it was first listed. A canvas with
 *  no row fails. A listing in a workspace that has stopped sharing beyond the team fails too: the
 *  workspace's policy is read under a share lock taken before the canvas's row lock, the order
 *  closing a workspace's sharing takes them in (server/workspaces.ts `setLinkSharing`), so the two
 *  wait for each other rather than deadlock; a canvas moved meanwhile fails. */
export async function writeCanvasListing(
  canvasId: string,
  listing: { description: string | null; category: string } | null,
): Promise<number | null> {
  return db.transaction(async (tx) => {
    const [filed] = await tx
      .select({ workspaceId: t.canvases.workspaceId })
      .from(t.canvases)
      .where(eq(t.canvases.id, canvasId))
    if (!filed) throw new Error(`canvas ${canvasId} has no row`)
    if (listing && filed.workspaceId) {
      const [workspace] = await tx
        .select({ linkSharing: t.workspaces.linkSharing })
        .from(t.workspaces)
        .where(eq(t.workspaces.id, filed.workspaceId))
        .for('share')
      if (workspace?.linkSharing === 'off')
        throw new Error(`workspace ${filed.workspaceId} does not share beyond the team`)
    }
    const [row] = await tx
      .select({ workspaceId: t.canvases.workspaceId, publishedAt: t.canvases.publishedAt })
      .from(t.canvases)
      .where(eq(t.canvases.id, canvasId))
      .for('update')
    if (!row) throw new Error(`canvas ${canvasId} has no row`)
    if (listing && row.workspaceId !== filed.workspaceId) throw new Error(`canvas ${canvasId} moved while listed`)
    const publishedAt = listing ? (row.publishedAt ?? Date.now()) : null
    await tx
      .update(t.canvases)
      .set({ publishedAt, description: listing?.description ?? null, category: listing?.category ?? null })
      .where(eq(t.canvases.id, canvasId))
    return publishedAt
  })
}

/** Delete a canvas's row and its invites now, after the row's queued saves: what deleting a canvas
 *  awaits before it answers, so nobody keeps access to it. The rest of what it held goes with
 *  `deleteCanvas`. */
export function deleteCanvasRow(canvasId: string, previousTrashTime: number): Promise<boolean> {
  return inRowOrder(t.canvases, canvasId, canvasId, () =>
    removeCanvasRow(canvasId, () => eq(t.canvases.deletedAt, previousTrashTime)),
  )
}

function removeCanvasRow(canvasId: string, eligible?: (tx: Exec) => SQL | undefined): Promise<boolean> {
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(t.canvases)
      .where(and(eq(t.canvases.id, canvasId), eligible?.(tx)))
      .returning({ id: t.canvases.id })
    if (!removed.length) return false
    await tx.delete(t.canvasMembers).where(eq(t.canvasMembers.canvasId, canvasId))
    return true
  })
}

/** Persist a newly duplicated canvas as one unit. Unlike ordinary live edits,
 * duplication must not report success until every copied row is durable. */
export function saveCanvasCopy(c: Canvas, authors: PageAuthorInput[] = []): Promise<void> {
  return awaited(writeCanvasCopy(c, authors))
}

async function writeCanvasCopy(c: Canvas, authors: PageAuthorInput[]): Promise<void> {
  /* a copy's frames are stored as they are in memory, written out: making every frame of a
     canvas compact in one turn is the whole-canvas work this server never does at once
     (2026-11-11). Each goes compact on its own first write; a read takes either form */
  await db.transaction(async (tx) => {
    if (c.folderId) await holdFolder(tx, c.folderId)
    await tx.insert(t.canvases).values(insertColumns(c))
    await insertAuthors(tx, authors)

    if (c.frames.length) {
      await tx.insert(t.frames).values(
        c.frames.map((frame) => ({
          id: frame.id,
          canvasId: frame.canvasId,
          pageId: frame.pageId ?? null,
          name: frame.name,
          x: frame.x,
          y: frame.y,
          width: frame.width,
          height: frame.height,
          html: frame.html,
          createdAt: frame.createdAt,
          updatedAt: frame.updatedAt,
          updatedBy: frame.updatedBy,
          demo: frame.demo ?? null,
          hidden: frame.hidden ?? null,
          locked: frame.locked ?? null,
          lockEpoch: frame.lockEpoch ?? null,
          lockAttestationId: frame.lockAttestationId ?? null,
          lockedBy: frame.lockedBy ?? null,
          lockedAt: frame.lockedAt ?? null,
          lockReason: frame.lockReason ?? null,
          nonScreenReason: frame.nonScreenReason ?? null,
          z: frame.z ?? null,
          rotation: frame.rotation ?? null,
        })),
      )
    }

    if (c.guidelines?.length) {
      await tx.insert(t.guidelines).values(
        c.guidelines.map((doc) => ({
          canvasId: c.id,
          name: doc.name,
          markdown: doc.markdown,
          title: doc.title ?? null,
          updatedAt: doc.updatedAt,
          updatedBy: doc.updatedBy,
          x: doc.x ?? null,
          y: doc.y ?? null,
        })),
      )
    }

    if (c.components?.length) {
      await tx.insert(t.components).values(c.components.map((def) => componentRow(c.id, def)))
      const revisions = c.components.flatMap((def) => revisionRows(c.id, def.id, def.history))
      for (let at = 0; at < revisions.length; at += REVISION_INSERT_BATCH) {
        await tx
          .insert(t.componentRevisions)
          .values(revisions.slice(at, at + REVISION_INSERT_BATCH))
          .onConflictDoNothing()
      }
    }
    if (c.tokens?.length) {
      await tx.insert(t.designTokens).values(c.tokens.map((token) => tokenRow(c.id, token)))
    }

    if (c.references?.length) {
      await tx.insert(t.memoryReferences).values(
        c.references.map((ref) => ({
          id: ref.id,
          canvasId: c.id,
          frameId: ref.frameId,
          title: ref.title,
          html: ref.html,
          width: ref.width,
          height: ref.height,
          pinnedBy: ref.pinnedBy,
          pinnedAt: ref.pinnedAt,
        })),
      )
    }

    const refs = c.frames.flatMap((frame) =>
      [...extractAssetIds(frame.html)].map((assetId) => ({ assetId, frameId: frame.id })),
    )
    if (refs.length) await tx.insert(t.assetRefs).values(refs)
  })
  rememberAuthors(authors)
  for (const def of c.components ?? []) {
    noteRevisionsFiled(c.id, def.id, def.history)
    storedDefs.add(def)
  }
}

/** An invite's role: null stands for edit. */
function storedMemberRole(role: CanvasRole): string | null {
  return role === 'edit' ? null : role
}

/* An invite is written now, and the store awaits it before memory changes, like every access
   change (server/accessReads.ts `accessWrite`). */

export async function saveMember(
  canvasId: string,
  userId: string,
  addedBy: string,
  addedAt: number,
  role: CanvasRole,
): Promise<void> {
  await db
    .insert(t.canvasMembers)
    .values({ canvasId, userId, role: storedMemberRole(role), addedBy, addedAt })
    .onConflictDoNothing()
}

export async function saveMemberRole(canvasId: string, userId: string, role: CanvasRole): Promise<void> {
  await db
    .update(t.canvasMembers)
    .set({ role: storedMemberRole(role) })
    .where(and(eq(t.canvasMembers.canvasId, canvasId), eq(t.canvasMembers.userId, userId)))
}

export async function deleteMember(canvasId: string, userId: string): Promise<void> {
  await db
    .delete(t.canvasMembers)
    .where(and(eq(t.canvasMembers.canvasId, canvasId), eq(t.canvasMembers.userId, userId)))
}

/** Account deletion: the canvases only this person can reach, as the rows say: they own it, it is
 *  in no workspace and nobody else is invited. */
export async function readCanvasesOnlyFor(userId: string): Promise<string[]> {
  const othersInvited = db
    .select({ canvasId: t.canvasMembers.canvasId })
    .from(t.canvasMembers)
    .where(and(eq(t.canvasMembers.canvasId, t.canvases.id), ne(t.canvasMembers.userId, userId)))
  const rows = await db
    .select({ id: t.canvases.id })
    .from(t.canvases)
    .where(and(eq(t.canvases.ownerId, userId), isNull(t.canvases.workspaceId), notExists(othersInvited)))
  return rows.map((row) => row.id)
}

/** Account deletion: delete the canvas's row and invites, only while it is still theirs alone (as
 *  `readCanvasesOnlyFor` found it): a move into a workspace or an invite made meanwhile keeps it.
 *  False when it kept it. */
export function deleteCanvasRowOnlyFor(canvasId: string, userId: string): Promise<boolean> {
  return inRowOrder(t.canvases, canvasId, canvasId, () =>
    removeCanvasRow(canvasId, (tx) => {
      const othersInvited = tx
        .select({ canvasId: t.canvasMembers.canvasId })
        .from(t.canvasMembers)
        .where(and(eq(t.canvasMembers.canvasId, t.canvases.id), ne(t.canvasMembers.userId, userId)))
      return and(eq(t.canvases.ownerId, userId), isNull(t.canvases.workspaceId), notExists(othersInvited))
    }),
  )
}

/** Account deletion: take the person off every canvas they are invited to. Returns those canvases. */
export async function deleteMemberships(userId: string): Promise<string[]> {
  const rows = await db
    .delete(t.canvasMembers)
    .where(eq(t.canvasMembers.userId, userId))
    .returning({ canvasId: t.canvasMembers.canvasId })
  return rows.map((row) => row.canvasId)
}

function componentRow(canvasId: string, def: ComponentDef) {
  return {
    canvasId,
    id: def.id,
    name: def.name,
    description: def.description,
    template: def.template,
    css: def.css,
    rawCss: def.rawCss,
    head: def.head,
    props: def.props,
    slots: def.slots,
    rev: def.rev,
    renderRev: def.renderRev ?? null,
    mainFrameId: def.mainFrameId,
    code: def.code ?? null,
    source: def.source ?? null,
    status: def.status ?? ('active' as const),
    deletedAt: def.deletedAt ?? null,
    deletedBy: def.deletedBy ?? null,
    createdAt: def.createdAt,
    updatedAt: def.updatedAt,
    updatedBy: def.updatedBy,
  }
}

/*
 * Writes to one component row go one at a time, and only the latest state waits: a create
 * saves a blank definition and then the filled one, and on a pooled connection two
 * fire-and-forget upserts land in either order. The blank one landing last left a hollow
 * row that the next boot loaded as the component (2026-11-11: 236 definitions, 7%). A write
 * that fails is retried while nothing newer waits, and logged when it gives up.
 */
interface RowQueue {
  next: (() => Promise<unknown>) | undefined
  drained: Promise<void>
}

const componentWrites = new Map<string, RowQueue>()
/** components whose last write was given up: memory holds what their rows lack, until a later write lands */
const componentsUnfiled = new Set<string>()

/** How long to wait before each retry of a failed component or row write. */
const WRITE_RETRIES_MS = [500, 5_000, 30_000]

/* a retry waiting out its delay: shutdown cuts the wait short, so the write gets its last try */
const retryWaits = new Set<() => void>()
let draining = false

const pause = (ms: number) =>
  draining
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          retryWaits.delete(wake)
          resolve()
        }
        const timer = setTimeout(wake, ms)
        retryWaits.add(wake)
      })

function queueComponentWrite(canvasId: string, id: string, write: () => Promise<unknown>) {
  const key = `${canvasId}\0${id}`
  const queued = componentWrites.get(key)
  if (queued) {
    queued.next = write
    return
  }
  const queue: RowQueue = { next: write, drained: Promise.resolve() }
  componentWrites.set(key, queue)
  queue.drained = drainComponentWrites(key, queue)
}

async function drainComponentWrites(key: string, queue: RowQueue) {
  try {
    for (let write = queue.next; write; write = queue.next) {
      queue.next = undefined
      await writeWithRetries(key, write, queue)
    }
  } finally {
    componentWrites.delete(key)
  }
}

async function writeWithRetries(key: string, write: () => Promise<unknown>, queue: RowQueue) {
  for (let attempt = 0; ; attempt++) {
    try {
      await write()
      componentsUnfiled.delete(key)
      return
    } catch (error) {
      const wait = WRITE_RETRIES_MS[attempt]
      /* a newer state is waiting: it replaces this one, so this one need not land (nor is given up) */
      noteFailedWrite('components', !queue.next && wait === undefined)
      if (queue.next) return
      if (wait === undefined) {
        console.error(`[db] component write failed for good: ${key.replace('\0', '/')}`)
        reportError(error, { where: 'db.components.write_lost' })
        componentsUnfiled.add(key)
        return
      }
      console.error(`[db] component write failed, retrying in ${wait}ms: ${key.replace('\0', '/')}`, error)
      await pause(wait)
      if (queue.next) return
    }
  }
}

/** Is a component write of this canvas queued, in flight, or given up with no later one landed?
 *  Then memory holds revisions the table does not have. */
export function componentWritePending(canvasId: string): boolean {
  const prefix = `${canvasId}\0`
  for (const key of componentWrites.keys()) if (key.startsWith(prefix)) return true
  for (const key of componentsUnfiled) if (key.startsWith(prefix)) return true
  return false
}

/** Every queued component write, settled: what a canvas delete waits for (so a queued save
 *  cannot put a row back afterwards), and what a test awaits. */
export function pendingComponentWrites(canvasId?: string): Promise<unknown> {
  const prefix = canvasId === undefined ? '' : `${canvasId}\0`
  return Promise.allSettled(
    [...componentWrites].filter(([key]) => key.startsWith(prefix)).map(([, queue]) => queue.drained),
  )
}

/*
 * Background row writes. Memory has the change already; the row follows, and nobody awaits it.
 * Writes to one row (one table, one key) run one at a time, in the order they were made: two
 * quick saves of a task could otherwise race on the pool and leave the older one in the table.
 * A write that fails is tried again after each of WRITE_RETRIES_MS (a shutdown cuts the
 * waits short) before the row's next write runs, so a retry never lands over a newer state.
 * Each queued write carries its canvas, so deleting a canvas can wait for its rows' writes
 * instead of having one put a row back afterwards.
 */
interface QueuedWrite {
  canvasId: string | undefined
  write: Promise<unknown>
}

const rowWrites = new Map<string, QueuedWrite>()

/* Failed writes since boot, by table (`/healthz/store`): `failed` counts every try that
   failed, `gaveUp` the writes that failed their last try and are only in memory now. */
const writeFailures = new Map<string, { failed: number; gaveUp: number }>()

function noteFailedWrite(table: string, gaveUp: boolean) {
  const counts = writeFailures.get(table) ?? { failed: 0, gaveUp: 0 }
  counts.failed++
  if (gaveUp) counts.gaveUp++
  writeFailures.set(table, counts)
}

/** Failed database writes since boot, by table, for `/healthz/store`. */
export function writeFailureCounts(): Record<string, { failed: number; gaveUp: number }> {
  return Object.fromEntries(writeFailures)
}

/** Write a row in the background: after the earlier writes queued for the same row, retried
 *  when it fails. `id` names the row within its table. */
function queueRowWrite(table: PgTable, id: string, canvasId: string | undefined, write: () => Promise<unknown>): void {
  void startRowWrite(table, id, canvasId, write)
}

/** `queueRowWrite` for a caller that also follows the write (a frame purge waits for a comment's). */
function startRowWrite(table: PgTable, id: string, canvasId: string | undefined, write: () => Promise<unknown>) {
  const name = getTableName(table)
  const queued = inRowOrder(table, id, canvasId, () => writeRow(name, id, canvasId, write))
  swallow(queued)
  return queued
}

/** Rows whose last background write was given up (`table\0id` -> its canvas): memory holds what
 *  the row lacks, until a later write of it lands. */
const rowsUnfiled = new Map<string, string | undefined>()

/** Run `write` in the row's order: after the writes queued for it so far, before later ones.
 *  Its result is the caller's, a failure included; the row's next write runs either way. An
 *  awaited write (a page copy, a comment that must land) goes through here once, not retried. */
function inRowOrder<T>(table: PgTable, id: string, canvasId: string | undefined, write: () => Promise<T>): Promise<T> {
  const key = `${getTableName(table)}\0${id}`
  const result = (rowWrites.get(key)?.write ?? Promise.resolve()).then(write)
  const settled = result.then(
    () => undefined,
    () => undefined,
  )
  rowWrites.set(key, { canvasId, write: settled })
  void settled.finally(() => rowWrites.get(key)?.write === settled && rowWrites.delete(key))
  return result
}

async function writeRow(table: string, id: string, canvasId: string | undefined, write: () => Promise<unknown>) {
  const key = `${table}\0${id}`
  for (let attempt = 0; ; attempt++) {
    try {
      await write()
      rowsUnfiled.delete(key)
      return
    } catch (error) {
      const wait = WRITE_RETRIES_MS[attempt]
      noteFailedWrite(table, wait === undefined)
      if (wait === undefined) {
        console.error(`[db] ${table} write failed for good: ${id}`)
        reportError(error, { where: `db.${table}.write_lost`, canvasId })
        rowsUnfiled.set(key, canvasId)
        return
      }
      console.error(`[db] ${table} write failed, retrying in ${wait}ms: ${id}`, error)
      await pause(wait)
    }
  }
}

/** Settles once every row write queued so far for this canvas (in `table`, or any) has, its
 *  retries included. */
function pendingRowWrites(canvasId: string, table?: PgTable): Promise<unknown> {
  const prefix = table ? `${getTableName(table)}\0` : ''
  return Promise.allSettled(
    [...rowWrites].filter(([key, q]) => q.canvasId === canvasId && key.startsWith(prefix)).map(([, q]) => q.write),
  )
}

/*
 * A component's earlier revisions are rows of component_revisions, written once each: a
 * save sends the small `components` row and only the revisions not yet filed, where the
 * row used to carry all twenty and was rewritten whole on every change (2026-11: 1 GB of
 * table for 135 MB of content). `revisionsFiled` is the newest revision of each component
 * known to be a row (what was read when its canvas's revisions were loaded, then every write
 * that landed); the inserts are ON CONFLICT DO NOTHING besides, so a revision is never
 * written over.
 *
 * Revisions are read per canvas when something needs them (`readComponentRevisions`, through
 * `store.loadRevisions`), not at boot. Until a canvas's are read, memory's history of its
 * components holds only what was added since, and the store says so (`historyWhole` false): a
 * save then files what it carries and nothing else. It neither prunes the older rows nor drops
 * them for a definition made again under its id, both of which judge by a whole history.
 */
const revisionsFiled = new Map<string, number>()

/** most revision rows in one insert: nine parameters each, well under the protocol's 65,535 */
const REVISION_INSERT_BATCH = 500

const componentKey = (canvasId: string, id: string) => `${canvasId}\0${id}`

function revisionRows(canvasId: string, componentId: string, history: readonly ComponentSnapshot[]) {
  return history.map((entry) => ({
    canvasId,
    componentId,
    rev: entry.rev,
    renderRev: entry.renderRev ?? null,
    template: entry.template,
    rawCss: entry.rawCss,
    head: entry.head,
    props: entry.props,
    savedAt: entry.savedAt,
    savedBy: entry.savedBy,
  }))
}

function noteRevisionsFiled(canvasId: string, id: string, history: readonly ComponentSnapshot[]) {
  const newest = history.at(-1)
  if (newest) revisionsFiled.set(componentKey(canvasId, id), newest.rev)
  else revisionsFiled.delete(componentKey(canvasId, id))
}

function forgetRevisionsFiled(canvasId: string) {
  const prefix = componentKey(canvasId, '')
  for (const key of revisionsFiled.keys()) if (key.startsWith(prefix)) revisionsFiled.delete(key)
}

/** A canvas's component revisions as the table keeps them: component id -> its revisions,
 *  oldest first, the newest `MAX_COMPONENT_HISTORY` of each. */
export async function readComponentRevisions(canvasId: string): Promise<Map<string, ComponentSnapshot[]>> {
  const rows = await db
    .select()
    .from(t.componentRevisions)
    .where(eq(t.componentRevisions.canvasId, canvasId))
    .orderBy(t.componentRevisions.rev)
  const histories = new Map<string, ComponentSnapshot[]>()
  for (const { canvasId: _canvasId, componentId, renderRev, ...kept } of rows) {
    const entry: ComponentSnapshot = renderRev == null ? kept : { ...kept, renderRev }
    const history = histories.get(componentId)
    if (history) history.push(entry)
    else histories.set(componentId, [entry])
  }
  forgetRevisionsFiled(canvasId)
  for (const [id, history] of histories) {
    const kept = history.slice(-MAX_COMPONENT_HISTORY)
    histories.set(id, kept)
    noteRevisionsFiled(canvasId, id, kept)
  }
  return histories
}

const ofComponent = (canvasId: string, id: string) =>
  and(eq(t.componentRevisions.canvasId, canvasId), eq(t.componentRevisions.componentId, id))

/** `historyWhole`: the definition's history holds every revision the table keeps (its canvas's
 *  revisions were read, or it has none); false files what it carries and leaves the rest. */
export function saveComponent(canvasId: string, def: ComponentDef, historyWhole: boolean) {
  const row = componentRow(canvasId, def)
  const { canvasId: _canvasId, id: _id, createdAt: _createdAt, ...set } = row
  const { history } = def
  const key = componentKey(canvasId, def.id)
  /* inside the row's queue, so revisions are filed in the order their saves were made */
  queueComponentWrite(canvasId, def.id, async () => {
    const upsert = (on: Pick<typeof db, 'insert'>) =>
      on
        .insert(t.components)
        .values(row)
        .onConflictDoUpdate({ target: [t.components.canvasId, t.components.id], set })
    if (!historyWhole) {
      /* the canvas's revisions are not in memory: what this history added is filed, the rest left as it is */
      await db.transaction(async (tx) => {
        await upsert(tx)
        if (history.length)
          await tx
            .insert(t.componentRevisions)
            .values(revisionRows(canvasId, def.id, history))
            .onConflictDoNothing()
      })
      storedDefs.add(def)
      return
    }
    const filed = revisionsFiled.get(key)
    /* at or behind a revision already filed: this is not the definition those rows were
       kept for (one made again under its id), so they go rather than answer for it */
    const restarted = filed !== undefined && def.rev <= filed
    const added = restarted || filed === undefined ? history : history.filter((entry) => entry.rev > filed)
    if (!added.length && !restarted) {
      await upsert(db)
      storedDefs.add(def)
      return
    }
    await db.transaction(async (tx) => {
      await upsert(tx)
      if (restarted) await tx.delete(t.componentRevisions).where(ofComponent(canvasId, def.id))
      if (!added.length) return
      await tx
        .insert(t.componentRevisions)
        .values(revisionRows(canvasId, def.id, added))
        .onConflictDoNothing()
      /* memory keeps the newest MAX_COMPONENT_HISTORY: the table keeps the same ones */
      const oldest = history[0]!.rev
      await tx
        .delete(t.componentRevisions)
        .where(and(ofComponent(canvasId, def.id), lt(t.componentRevisions.rev, oldest)))
    })
    noteRevisionsFiled(canvasId, def.id, history)
    storedDefs.add(def)
  })
}

export function deleteComponent(canvasId: string, id: string) {
  queueComponentWrite(canvasId, id, async () => {
    await db.transaction(async (tx) => {
      await tx.delete(t.components).where(and(eq(t.components.canvasId, canvasId), eq(t.components.id, id)))
      await tx.delete(t.componentRevisions).where(ofComponent(canvasId, id))
    })
    revisionsFiled.delete(componentKey(canvasId, id))
  })
}

export function saveLibraryComponent(snapshot: LibraryComponent) {
  const row = { ...snapshot, code: snapshot.code ?? null, nested: snapshot.nested ?? null }
  const { canvasId: _canvasId, id: _id, ...set } = row
  queueRowWrite(t.libraryComponents, `${row.canvasId}\0${row.id}`, row.canvasId, () =>
    db
      .insert(t.libraryComponents)
      .values(row)
      .onConflictDoUpdate({ target: [t.libraryComponents.canvasId, t.libraryComponents.id], set }),
  )
}

export function deleteLibraryComponent(canvasId: string, id: string) {
  queueRowWrite(t.libraryComponents, `${canvasId}\0${id}`, canvasId, () =>
    db
      .delete(t.libraryComponents)
      .where(and(eq(t.libraryComponents.canvasId, canvasId), eq(t.libraryComponents.id, id))),
  )
}

export async function loadLibraryComponents(): Promise<LibraryComponent[]> {
  const rows = await db.select().from(t.libraryComponents).orderBy(t.libraryComponents.name)
  return rows.map(({ code, nested, ...row }) => ({ ...row, ...(code ? { code } : {}), ...(nested ? { nested } : {}) }))
}

export function saveGuideline(canvasId: string, doc: GuidelineDoc) {
  const row = {
    canvasId,
    name: doc.name,
    markdown: doc.markdown,
    title: doc.title ?? null,
    updatedAt: doc.updatedAt,
    updatedBy: doc.updatedBy,
    x: doc.x ?? null,
    y: doc.y ?? null,
  }
  queueRowWrite(t.guidelines, `${canvasId}\0${doc.name}`, canvasId, () =>
    db
      .insert(t.guidelines)
      .values(row)
      .onConflictDoUpdate({
        target: [t.guidelines.canvasId, t.guidelines.name],
        set: {
          markdown: row.markdown,
          title: row.title,
          updatedAt: row.updatedAt,
          updatedBy: row.updatedBy,
          x: row.x,
          y: row.y,
        },
      }),
  )
}

export function deleteGuideline(canvasId: string, name: string) {
  queueRowWrite(t.guidelines, `${canvasId}\0${name}`, canvasId, () =>
    db.delete(t.guidelines).where(and(eq(t.guidelines.canvasId, canvasId), eq(t.guidelines.name, name))),
  )
}

function tokenRow(canvasId: string, token: DesignToken) {
  return {
    canvasId,
    name: token.name,
    type: token.type,
    value: token.value,
    themes: token.themes && Object.keys(token.themes).length ? token.themes : null,
    description: token.description ?? null,
    order: token.order,
    updatedAt: token.updatedAt,
    updatedBy: token.updatedBy,
  }
}

/* Writes to one token run in order (queueRowWrite): a rename followed by an edit of the
   same row must not let the earlier write land last on a pooled connection. */
function queueTokenWrite(canvasId: string, name: string, write: () => Promise<unknown>) {
  queueRowWrite(t.designTokens, `${canvasId}\0${name}`, canvasId, write)
}

export function saveToken(canvasId: string, token: DesignToken) {
  const row = tokenRow(canvasId, token)
  queueTokenWrite(canvasId, token.name, () =>
    db
      .insert(t.designTokens)
      .values(row)
      .onConflictDoUpdate({
        target: [t.designTokens.canvasId, t.designTokens.name],
        set: {
          type: row.type,
          value: row.value,
          themes: row.themes,
          description: row.description,
          order: row.order,
          updatedAt: row.updatedAt,
          updatedBy: row.updatedBy,
        },
      }),
  )
}

export function deleteToken(canvasId: string, name: string) {
  queueTokenWrite(canvasId, name, () =>
    db.delete(t.designTokens).where(and(eq(t.designTokens.canvasId, canvasId), eq(t.designTokens.name, name))),
  )
}

/* Append-only doc history: a snapshot per save, '' marks a deletion. */
const MAX_GUIDELINE_VERSIONS = 50

export function saveGuidelineVersion(canvasId: string, name: string, markdown: string, by: string, at: number) {
  /* one id for every try, so a retry after a failed trim does not file the snapshot twice */
  const version = { id: nanoid(10), canvasId, name, markdown, savedAt: at, savedBy: by }
  queueRowWrite(t.guidelineVersions, `${canvasId}\0${name}`, canvasId, () => appendGuidelineVersion(version))
}

async function appendGuidelineVersion(version: typeof t.guidelineVersions.$inferInsert) {
  const { canvasId, name } = version
  await db.insert(t.guidelineVersions).values(version).onConflictDoNothing()
  const excess = await db
    .select({ id: t.guidelineVersions.id })
    .from(t.guidelineVersions)
    .where(and(eq(t.guidelineVersions.canvasId, canvasId), eq(t.guidelineVersions.name, name)))
    .orderBy(desc(t.guidelineVersions.savedAt))
    .offset(MAX_GUIDELINE_VERSIONS)
  if (excess.length) {
    await db.delete(t.guidelineVersions).where(
      inArray(
        t.guidelineVersions.id,
        excess.map((e) => e.id),
      ),
    )
  }
}

/** Newest first. Cold path — read straight from the database on demand. */
export function listGuidelineVersions(canvasId: string, name: string) {
  return db
    .select()
    .from(t.guidelineVersions)
    .where(and(eq(t.guidelineVersions.canvasId, canvasId), eq(t.guidelineVersions.name, name)))
    .orderBy(desc(t.guidelineVersions.savedAt))
}

/* Design memory: single-shot writes, like guidelines. */
export function saveReference(canvasId: string, ref: MemoryReference) {
  queueRowWrite(t.memoryReferences, ref.id, canvasId, () =>
    db
      .insert(t.memoryReferences)
      .values({
        id: ref.id,
        canvasId,
        frameId: ref.frameId,
        title: ref.title,
        html: ref.html,
        width: ref.width,
        height: ref.height,
        pinnedBy: ref.pinnedBy,
        pinnedAt: ref.pinnedAt,
      })
      .onConflictDoNothing(),
  )
}

export function deleteReference(id: string) {
  queueRowWrite(t.memoryReferences, id, undefined, () =>
    db.delete(t.memoryReferences).where(eq(t.memoryReferences.id, id)),
  )
}

export function saveDecision(canvasId: string, d: DesignDecision) {
  const row = {
    id: d.id,
    canvasId,
    text: d.text,
    summary: d.summary ?? null,
    source: d.source,
    frameId: d.frameId ?? null,
    fromName: d.from,
    agentName: d.agentName ?? null,
    at: d.at,
    distilledAt: d.distilledAt ?? null,
  }
  queueRowWrite(t.decisions, row.id, canvasId, () =>
    db
      .insert(t.decisions)
      .values(row)
      .onConflictDoUpdate({ target: t.decisions.id, set: { summary: row.summary, distilledAt: row.distilledAt } }),
  )
}

export function saveProposal(canvasId: string, p: MemoryProposal) {
  const row = {
    id: p.id,
    canvasId,
    guideName: p.guideName,
    guideTitle: p.guideTitle ?? null,
    rule: p.rule,
    rationale: p.rationale,
    basedOn: p.basedOn.join(','),
    at: p.at,
    status: p.status,
    resolvedBy: p.resolvedBy ?? null,
    resolvedAt: p.resolvedAt ?? null,
  }
  queueRowWrite(t.memoryProposals, row.id, canvasId, () =>
    db
      .insert(t.memoryProposals)
      .values(row)
      .onConflictDoUpdate({
        target: t.memoryProposals.id,
        set: { status: row.status, resolvedBy: row.resolvedBy, resolvedAt: row.resolvedAt },
      }),
  )
}

/* ------------------------------------------------------------------ */
/* Frame fence (CHE-9399 step 1)                                      */
/* ------------------------------------------------------------------ */

/* A purge must not race a frame write on its way to the database. `fenceFrame` raises a fence on one
   frame: every top-level frame writer checks it ONCE, on entry, before its first await. A fenced write
   waits for `fence.outcome`: `kept` runs it as it would have run, `purged` drops it. A write admitted
   before the fence (or called with a transaction: it inherits its caller's admission) finishes whole,
   and `settleFrameWrites` waits for it. Nothing in this block deletes a row. */

export type FrameFenceOutcome = 'kept' | 'purged'

export interface FrameFence {
  readonly frameId: string
  /** settles `kept` on `release()`, `purged` on `forgetFrame` */
  readonly outcome: Promise<FrameFenceOutcome>
  release(): void
}

/** a keyed frame write refused because its frame was purged while it waited */
export class FramePurgedError extends Error {
  readonly frameId: string
  constructor(frameId: string) {
    super(`frame ${frameId} was purged`)
    this.frameId = frameId
    this.name = 'FramePurgedError'
  }
}

/** `settleFrameWrites` gave up; nothing has been deleted */
export class SettleTimeout extends Error {
  readonly frameId: string
  readonly timeoutMs: number
  constructor(frameId: string, timeoutMs: number) {
    super(`frame ${frameId} still has writes in flight after ${timeoutMs} ms`)
    this.frameId = frameId
    this.timeoutMs = timeoutMs
    this.name = 'SettleTimeout'
  }
}

const SETTLE_TIMEOUT_MS = 30_000

type OpenFence = FrameFence & { settle: (outcome: FrameFenceOutcome) => void }
const fences = new Map<string, OpenFence>()
/** frames a purge has finished with; for the life of the process a later writer for one drops */
const purgedFrames = new Set<string>()
/** admitted top-level frame writes, per frame, until each settles; a held write is not here */
const frameWritesInFlight = new Map<string, Set<Promise<unknown>>>()
/** comment writes per frame: read-only, no fence and no hold, so a comment write is never delayed or dropped */
const commentWritesByFrame = new Map<string, number>()
const commentWritePromises = new Map<string, Set<Promise<unknown>>>()

export function fenceFrame(frameId: string): FrameFence {
  const open = fences.get(frameId)
  if (open) return open
  let settle!: (outcome: FrameFenceOutcome) => void
  const outcome = new Promise<FrameFenceOutcome>((resolve) => (settle = resolve))
  const fence: OpenFence = {
    frameId,
    outcome,
    settle,
    release() {
      if (fences.get(frameId) === fence) fences.delete(frameId)
      settle('kept')
    },
  }
  fences.set(frameId, fence)
  return fence
}

/** the fence a writer must wait for, if one is up; a purged frame answers `purged` at once */
function fenceGate(frameId: string): Promise<FrameFenceOutcome> | undefined {
  if (purgedFrames.has(frameId)) return Promise.resolve('purged')
  return fences.get(frameId)?.outcome
}

function track(registry: Map<string, Set<Promise<unknown>>>, frameId: string, write: Promise<unknown>) {
  const set = registry.get(frameId) ?? new Set<Promise<unknown>>()
  registry.set(frameId, set)
  set.add(write)
  const done = () => {
    set.delete(write)
    if (set.size === 0 && registry.get(frameId) === set) registry.delete(frameId)
  }
  write.then(done, done)
}

/** Admission for a top-level frame writer: runs `write` now when no fence is up (registered until it
 *  settles), else waits for the fence. Resolves `undefined` when the write was dropped. */
function admit<T>(frameId: string, write: () => Promise<T>): Promise<T | undefined> {
  const gate = fenceGate(frameId)
  if (!gate) {
    const running = write()
    track(frameWritesInFlight, frameId, running)
    return running
  }
  return gate.then((outcome) => (outcome === 'kept' ? admit(frameId, write) : undefined))
}

/** Wait until every write admitted for the frame has settled: its registry, its version queue and its
 *  comment writes. A debounce still pending is cleared (it stays dirty, so the idle sweep writes it if
 *  the fence is kept). Rejects with `SettleTimeout` when they do not end in time. */
export async function settleFrameWrites(
  frameId: string,
  { timeoutMs = SETTLE_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<void> {
  const timer = frameTimers.get(frameId)
  if (timer) clearTimeout(timer)
  frameTimers.delete(frameId)
  const waits = [
    ...(frameWritesInFlight.get(frameId) ?? []),
    ...(commentWritePromises.get(frameId) ?? []),
    ...(versionWrites.has(frameId) ? [versionWrites.get(frameId)!.queued] : []),
  ]
  let timeout: NodeJS.Timeout | undefined
  const expired = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new SettleTimeout(frameId, timeoutMs)), timeoutMs)
  })
  try {
    await Promise.race([Promise.allSettled(waits), expired])
  } finally {
    clearTimeout(timeout)
  }
}

/** Called only by the purge's finalizer: held writers drop, a later writer for the frame drops, and
 *  nothing is left for the idle sweep or `retryFrameWrite` to write again. */
export function forgetFrame(frameId: string): void {
  purgedFrames.add(frameId)
  const timer = frameTimers.get(frameId)
  if (timer) clearTimeout(timer)
  frameTimers.delete(frameId)
  dirtyFrames.delete(frameId)
  writesInFlight.delete(frameId)
  pendingAuthors.delete(frameId)
  versionWrites.delete(frameId)
  const open = fences.get(frameId)
  fences.delete(frameId)
  open?.settle('purged')
}

/** how many writes for comments anchored on this frame are on their way to the database */
export function commentWritesPending(frameId: string): number {
  return commentWritesByFrame.get(frameId) ?? 0
}

function trackCommentWrite(frameId: string | null | undefined, write: Promise<unknown>) {
  if (!frameId) return
  commentWritesByFrame.set(frameId, (commentWritesByFrame.get(frameId) ?? 0) + 1)
  track(commentWritePromises, frameId, write)
  const done = () => {
    const left = (commentWritesByFrame.get(frameId) ?? 1) - 1
    if (left > 0) commentWritesByFrame.set(frameId, left)
    else commentWritesByFrame.delete(frameId)
  }
  write.then(done, done)
}

/** what persist still holds for one frame (a read-only view for tests and the purge's final check) */
export function frameWriteState(frameId: string) {
  return {
    dirty: dirtyFrames.has(frameId),
    timer: frameTimers.has(frameId),
    inFlight: writesInFlight.has(frameId),
    versions: versionWrites.has(frameId),
  }
}

/* Streaming appends update a frame's html on every chunk — debounce per frame
   so the DB sees one row write per burst, not one per keystroke of the reveal. */
const frameTimers = new Map<string, NodeJS.Timeout>()
const FRAME_DEBOUNCE_MS = 400

/** the `frames` row of a new frame */
function frameInsertRow(frame: Frame) {
  return {
    id: frame.id,
    canvasId: frame.canvasId,
    pageId: frame.pageId ?? null,
    name: frame.name,
    x: frame.x,
    y: frame.y,
    width: frame.width,
    height: frame.height,
    html: frame.html,
    createdAt: frame.createdAt,
    updatedAt: frame.updatedAt,
    updatedBy: frame.updatedBy,
    demo: frame.demo ?? null,
    hidden: frame.hidden ?? null,
    locked: frame.locked ?? null,
    lockEpoch: frame.lockEpoch ?? null,
    lockAttestationId: frame.lockAttestationId ?? null,
    lockedBy: frame.lockedBy ?? null,
    lockedAt: frame.lockedAt ?? null,
    lockReason: frame.lockReason ?? null,
    nonScreenReason: frame.nonScreenReason ?? null,
    z: frame.z ?? null,
    rotation: frame.rotation ?? null,
  }
}

/** Persist a duplicated page as one unit: the canvas's new page list and
 * every copied frame land together or not at all, so a copy is never half
 * there after a crash. Like saveCanvasCopy, success means durable. */
export function savePageCopy(
  c: Canvas,
  frames: Frame[],
  beforeCommit?: () => void,
  /** the ledger rows of the copy, read at the commit so a writer that landed meanwhile is inherited too */
  authors: () => PageAuthorInput[] = () => [],
): Promise<void> {
  return awaited(copyPage(c, frames, beforeCommit, authors))
}

/* in the canvas row's order (it writes the row): an older queued save, a retry included, must
   not land over the copy's page list, nor the copy over a newer save */
function copyPage(
  c: Canvas,
  frames: Frame[],
  beforeCommit: (() => void) | undefined,
  authors: () => PageAuthorInput[],
): Promise<void> {
  return inRowOrder(t.canvases, c.id, c.id, () => writePageCopy(c, frames, beforeCommit, authors))
}

async function writePageCopy(
  c: Canvas,
  frames: Frame[],
  beforeCommit: (() => void) | undefined,
  authors: () => PageAuthorInput[],
): Promise<void> {
  let written: PageAuthorInput[] = []
  await db.transaction(async (tx) => {
    await tx.update(t.canvases).set(canvasColumns(c)).where(eq(t.canvases.id, c.id))
    written = authors()
    await insertAuthors(tx, written)
    if (!frames.length) return beforeCommit?.()
    await tx.insert(t.frames).values(frames.map(frameInsertRow))
    const refs = frames.flatMap((frame) =>
      [...extractAssetIds(frame.html)].map((assetId) => ({ assetId, frameId: frame.id })),
    )
    if (refs.length) await tx.insert(t.assetRefs).values(refs)
    /* the last word before the rows become durable: a throw here rolls the whole copy back */
    beforeCommit?.()
  })
  rememberAuthors(written)
}

/** One landing receipt (a `ledger_landings` row). */
export type LandingReceipt = typeof t.ledgerLandings.$inferSelect

/** Persist a landing as one unit (CHE-9448 A5): the copied frames (as given, `locked` included), their asset
 *  refs and the receipt commit together or not at all. The canvas row is touched only to move `updated_at`
 *  forward (GREATEST), never rewritten, so a `saveCanvas` of other pages committed meanwhile keeps its pages.
 *  Success means durable. Hooks are the failure-path seams: `afterFirstFrame` runs after the first frame
 *  insert, `beforeCommit` after everything else; a throw from either rolls the whole landing back. */
export async function saveLanding(
  canvasId: string,
  now: number,
  frames: Frame[],
  receipt: LandingReceipt,
  hooks: { afterFirstFrame?: () => void | Promise<void>; beforeCommit?: () => void | Promise<void> } = {},
): Promise<void> {
  await db.transaction(async (tx) => {
    for (const [i, frame] of frames.entries()) {
      await tx.insert(t.frames).values(frameInsertRow(frame))
      if (i === 0) await hooks.afterFirstFrame?.()
    }
    const refs = frames.flatMap((frame) =>
      [...extractAssetIds(frame.html)].map((assetId) => ({ assetId, frameId: frame.id })),
    )
    if (refs.length) await tx.insert(t.assetRefs).values(refs)
    await tx.insert(t.ledgerLandings).values({ ...receipt, canvasId })
    await tx
      .update(t.canvases)
      .set({ updatedAt: sql`GREATEST(${t.canvases.updatedAt}, ${now})` })
      .where(eq(t.canvases.id, canvasId))
    await hooks.beforeCommit?.()
  })
}

export async function findLanding(
  canvasId: string,
  mergeSha: string,
  lockPath: string,
): Promise<LandingReceipt | undefined> {
  const [row] = await db
    .select()
    .from(t.ledgerLandings)
    .where(
      and(
        eq(t.ledgerLandings.canvasId, canvasId),
        eq(t.ledgerLandings.mergeSha, mergeSha),
        eq(t.ledgerLandings.lockPath, lockPath),
      ),
    )
  return row
}

/** A canvas's receipts, newest first. */
export function landingsFor(canvasId: string): Promise<LandingReceipt[]> {
  return db
    .select()
    .from(t.ledgerLandings)
    .where(eq(t.ledgerLandings.canvasId, canvasId))
    .orderBy(desc(t.ledgerLandings.createdAt), desc(t.ledgerLandings.mergeSha))
}

/** Write the frame now and resolve once it is on disk, for a caller that
 *  must write something naming the frame's content afterwards. */
/* Frames whose latest state is not yet in the database, by write
   generation: marked on every save, cleared only once a write that started
   at the latest generation succeeds. A frame stays dirty through its
   debounce, its write in flight and a failed write, and a dirty frame keeps
   its canvas loaded (store.evictIdle) — dropping it would lose the only
   copy, or reload the stored row over a newer one still being written. */
const dirtyFrames = new Map<string, number>()

/** writes of a frame on their way to the database, counted */
const writesInFlight = new Map<string, number>()

function markDirty(frameId: string) {
  dirtyFrames.set(frameId, (dirtyFrames.get(frameId) ?? 0) + 1)
}

export async function saveFrameNow(f: Frame): Promise<void> {
  if (purgedFrames.has(f.id)) return
  markDirty(f.id)
  const existing = frameTimers.get(f.id)
  if (existing) clearTimeout(existing)
  frameTimers.delete(f.id)
  await admit(f.id, () => writeFrame(f))
}

export function saveFrame(f: Frame, immediate = false) {
  if (purgedFrames.has(f.id)) return
  markDirty(f.id)
  const existing = frameTimers.get(f.id)
  if (existing) clearTimeout(existing)
  if (immediate) {
    frameTimers.delete(f.id)
    swallow(admit(f.id, () => writeFrame(f)))
    return
  }
  /* entered while fenced: no timer (settle would clear it and nothing would reschedule). The save waits
   * on the fence: `kept` schedules it as a normal debounce, `purged` drops it. The frame stays dirty
   * meanwhile, so it is not evicted. Repeated calls collapse into one timer when they resume. */
  const gate = fenceGate(f.id)
  if (gate) {
    swallow(gate.then((outcome) => (outcome === 'kept' ? saveFrame(f) : undefined)))
    return
  }
  frameTimers.set(
    f.id,
    setTimeout(() => {
      frameTimers.delete(f.id)
      swallow(admit(f.id, () => writeFrame(f))) // f is mutated in place by the store, so the ref holds the latest state
    }, FRAME_DEBOUNCE_MS),
  )
}

async function writeFrame(f: Frame, exec: Exec = db) {
  writesInFlight.set(f.id, (writesInFlight.get(f.id) ?? 0) + 1)
  try {
    await writeFrameRow(f, exec)
  } catch (error) {
    /* not given up: the frame stays dirty, and the idle sweep writes it again (retryFrameWrite) */
    noteFailedWrite('frames', false)
    throw error
  } finally {
    const left = (writesInFlight.get(f.id) ?? 1) - 1
    if (left > 0) writesInFlight.set(f.id, left)
    else writesInFlight.delete(f.id)
  }
}

async function writeFrameRow(f: Frame, exec: Exec) {
  /* a reference needs its definition's row: the canvas's queued component writes go first,
     and the frame is read once they have landed, as it stands then */
  if (componentsOf?.(f.canvasId)?.length) {
    const wasDirty = dirtyFrames.has(f.id)
    await pendingComponentWrites(f.canvasId)
    /* deleted while this waited (its frame, or its whole canvas): the row must not come back */
    if ((wasDirty && !dirtyFrames.has(f.id)) || !componentsOf(f.canvasId)) return
  }
  const generation = dirtyFrames.get(f.id)
  const html = f.html
  const row = { ...frameRowOf(f), html: atRest(f.canvasId, html) }
  const { id, createdAt, ...set } = row
  /* Second line of the frame lock (the first is `store.updateFrame`): when the
     stored row and this frame are both locked in the same lock epoch, html, width
     and height keep their stored values, decided inside the one upsert statement.
     An unlock saved with its next edit carries `locked: false` and lands whole. An
     unlock that never reached the row (its save was cancelled by an immediate
     relock) shows as a higher `lock_epoch`: the content written between the two
     locks is the attested content and lands with the relock. */
  const keepWhileLocked = (column: typeof t.frames.html | typeof t.frames.width | typeof t.frames.height) =>
    sql`CASE WHEN ${t.frames.locked} IS TRUE AND excluded.locked IS TRUE AND COALESCE(${t.frames.lockEpoch}, 0) = COALESCE(excluded.lock_epoch, 0) THEN ${column} ELSE excluded.${sql.identifier(column.name)} END`
  await withAuthors(f.id, exec, (tx) =>
    tx
      .insert(t.frames)
      .values(row)
      .onConflictDoUpdate({
        target: t.frames.id,
        set: {
          ...set,
          html: keepWhileLocked(t.frames.html),
          width: keepWhileLocked(t.frames.width),
          height: keepWhileLocked(t.frames.height),
        },
      }),
  )
  /* a save made while this one was in flight keeps the frame dirty */
  if (exec === db && dirtyFrames.get(f.id) === generation) dirtyFrames.delete(f.id)
  await syncAssetRefs(f, html, exec)
}

function frameRowOf(f: Frame) {
  return {
    id: f.id,
    canvasId: f.canvasId,
    pageId: f.pageId ?? null,
    name: f.name,
    x: f.x,
    y: f.y,
    width: f.width,
    height: f.height,
    html: f.html,
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
    updatedBy: f.updatedBy,
    demo: f.demo ?? null,
    hidden: f.hidden ?? null,
    locked: f.locked ?? null,
    lockEpoch: f.lockEpoch ?? null,
    lockAttestationId: f.lockAttestationId ?? null,
    lockedBy: f.lockedBy ?? null,
    lockedAt: f.lockedAt ?? null,
    lockReason: f.lockReason ?? null,
    nonScreenReason: f.nonScreenReason ?? null,
    z: f.z ?? null,
    rotation: f.rotation ?? null,
    approval: f.approval ?? null,
    deletedAt: f.deletedAt ?? null,
    archiveOrigin: f.archiveOrigin ?? null,
  }
}

/** A frame whose latest state is not yet stored: waiting on its debounce,
 *  its write in flight, or its write failed. Its canvas must stay loaded. */
export function frameWritePending(frameId: string): boolean {
  return dirtyFrames.has(frameId)
}

/** Write again a dirty frame with nothing scheduled or in flight: one whose
 *  write failed. The idle sweep calls this for the frames that keep their
 *  canvas from being dropped. */
export function retryFrameWrite(f: Frame) {
  const gate = fenceGate(f.id)
  if (gate) {
    swallow(gate.then((outcome) => (outcome === 'kept' ? retryFrameWrite(f) : undefined)))
    return
  }
  if (dirtyFrames.has(f.id) && !frameTimers.has(f.id) && !writesInFlight.has(f.id)) saveFrame(f)
}

/** Move a frame to another page without touching its html, for a frame
 *  whose canvas is not loaded (store.init's repair of an orphaned frame). */
export function saveFramePage(frameId: string, pageId: string) {
  /* not retried: the frame's own saves are not in the row queue, so a retry could land over a
     later move of it. A repair that failed runs again at the next boot. */
  swallow(admit(frameId, () => writeFramePage(frameId, pageId)))
}

async function writeFramePage(frameId: string, pageId: string) {
  await withAuthors(frameId, db, (tx) => tx.update(t.frames).set({ pageId }).where(eq(t.frames.id, frameId)))
}

/** A frame moved into or out of the trash, without its html (which may not be loaded). */
export function saveFrameTrash(f: Frame) {
  swallow(admit(f.id, () => writeFrameTrash(f)))
}

async function writeFrameTrash(f: Frame) {
  await withAuthors(f.id, db, (tx) =>
    tx
      .update(t.frames)
      .set({ deletedAt: f.deletedAt ?? null, pageId: f.pageId ?? null, updatedAt: f.updatedAt })
      .where(eq(t.frames.id, f.id)),
  )
}

/* G4 author ledger (page_authors), append-only (CHE-7082). The store queues a ledger row in the same tick
   as the write it records; every frame row write (save, trash, page move) takes the rows pending for its
   frame and commits them in one transaction with the frame. A failed commit puts the rows back and leaves
   the frame row as it was, so the next write or flush retries both and a frame state is never durable
   without the writers that produced it. This module has no update or delete of page_authors. */
const pendingAuthors = new Map<string, (typeof t.pageAuthors.$inferInsert)[]>()

/** Row writes of one frame run one after another, so a write that fails puts its ledger rows back before the
 *  next one takes them; two overlapping writes can never land the frame without the rows of the first. */
const authorChains = new Map<string, Promise<unknown>>()

/** Run `work` with the frame's pending ledger rows inserted in the same transaction; keep the rows on failure.
 *  With `exec` already a transaction the rows join it and the job runs at once, outside the per-frame queue. */
function withAuthors(frameId: string, exec: Exec, work: (tx: Exec) => Promise<unknown>) {
  const job = async () => {
    const authors = pendingAuthors.get(frameId) ?? []
    pendingAuthors.delete(frameId)
    const write = async (tx: Exec) => {
      await tx.insert(t.pageAuthors).values(authors).onConflictDoNothing()
      await work(tx)
    }
    try {
      /* no rows pending: the plain write, as before the ledger; else rows and frame commit together */
      if (!authors.length) await work(exec)
      else if (exec === db) await db.transaction(write)
      else await write(exec)
    } catch (err) {
      pendingAuthors.set(frameId, [...authors, ...(pendingAuthors.get(frameId) ?? [])])
      throw err
    }
  }
  if (exec !== db) return job()
  const run = (authorChains.get(frameId) ?? Promise.resolve()).then(job)
  const tail = run.catch(() => undefined)
  authorChains.set(frameId, tail)
  void tail.then(() => {
    if (authorChains.get(frameId) === tail) authorChains.delete(frameId)
  })
  return run
}

/** ids per query when frame html is read by id */
const HTML_READ_BATCH = 200

/** The html of these frames, for store.loadPages; a frame with no row is left out. */
export async function loadFrameHtml(frameIds: readonly string[]): Promise<Map<string, string>> {
  const html = new Map<string, string>()
  for (let at = 0; at < frameIds.length; at += HTML_READ_BATCH) {
    const ids = frameIds.slice(at, at + HTML_READ_BATCH)
    const rows = await db
      .select({ id: t.frames.id, html: t.frames.html })
      .from(t.frames)
      .where(inArray(t.frames.id, ids))
    for (const row of rows) html.set(row.id, row.html)
  }
  return html
}

/** One frame's html, for a render of a frame whose canvas is not loaded. */
export async function loadOneFrameHtml(frameId: string): Promise<string | undefined> {
  const [row] = await db.select({ html: t.frames.html }).from(t.frames).where(eq(t.frames.id, frameId))
  return row?.html
}

const frameMetaColumns = {
  id: t.frames.id,
  canvasId: t.frames.canvasId,
  pageId: t.frames.pageId,
  name: t.frames.name,
  x: t.frames.x,
  y: t.frames.y,
  width: t.frames.width,
  height: t.frames.height,
  createdAt: t.frames.createdAt,
  updatedAt: t.frames.updatedAt,
  updatedBy: t.frames.updatedBy,
  demo: t.frames.demo,
  hidden: t.frames.hidden,
  locked: t.frames.locked,
  lockEpoch: t.frames.lockEpoch,
  lockAttestationId: t.frames.lockAttestationId,
  lockedBy: t.frames.lockedBy,
  lockedAt: t.frames.lockedAt,
  lockReason: t.frames.lockReason,
  nonScreenReason: t.frames.nonScreenReason,
  z: t.frames.z,
  rotation: t.frames.rotation,
  approval: t.frames.approval,
  deletedAt: t.frames.deletedAt,
  archiveOrigin: t.frames.archiveOrigin,
  // Project only a mount tag. Keep the full document on disk until its page is opened.
  mountTag: sql<
    string | null
  >`substring(${t.frames.html} from ${String.raw`(?i)(<meta(?=[[:space:]])[^>]*[[:space:]]name[[:space:]]*=[[:space:]]*["'](?:doop-extension-mount|doop-mount|doop-missing-screen)["'][^>]*>)`})`,
}

/* Frame design history: one row per burst boundary (see actions.ts), newest
   kept to MAX_FRAME_VERSIONS per frame. Appends are fire-and-forget like every
   other write; reads happen only when someone opens the history. */
const MAX_FRAME_VERSIONS = 50

/* A version write reads the newest row before it inserts, so a frame's
   deletion must queue behind its pending writes (and they behind each
   other), or a late insert could put back history the delete just removed.
   One queue per frame; deleteCanvas waits for every frame of the canvas. */
const versionWrites = new Map<string, { canvasId: string; queued: Promise<unknown> }>()

function queueVersionWrite(frameId: string, canvasId: string, work: () => Promise<unknown>) {
  const previous = versionWrites.get(frameId)?.queued ?? Promise.resolve()
  const queued = previous.then(work, work)
  versionWrites.set(frameId, { canvasId, queued })
  swallow(queued.finally(() => versionWrites.get(frameId)?.queued === queued && versionWrites.delete(frameId)))
}

/** A version is stored like a frame's row: its instances as references, made when its turn
 *  to be written comes, once the canvas's queued component writes have landed (a reference
 *  needs its definition's row). A preview or a restore renders them from the components as
 *  they are then. */
export function saveFrameVersion(version: FrameVersion) {
  const gate = fenceGate(version.frameId)
  if (gate) {
    swallow(gate.then((outcome) => outcome === 'kept' && saveFrameVersion(version)))
    return
  }
  queueVersionWrite(version.frameId, version.canvasId, async () => {
    if (componentsOf?.(version.canvasId)?.length) await pendingComponentWrites(version.canvasId)
    await appendFrameVersion({ ...version, html: atRest(version.canvasId, version.html) })
  })
}

/** Settles once every queued version write the filter picks has landed. */
function pendingVersionWrites(pick: (frameId: string, canvasId: string) => boolean) {
  const queued = [...versionWrites].filter(([frameId, e]) => pick(frameId, e.canvasId)).map(([, e]) => e.queued)
  return Promise.allSettled(queued)
}

async function appendFrameVersion(version: FrameVersion) {
  /* a burst that ended where it began (an edit typed and reverted) would
     snapshot the same state twice — the newest row already holds it. Size
     counts: the same document at another frame size is a state of its own */
  const [latest] = await db
    .select({ html: t.frameVersions.html, width: t.frameVersions.width, height: t.frameVersions.height })
    .from(t.frameVersions)
    .where(eq(t.frameVersions.frameId, version.frameId))
    .orderBy(desc(t.frameVersions.savedAt))
    .limit(1)
  if (latest && latest.html === version.html && latest.width === version.width && latest.height === version.height)
    return
  await db.insert(t.frameVersions).values({
    id: version.id,
    frameId: version.frameId,
    canvasId: version.canvasId,
    html: version.html,
    width: version.width,
    height: version.height,
    savedAt: version.savedAt,
    savedBy: version.savedBy,
    savedByKind: version.savedByKind ?? null,
  })
  const excess = await db
    .select({ id: t.frameVersions.id })
    .from(t.frameVersions)
    .where(eq(t.frameVersions.frameId, version.frameId))
    .orderBy(desc(t.frameVersions.savedAt))
    .offset(MAX_FRAME_VERSIONS)
  if (excess.length) {
    await db.delete(t.frameVersions).where(
      inArray(
        t.frameVersions.id,
        excess.map((e) => e.id),
      ),
    )
  }
}

export type FrameWriteKeyRow = {
  versionId: string
  payloadHash: string
  result: { updatedAt: number; htmlBytes: number }
}

/** The stored answer of an earlier write under this key, if one committed. */
export async function findFrameWriteKey(frameId: string, key: string): Promise<FrameWriteKeyRow | undefined> {
  const [row] = await db
    .select({
      versionId: t.frameWriteKeys.versionId,
      payloadHash: t.frameWriteKeys.payloadHash,
      result: t.frameWriteKeys.result,
    })
    .from(t.frameWriteKeys)
    .where(and(eq(t.frameWriteKeys.frameId, frameId), eq(t.frameWriteKeys.key, key)))
  return row
}

/** Commit a keyed frame write as one unit: the key row, the frame row (html and
 *  size) and the named version land together or not at all. Resolves to the
 *  earlier row, writing nothing, when the key is already taken (a writer that
 *  got past the in-process arbiter, or another instance). */
export async function commitKeyedFrameWrite(
  frame: Frame,
  write: {
    key: string
    payloadHash: string
    versionId: string
    versionName?: string
    savedByKind: ActorKind
    /** the version as the write produced it: the frame is live and may have moved on during the commit */
    version: { html: string; width: number; height: number; savedAt: number; savedBy: string }
    result: FrameWriteKeyRow['result']
  },
): Promise<FrameWriteKeyRow | undefined> {
  const gate = fenceGate(frame.id)
  if (gate) {
    return gate.then((outcome) => {
      if (outcome === 'purged') throw new FramePurgedError(frame.id)
      return commitKeyedFrameWrite(frame, write)
    })
  }
  /* any pending debounced write holds the very state committed below */
  const timer = frameTimers.get(frame.id)
  if (timer) clearTimeout(timer)
  frameTimers.delete(frame.id)
  /* admitted: the whole transaction is registered, and its nested writeFrame(frame, tx) never checks the fence */
  const committed = db.transaction(async (tx) => {
    const [claimed] = await tx
      .insert(t.frameWriteKeys)
      .values({
        frameId: frame.id,
        key: write.key,
        payloadHash: write.payloadHash,
        versionId: write.versionId,
        result: write.result,
        createdAt: Date.now(),
      })
      .onConflictDoNothing()
      .returning({ versionId: t.frameWriteKeys.versionId })
    if (!claimed) {
      const [earlier] = await tx
        .select({
          versionId: t.frameWriteKeys.versionId,
          payloadHash: t.frameWriteKeys.payloadHash,
          result: t.frameWriteKeys.result,
        })
        .from(t.frameWriteKeys)
        .where(and(eq(t.frameWriteKeys.frameId, frame.id), eq(t.frameWriteKeys.key, write.key)))
      return earlier
    }
    await writeFrame(frame, tx)
    await tx.insert(t.frameVersions).values({
      id: write.versionId,
      frameId: frame.id,
      canvasId: frame.canvasId,
      html: write.version.html,
      width: write.version.width,
      height: write.version.height,
      savedAt: write.version.savedAt,
      savedBy: write.version.savedBy,
      savedByKind: write.savedByKind,
      name: write.versionName ?? null,
    })
    return undefined
  })
  track(frameWritesInFlight, frame.id, committed)
  return committed
}

/* Named page snapshots. Unlike version writes these are awaited by the caller:
   a restore files its safety snapshot before it changes anything, so a failed
   write must stop it. HTML is deduplicated per canvas by content hash. */
export async function savePageSnapshot(snapshot: PageSnapshot, htmlByHash: Map<string, string>): Promise<void> {
  await db.transaction(async (tx) => {
    if (htmlByHash.size) {
      await tx
        .insert(t.snapshotBlobs)
        .values([...htmlByHash].map(([hash, html]) => ({ canvasId: snapshot.canvasId, hash, html })))
        .onConflictDoNothing()
    }
    await tx.insert(t.pageSnapshots).values({
      id: snapshot.id,
      canvasId: snapshot.canvasId,
      pageId: snapshot.pageId,
      pageName: snapshot.pageName,
      name: snapshot.name,
      author: snapshot.author,
      authorKind: snapshot.authorKind ?? null,
      createdAt: snapshot.createdAt,
      frames: snapshot.frames,
    })
  })
}

function toPageSnapshot(row: typeof t.pageSnapshots.$inferSelect): PageSnapshot {
  return {
    id: row.id,
    canvasId: row.canvasId,
    pageId: row.pageId,
    pageName: row.pageName,
    name: row.name,
    author: row.author,
    authorKind: frameVersionKind(row.authorKind),
    createdAt: row.createdAt,
    frames: row.frames,
  }
}

/** Newest first; one page's, or the whole canvas's when no page is named. */
export async function listPageSnapshots(canvasId: string, pageId?: string): Promise<PageSnapshot[]> {
  const rows = await db
    .select()
    .from(t.pageSnapshots)
    .where(
      pageId
        ? and(eq(t.pageSnapshots.canvasId, canvasId), eq(t.pageSnapshots.pageId, pageId))
        : eq(t.pageSnapshots.canvasId, canvasId),
    )
    .orderBy(desc(t.pageSnapshots.createdAt), desc(t.pageSnapshots.id))
  return rows.map(toPageSnapshot)
}

/** One snapshot; undefined when the id is unknown OR belongs to another
 *  canvas, so a caller can never read across canvases by id alone. */
export async function getPageSnapshot(canvasId: string, id: string): Promise<PageSnapshot | undefined> {
  const [row] = await db
    .select()
    .from(t.pageSnapshots)
    .where(and(eq(t.pageSnapshots.id, id), eq(t.pageSnapshots.canvasId, canvasId)))
    .limit(1)
  return row ? toPageSnapshot(row) : undefined
}

/** hash -> html for the hashes this canvas holds. */
export async function getSnapshotHtml(canvasId: string, hashes: string[]): Promise<Map<string, string>> {
  if (!hashes.length) return new Map()
  const rows = await db
    .select()
    .from(t.snapshotBlobs)
    .where(and(eq(t.snapshotBlobs.canvasId, canvasId), inArray(t.snapshotBlobs.hash, hashes)))
  return new Map(rows.map((r) => [r.hash, r.html]))
}

function frameVersionKind(kind: string | null): ActorKind | undefined {
  return kind === 'user' || kind === 'agent' ? kind : undefined
}

/** Newest first, without the HTML — the list stays light however large the
 *  designs are; `getFrameVersion` fetches one in full. */
export async function listFrameVersions(frameId: string): Promise<FrameVersionInfo[]> {
  /* a replace files its version behind the response; the list that follows
     it must show it */
  await pendingVersionWrites((id) => id === frameId)
  const rows = await db
    .select({
      id: t.frameVersions.id,
      frameId: t.frameVersions.frameId,
      canvasId: t.frameVersions.canvasId,
      width: t.frameVersions.width,
      height: t.frameVersions.height,
      savedAt: t.frameVersions.savedAt,
      savedBy: t.frameVersions.savedBy,
      savedByKind: t.frameVersions.savedByKind,
      name: t.frameVersions.name,
      htmlBytes: sql<number>`length(${t.frameVersions.html})`,
    })
    .from(t.frameVersions)
    .where(eq(t.frameVersions.frameId, frameId))
    .orderBy(desc(t.frameVersions.savedAt))
  return rows.map((row) => ({
    id: row.id,
    frameId: row.frameId,
    canvasId: row.canvasId,
    width: row.width,
    height: row.height,
    savedAt: row.savedAt,
    savedBy: row.savedBy,
    savedByKind: frameVersionKind(row.savedByKind),
    htmlBytes: Number(row.htmlBytes),
    ...(row.name ? { name: row.name } : {}),
  }))
}

/** One version in full; undefined when the id is unknown OR belongs to
 *  another frame, so a caller can never read across frames by id alone. */
export async function getFrameVersion(frameId: string, versionId: string): Promise<FrameVersion | undefined> {
  const [row] = await db
    .select()
    .from(t.frameVersions)
    .where(and(eq(t.frameVersions.id, versionId), eq(t.frameVersions.frameId, frameId)))
    .limit(1)
  if (!row) return undefined
  return {
    id: row.id,
    frameId: row.frameId,
    canvasId: row.canvasId,
    width: row.width,
    height: row.height,
    savedAt: row.savedAt,
    savedBy: row.savedBy,
    savedByKind: frameVersionKind(row.savedByKind),
    htmlBytes: row.html.length,
    ...(row.name ? { name: row.name } : {}),
    html: row.html,
  }
}

/* A frame's stored HTML is its source: an asset only a component's stylesheet names (a
   background image) is in what the canvas composes into the frame, not in the row. The
   server hands over that view (server/index.ts, `composedHtml`); without one, the HTML as
   stored is read. */
let assetView: (canvasId: string, html: string) => string = (_canvasId, html) => html

export function viewAssetsThrough(view: (canvasId: string, html: string) => string) {
  assetView = view
}

/* asset_refs is a projection of the frame as it renders: recompute this frame's full ref
   set on every durable write (never increment/decrement — nothing to drift). A change to
   a component's stylesheet writes no frame, so an asset it starts to name joins a frame's
   refs with that frame's own next write. */
/** A frame rendered again in memory with no write of it (a component it uses changed its
 *  markup, store.rerenderFrame): the assets it shows may have changed with the component. */
export function refreshAssetRefs(frame: Frame) {
  /* not retried: a frame's saves write its refs outside the row queue, and a late retry could
     put back older ones. The frame's next save puts a failed one right. */
  swallow(syncAssetRefs(frame, frame.html))
}

async function syncAssetRefs(frame: Pick<Frame, 'id' | 'canvasId'>, html: string, exec: Exec = db) {
  const frameId = frame.id
  const ids = [...extractAssetIds(assetView(frame.canvasId, html))]
  await exec.delete(t.assetRefs).where(eq(t.assetRefs.frameId, frameId))
  if (ids.length) {
    await exec
      .insert(t.assetRefs)
      .values(ids.map((assetId) => ({ assetId, frameId })))
      .onConflictDoNothing()
  }
}

/** Store one run of check_design_completeness. Awaited by the caller: an
 *  attestation id is only handed out once its rows are in the database. */
export async function saveAttestationRows(rows: AttestationRow[]): Promise<void> {
  if (!rows.length) return
  await db.insert(t.designAttestations).values(rows.map((r) => ({ id: nanoid(), ...r })))
}

/** Every row of one run, oldest frame first; empty when there is no such run. */
export async function listAttestationRun(runId: string): Promise<AttestationRow[]> {
  const rows = await db.select().from(t.designAttestations).where(eq(t.designAttestations.runId, runId))
  return rows.map(({ id: _id, ...row }) => ({ ...row, result: row.result === 'complete' ? 'complete' : 'incomplete' }))
}

export function deleteCanvas(canvasId: string, frameIds: readonly string[] = []) {
  const framesSettled = Promise.all(
    frameIds.map((id) => {
      const settled = settleFrameWrites(id)
      forgetFrame(id)
      return settled
    }),
  )
  swallow(framesSettled)
  /* a row write of the canvas still queued (a run's reply, then its completion) would
     otherwise put its row back after the delete: every delete waits for them */
  const written = pendingRowWrites(canvasId)
  const purge = (table: PgTable, write: () => Promise<unknown>) =>
    queueRowWrite(table, canvasId, undefined, async () => {
      await written
      await write()
    })
  /* refs must go before the frames rows the subquery reads */
  purge(t.frames, async () => {
    await framesSettled
    await db.transaction(async (tx) => {
      const frameRows = tx.select({ id: t.frames.id }).from(t.frames).where(eq(t.frames.canvasId, canvasId))
      await tx.delete(t.assetRefs).where(inArray(t.assetRefs.frameId, frameRows))
      await tx.delete(t.frameWriteKeys).where(inArray(t.frameWriteKeys.frameId, frameRows))
      await tx.delete(t.frames).where(eq(t.frames.canvasId, canvasId))
    })
  })
  purge(t.tasks, () => db.delete(t.tasks).where(eq(t.tasks.canvasId, canvasId)))
  purge(t.feedback, () => db.delete(t.feedback).where(eq(t.feedback.canvasId, canvasId)))
  purge(t.comments, () => db.delete(t.comments).where(eq(t.comments.canvasId, canvasId)))
  purge(t.activity, () => db.delete(t.activity).where(eq(t.activity.canvasId, canvasId)))
  purge(t.guidelines, () => db.delete(t.guidelines).where(eq(t.guidelines.canvasId, canvasId)))
  purge(t.components, async () => {
    await pendingComponentWrites(canvasId)
    await db.delete(t.components).where(eq(t.components.canvasId, canvasId))
    await db.delete(t.componentRevisions).where(eq(t.componentRevisions.canvasId, canvasId))
    forgetRevisionsFiled(canvasId)
  })
  purge(t.storybookSources, () => db.delete(t.storybookSources).where(eq(t.storybookSources.canvasId, canvasId)))
  purge(t.libraryComponents, () => db.delete(t.libraryComponents).where(eq(t.libraryComponents.canvasId, canvasId)))
  purge(t.guidelineVersions, () => db.delete(t.guidelineVersions).where(eq(t.guidelineVersions.canvasId, canvasId)))
  purge(t.designTokens, () => db.delete(t.designTokens).where(eq(t.designTokens.canvasId, canvasId)))
  purge(t.frameVersions, async () => {
    await framesSettled
    await pendingVersionWrites((_, c) => c === canvasId)
    await db.delete(t.frameVersions).where(eq(t.frameVersions.canvasId, canvasId))
  })
  purge(t.memoryReferences, () => db.delete(t.memoryReferences).where(eq(t.memoryReferences.canvasId, canvasId)))
  purge(t.decisions, () => db.delete(t.decisions).where(eq(t.decisions.canvasId, canvasId)))
  purge(t.memoryProposals, () => db.delete(t.memoryProposals).where(eq(t.memoryProposals.canvasId, canvasId)))
  purge(t.designAttestations, () => db.delete(t.designAttestations).where(eq(t.designAttestations.canvasId, canvasId)))
  purge(t.commentEvents, () => db.delete(t.commentEvents).where(eq(t.commentEvents.canvasId, canvasId)))
  purge(t.canvasBridge, () => db.delete(t.canvasBridge).where(eq(t.canvasBridge.canvasId, canvasId)))
  purge(t.pageSnapshots, () => db.delete(t.pageSnapshots).where(eq(t.pageSnapshots.canvasId, canvasId)))
  purge(t.mountShots, () => db.delete(t.mountShots).where(eq(t.mountShots.canvasId, canvasId)))
  purge(t.snapshotBlobs, () => db.delete(t.snapshotBlobs).where(eq(t.snapshotBlobs.canvasId, canvasId)))
  purge(t.canvasMembers, () => db.delete(t.canvasMembers).where(eq(t.canvasMembers.canvasId, canvasId)))
  purge(t.canvases, () => removeCanvasRow(canvasId))
}

/* ------------------------------------------------------------------ */
/* G4 author ledger (page_authors), append-only                        */
/* ------------------------------------------------------------------ */

export type PageAuthorRow = typeof t.pageAuthors.$inferSelect

/** The ledger rows of a canvas (one page when given), oldest first. Read side only. */
export async function listPageAuthors(canvasId: string, pageId?: string): Promise<PageAuthorRow[]> {
  const where = pageId
    ? and(eq(t.pageAuthors.canvasId, canvasId), eq(t.pageAuthors.pageId, pageId))
    : eq(t.pageAuthors.canvasId, canvasId)
  return db.select().from(t.pageAuthors).where(where).orderBy(t.pageAuthors.firstAt, t.pageAuthors.id)
}

export type PageAuthorInput = {
  canvasId: string
  pageId: string
  /** the frame the write touched (audit only) */
  frameId?: string
  kind: 'agent' | 'user' | 'system' | 'unknown'
  agentId?: string
  taskId?: string
  provider?: string
  model?: string
  userId?: string
  source: 'write' | 'copy' | 'legacy'
  sourcePageId?: string
}

/* In-memory mirror of the ledger, so a copy can read the rows of its source page in the same tick as the write
   (the store is synchronous). It holds the same rows as the table plus the ones still queued, keyed like the
   table's unique index; the boot backfill loads it. Append-only like the table: nothing leaves it except a reload. */
export type PageRef = { canvasId: string; pageId: string }
const ledger = new Map<string, Map<string, PageAuthorInput>>()
const pageKey = (ref: PageRef) => `${ref.canvasId}\u0000${ref.pageId}`
const writerKey = (a: PageAuthorInput) =>
  [a.kind, a.agentId ?? '', a.taskId ?? '', a.userId ?? '', a.source, a.sourcePageId ?? ''].join('\u0000')

function rememberAuthors(inputs: PageAuthorInput[]) {
  for (const input of inputs) {
    const key = pageKey(input)
    const page = ledger.get(key) ?? new Map<string, PageAuthorInput>()
    if (!page.has(writerKey(input))) page.set(writerKey(input), input)
    ledger.set(key, page)
  }
}

/** The rows of `sources` as `copy` rows for `dest`: the same writers, source `copy`, pointing at the page they came from. */
export function inheritedAuthors(sources: PageRef[], dest: PageRef, frameId?: string): PageAuthorInput[] {
  const out: PageAuthorInput[] = []
  for (const source of sources) {
    if (pageKey(source) === pageKey(dest)) continue
    for (const row of ledger.get(pageKey(source))?.values() ?? []) {
      out.push({ ...row, ...dest, frameId, source: 'copy', sourcePageId: source.pageId })
    }
  }
  return out
}

async function insertAuthors(tx: Exec, inputs: PageAuthorInput[]) {
  if (!inputs.length) return
  const now = Date.now()
  for (let i = 0; i < inputs.length; i += 500) {
    await tx
      .insert(t.pageAuthors)
      .values(inputs.slice(i, i + 500).map((input) => pageAuthorValues(input, now)))
      .onConflictDoNothing()
  }
}

function pageAuthorValues(input: PageAuthorInput, firstAt: number): typeof t.pageAuthors.$inferInsert {
  return {
    id: nanoid(),
    canvasId: input.canvasId,
    pageId: input.pageId,
    frameId: input.frameId ?? '',
    kind: input.kind,
    agentId: input.agentId ?? '',
    taskId: input.taskId ?? '',
    provider: input.provider ?? '',
    model: input.model ?? '',
    userId: input.userId ?? '',
    source: input.source,
    sourcePageId: input.sourcePageId ?? '',
    firstAt,
  }
}

/** Queue one ledger row for its frame. Called by the store in the same tick as the write it records; the
 *  row commits with that frame's next save, delete or flush. Append-only: this module has no update or
 *  delete of page_authors. The unique key makes a repeat of the same writer a no-op. */
export function appendPageAuthor(input: PageAuthorInput) {
  rememberAuthors([input])
  const key = input.frameId ?? ''
  pendingAuthors.set(key, [...(pendingAuthors.get(key) ?? []), pageAuthorValues(input, Date.now())])
}

/** One `legacy` `unknown` row for every page that holds frames and has no row yet. Returns how many it wrote.
 *  Idempotent: a page with any row, and a page the first run already filled, is skipped. */
export async function backfillPageAuthors(canvases: Canvas[]): Promise<number> {
  /* the mirror is the table plus what is still queued: reload it before anything copies from it */
  const stored = await db.select().from(t.pageAuthors)
  ledger.clear()
  rememberAuthors(
    stored.map((row) => ({
      canvasId: row.canvasId,
      pageId: row.pageId,
      kind: row.kind as PageAuthorInput['kind'],
      agentId: row.agentId,
      taskId: row.taskId,
      provider: row.provider,
      model: row.model,
      userId: row.userId,
      source: row.source as PageAuthorInput['source'],
      sourcePageId: row.sourcePageId,
    })),
  )
  for (const rows of pendingAuthors.values()) {
    rememberAuthors(
      rows.map((row) => ({
        ...row,
        kind: row.kind as PageAuthorInput['kind'],
        source: row.source as PageAuthorInput['source'],
      })),
    )
  }
  const have = new Set(stored.map((row) => pageKey(row)))
  const missing: PageAuthorInput[] = []
  for (const canvas of canvases) {
    for (const pageId of new Set(canvas.frames.map((frame) => framePageId(canvas, frame)))) {
      if (!have.has(`${canvas.id}\u0000${pageId}`)) {
        missing.push({ canvasId: canvas.id, pageId, kind: 'unknown', source: 'legacy' })
      }
    }
  }
  const now = Date.now()
  let written = 0
  for (let i = 0; i < missing.length; i += 500) {
    const inserted = await db
      .insert(t.pageAuthors)
      .values(missing.slice(i, i + 500).map((input) => pageAuthorValues(input, now)))
      .onConflictDoNothing()
      .returning({ id: t.pageAuthors.id })
    written += inserted.length
  }
  rememberAuthors(missing)
  return written
}

/** The frame/element a prompt card was scoped to, or nothing when the row
 *  carries none or it no longer parses. */
function scopeField(scope: string | null): Pick<AgentTask, 'scope'> {
  if (!scope) return {}
  try {
    const parsed = parseCardScope(JSON.parse(scope))
    return parsed ? { scope: parsed } : {}
  } catch {
    return {}
  }
}

/** The connection a card was sent to, or nothing when the row carries none
 *  or it no longer parses (the card then runs on the Settings default). */
function runnerField(runner: string | null): Pick<AgentTask, 'runner'> {
  if (!runner) return {}
  try {
    const parsed = parseRunnerPick(JSON.parse(runner))
    return parsed ? { runner: parsed } : {}
  } catch {
    return {}
  }
}

/** A structured card's kind + payload, or nothing when the row is a prompt
 *  card or its payload no longer parses (the card then reads as a plain one). */
function repoCardFields(kind: string | null, payload: string | null): Pick<AgentTask, 'kind' | 'payload'> {
  if (!kind || !payload) return {}
  try {
    return { kind: kind as RepoCardKind, payload: JSON.parse(payload) as RepoCardPayload }
  } catch {
    return {}
  }
}

export function saveTask(canvasId: string, task: AgentTask) {
  const row = {
    id: task.id,
    canvasId,
    agentName: task.agentName,
    agentKey: task.agentKey ?? null,
    owner: task.owner ?? null,
    color: task.color,
    status: task.status,
    startedAt: task.startedAt,
    endedAt: task.endedAt ?? null,
    auto: task.auto ?? false,
    queuedBy: task.queuedBy ?? null,
    queuedByUserId: task.queuedByUserId ?? null,
    claimedAt: task.claimedAt ?? null,
    failedAt: task.failedAt ?? null,
    failureReason: task.failureReason ?? null,
    pipeline: task.pipeline?.join(',') ?? null,
    stage: task.stage ?? null,
    attachments: task.attachments?.join(',') ?? null,
    kind: task.kind ?? null,
    payload: task.payload ? JSON.stringify(task.payload) : null,
    scope: task.scope ? JSON.stringify(task.scope) : null,
    frameIds: task.frameIds?.join(',') ?? null,
    runner: task.runner ? JSON.stringify(task.runner) : null,
    reply: task.reply ?? null,
    multicaTaskId: task.multicaTaskId ?? null,
  }
  const write = () =>
    db
      .insert(t.tasks)
      .values(row)
      .onConflictDoUpdate({
        target: t.tasks.id,
        set: {
          endedAt: row.endedAt,
          status: row.status,
          agentName: row.agentName,
          agentKey: row.agentKey,
          color: row.color,
          claimedAt: row.claimedAt,
          failedAt: row.failedAt,
          failureReason: row.failureReason,
          pipeline: row.pipeline,
          stage: row.stage,
          /* a repo card handed from the person's own agent to the Doop Agent changes it */
          payload: row.payload,
          frameIds: row.frameIds,
          reply: row.reply,
        },
      })
  queueRowWrite(t.tasks, task.id, canvasId, write)
}

export function saveFeedback(fb: TaskFeedback) {
  const row = {
    id: fb.id,
    taskId: fb.taskId,
    canvasId: fb.canvasId,
    agentName: fb.agentName,
    targetAgent: fb.targetAgent ?? null,
    fromName: fb.from,
    fromUserId: fb.fromUserId ?? null,
    text: fb.text,
    at: fb.at,
    deliveredAt: fb.deliveredAt ?? null,
    claimedBy: fb.claimedBy ?? null,
    claimedByResident: fb.claimedByResident ?? null,
    completedAt: fb.completedAt ?? null,
    failedAt: fb.failedAt ?? null,
    failureReason: fb.failureReason ?? null,
    runner: fb.runner ? JSON.stringify(fb.runner) : null,
    reply: fb.reply ?? null,
  }
  const write = () =>
    db
      .insert(t.feedback)
      .values(row)
      .onConflictDoUpdate({
        target: t.feedback.id,
        set: {
          deliveredAt: row.deliveredAt,
          claimedBy: row.claimedBy,
          claimedByResident: row.claimedByResident,
          completedAt: row.completedAt,
          failedAt: row.failedAt,
          failureReason: row.failureReason,
          reply: row.reply,
        },
      })
  queueRowWrite(t.feedback, fb.id, fb.canvasId, write)
}

/* Agent tasks and their feedback are read per canvas when it opens or is asked about (actions.ts), never
   at boot. What a restart left half done is settled in the table first (settleInterruptedWork). */

function taskFromRow(row: typeof t.tasks.$inferSelect): AgentTask {
  return {
    id: row.id,
    agentName: row.agentName,
    ...(row.agentKey != null ? { agentKey: row.agentKey } : {}),
    ...(row.owner != null ? { owner: row.owner } : {}),
    color: row.color,
    status: row.status,
    startedAt: row.startedAt,
    ...(row.endedAt != null ? { endedAt: row.endedAt } : {}),
    ...(row.auto ? { auto: true } : {}),
    ...(row.queuedBy != null ? { queuedBy: row.queuedBy } : {}),
    ...(row.queuedByUserId != null ? { queuedByUserId: row.queuedByUserId } : {}),
    ...(row.claimedAt != null ? { claimedAt: row.claimedAt } : {}),
    ...(row.failedAt != null ? { failedAt: row.failedAt } : {}),
    ...(row.failureReason != null ? { failureReason: row.failureReason } : {}),
    ...(row.pipeline ? { pipeline: row.pipeline.split(',').filter(Boolean) } : {}),
    ...(row.stage != null ? { stage: row.stage } : {}),
    ...(row.attachments ? { attachments: row.attachments.split(',').filter(Boolean) } : {}),
    ...repoCardFields(row.kind, row.payload),
    ...scopeField(row.scope),
    ...(row.frameIds ? { frameIds: row.frameIds.split(',').filter(Boolean) } : {}),
    ...runnerField(row.runner),
    ...(row.reply != null ? { reply: row.reply } : {}),
    ...(row.multicaTaskId ? { multicaTaskId: row.multicaTaskId } : {}),
  }
}

function feedbackFromRow(row: typeof t.feedback.$inferSelect): TaskFeedback {
  return {
    id: row.id,
    taskId: row.taskId,
    canvasId: row.canvasId,
    agentName: row.agentName,
    ...(row.targetAgent != null ? { targetAgent: row.targetAgent } : {}),
    from: row.fromName,
    ...(row.fromUserId != null ? { fromUserId: row.fromUserId } : {}),
    ...runnerField(row.runner),
    text: row.text,
    at: row.at,
    ...(row.deliveredAt != null ? { deliveredAt: row.deliveredAt } : {}),
    ...(row.claimedBy != null ? { claimedBy: row.claimedBy } : {}),
    ...(row.claimedByResident != null ? { claimedByResident: row.claimedByResident } : {}),
    ...(row.completedAt != null ? { completedAt: row.completedAt } : {}),
    ...(row.failedAt != null ? { failedAt: row.failedAt } : {}),
    ...(row.failureReason != null ? { failureReason: row.failureReason } : {}),
    ...(row.reply != null ? { reply: row.reply } : {}),
  }
}

/** A canvas's newest tasks (and every card still on its board, however old: the cap bounds
 *  history, never open work) and newest feedback, newest first, after the writes still on
 *  their way to the table. */
export async function readTasks(canvasId: string): Promise<{ tasks: AgentTask[]; feedback: TaskFeedback[] }> {
  await Promise.all([pendingRowWrites(canvasId, t.tasks), pendingRowWrites(canvasId, t.feedback)])
  const [newest, openCards, feedbackRows] = await Promise.all([
    db.select().from(t.tasks).where(eq(t.tasks.canvasId, canvasId)).orderBy(desc(t.tasks.startedAt)).limit(LOG_CAP),
    db
      .select()
      .from(t.tasks)
      .where(and(eq(t.tasks.canvasId, canvasId), isNull(t.tasks.endedAt), isNotNull(t.tasks.queuedBy))),
    db.select().from(t.feedback).where(eq(t.feedback.canvasId, canvasId)).orderBy(desc(t.feedback.at)).limit(LOG_CAP),
  ])
  const ids = new Set(newest.map((row) => row.id))
  const older = openCards.filter((row) => !ids.has(row.id)).sort((a, b) => b.startedAt - a.startedAt)
  return { tasks: [...newest, ...older].map(taskFromRow), feedback: feedbackRows.map(feedbackFromRow) }
}

/** The canvas a task (or a feedback entry) is on: from its write still queued or given up (the
 *  row may not exist yet), else its row. */
export async function taskCanvasId(taskId: string): Promise<string | undefined> {
  const key = `${getTableName(t.tasks)}\0${taskId}`
  const queued = rowWrites.get(key)?.canvasId ?? rowsUnfiled.get(key)
  if (queued) return queued
  const [row] = await db.select({ canvasId: t.tasks.canvasId }).from(t.tasks).where(eq(t.tasks.id, taskId))
  return row?.canvasId
}

export async function feedbackCanvasId(feedbackId: string): Promise<string | undefined> {
  const key = `${getTableName(t.feedback)}\0${feedbackId}`
  const queued = rowWrites.get(key)?.canvasId ?? rowsUnfiled.get(key)
  if (queued) return queued
  const [row] = await db.select({ canvasId: t.feedback.canvasId }).from(t.feedback).where(eq(t.feedback.id, feedbackId))
  return row?.canvasId
}

/** Has a task or feedback write of this canvas not landed yet, on its way or given up? Its tasks
 *  stay in memory until it has. */
export function taskWritesPending(canvasId: string): boolean {
  const ofTasks = (key: string) =>
    key.startsWith(`${getTableName(t.tasks)}\0`) || key.startsWith(`${getTableName(t.feedback)}\0`)
  for (const [key, queued] of rowWrites) if (queued.canvasId === canvasId && ofTasks(key)) return true
  for (const [key, lostOf] of rowsUnfiled) if (lostOf === canvasId && ofTasks(key)) return true
  return false
}

/** The canvas's tasks and feedback whose last write was given up: to save again from memory. */
export function lostTaskWrites(canvasId: string): { tasks: string[]; feedback: string[] } {
  const ids = (table: PgTable) =>
    [...rowsUnfiled]
      .filter(([key, lostOf]) => lostOf === canvasId && key.startsWith(`${getTableName(table)}\0`))
      .map(([key]) => key.slice(getTableName(table).length + 1))
  return { tasks: ids(t.tasks), feedback: ids(t.feedback) }
}

/** For the home list, of canvases whose tasks are not in memory: the agents that worked on
 *  each among its newest tasks (one entry per name and owner, with when it last started), and
 *  its unfinished tasks. */
export async function readTaskSummaries(canvasIds: readonly string[]): Promise<{
  agents: { canvasId: string; name: string; owner: string | undefined; lastAt: number }[]
  open: Map<string, AgentTask[]>
}> {
  const open = new Map<string, AgentTask[]>()
  if (!canvasIds.length) return { agents: [], open }
  const ids = sql.join(
    canvasIds.map((id) => sql`${id}`),
    sql`, `,
  )
  const [agentRows, openRows] = await Promise.all([
    /* each canvas's newest tasks through (canvas_id, started_at): never its whole history */
    db.execute(sql`
      select n.canvas_id, n.agent_name, n.owner, max(n.started_at) as last_at
      from canvases c
      cross join lateral (
        select canvas_id, agent_name, owner, started_at from tasks
        where tasks.canvas_id = c.id order by tasks.started_at desc limit ${LOG_CAP}
      ) n
      where c.id in (${ids}) and n.agent_name <> ''
      group by n.canvas_id, n.agent_name, n.owner`),
    /* through tasks_open_idx: unfinished tasks are a handful */
    db
      .select()
      .from(t.tasks)
      .where(and(inArray(t.tasks.canvasId, [...canvasIds]), isNull(t.tasks.endedAt), isNull(t.tasks.failedAt)))
      .orderBy(desc(t.tasks.startedAt)),
  ])
  for (const row of openRows) open.set(row.canvasId, [...(open.get(row.canvasId) ?? []), taskFromRow(row)])
  const rows = (agentRows as unknown as { rows: Record<string, unknown>[] }).rows
  const agents = rows.map((row) => ({
    canvasId: String(row.canvas_id),
    name: String(row.agent_name),
    owner: row.owner == null ? undefined : String(row.owner),
    lastAt: Number(row.last_at),
  }))
  return { agents, open }
}

/** Canvases with an unfinished task: the ones a Live Activity can follow. */
export async function canvasesWithOpenTasks(): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ canvasId: t.tasks.canvasId })
    .from(t.tasks)
    .where(and(isNull(t.tasks.endedAt), isNull(t.tasks.failedAt)))
  return new Set(rows.map((row) => row.canvasId))
}

/** Of these canvases (every canvas, when not given), the ones with a board card no agent has
 *  claimed yet that a resident agent may pick up: not a repo card queued for the person's own
 *  agent (`payload.outside`). */
export async function canvasesWithWaitingCards(canvasIds?: readonly string[]): Promise<Set<string>> {
  if (canvasIds && !canvasIds.length) return new Set()
  const rows = await db
    .select({ canvasId: t.tasks.canvasId, kind: t.tasks.kind, payload: t.tasks.payload })
    .from(t.tasks)
    .where(
      and(
        isNull(t.tasks.endedAt),
        isNull(t.tasks.failedAt),
        isNotNull(t.tasks.queuedBy),
        eq(t.tasks.agentName, ''),
        canvasIds ? inArray(t.tasks.canvasId, [...canvasIds]) : undefined,
      ),
    )
  return new Set(
    rows.filter((row) => !repoCardFields(row.kind, row.payload).payload?.outside).map((row) => row.canvasId),
  )
}

/** Of these canvases, the ones with a comment asking an agent for work that no agent took yet. */
export async function canvasesWithWaitingComments(canvasIds: readonly string[]): Promise<Set<string>> {
  if (!canvasIds.length) return new Set()
  const rows = await db
    .selectDistinct({ canvasId: t.comments.canvasId })
    .from(t.comments)
    .where(
      and(
        eq(t.comments.forAgent, true),
        isNull(t.comments.claimedBy),
        isNull(t.comments.failedAt),
        isNull(t.comments.resolvedAt),
        inArray(t.comments.canvasId, [...canvasIds]),
      ),
    )
  return new Set(rows.map((row) => row.canvasId))
}

/** Of these canvases, the ones with feedback not handed to an agent yet. */
export async function canvasesWithWaitingFeedback(canvasIds: readonly string[]): Promise<Set<string>> {
  if (!canvasIds.length) return new Set()
  const rows = await db
    .selectDistinct({ canvasId: t.feedback.canvasId })
    .from(t.feedback)
    .where(
      and(isNull(t.feedback.deliveredAt), isNull(t.feedback.failedAt), inArray(t.feedback.canvasId, [...canvasIds])),
    )
  return new Set(rows.map((row) => row.canvasId))
}

/**
 * At boot, before anything reads a canvas's tasks: work the last process left half done ends
 * the way a person can see. A status task still open closes (no agent of that process will
 * post again); a board card an agent had claimed pauses as failed for a person to retry.
 * Feedback a resident run had taken and not finished fails too, retryable.
 */
export async function settleInterruptedWork(now = Date.now()): Promise<void> {
  const stopped = 'The agent stopped before finishing. Retry when you are ready.'
  const [openTasks, takenFeedback] = await Promise.all([
    db
      .select({
        id: t.tasks.id,
        agentName: t.tasks.agentName,
        queuedBy: t.tasks.queuedBy,
        failedAt: t.tasks.failedAt,
      })
      .from(t.tasks)
      .where(isNull(t.tasks.endedAt)),
    db
      .select({ id: t.feedback.id, claimedBy: t.feedback.claimedBy, claimedByResident: t.feedback.claimedByResident })
      .from(t.feedback)
      .where(and(isNotNull(t.feedback.deliveredAt), isNull(t.feedback.completedAt), isNull(t.feedback.failedAt))),
  ])
  const closed: string[] = []
  const claimedCards: string[] = []
  const writes: Promise<unknown>[] = []
  for (const row of openTasks) {
    if (row.queuedBy != null) {
      if (row.agentName && row.failedAt == null) claimedCards.push(row.id)
    } else closed.push(row.id)
  }
  if (closed.length) writes.push(db.update(t.tasks).set({ endedAt: now }).where(inArray(t.tasks.id, closed)))
  if (claimedCards.length)
    writes.push(
      db.update(t.tasks).set({ failedAt: now, failureReason: stopped }).where(inArray(t.tasks.id, claimedCards)),
    )
  /* only resident runs are in-process. Feedback claimed by an outside MCP agent may still be
     in flight elsewhere, so it is left alone; a claim from before claimedByResident was
     recorded could only be resident under a built-in's name */
  const resident = takenFeedback
    .filter((row) => row.claimedByResident ?? roleByAgentName(row.claimedBy ?? undefined, AGENT_ROLES) != null)
    .map((row) => row.id)
  if (resident.length)
    writes.push(
      db.update(t.feedback).set({ failedAt: now, failureReason: stopped }).where(inArray(t.feedback.id, resident)),
    )
  await Promise.all(writes)
}

type CommentRow = typeof t.comments.$inferSelect

/** A stored comment as the in-memory log holds it; `fail` overrides the failure columns (boot recovery). */
function commentFromRow(
  row: CommentRow,
  fail: { failedAt?: number | undefined; failureReason?: string | undefined } = {
    failedAt: row.failedAt ?? undefined,
    failureReason: row.failureReason ?? undefined,
  },
): ElementComment {
  const { failedAt, failureReason } = fail
  return {
    id: row.id,
    canvasId: row.canvasId,
    ...(row.frameId != null ? { frameId: row.frameId } : {}),
    ...(row.elementId != null ? { elementId: row.elementId } : {}),
    ...(row.elementOrigin != null ? { elementOrigin: row.elementOrigin } : {}),
    ...(row.sourceRef != null ? { sourceRef: row.sourceRef } : {}),
    ...(row.mountSource != null ? { mountSource: row.mountSource } : {}),
    ...(row.annotation != null ? { annotation: row.annotation } : {}),
    snippet: row.snippet,
    ...(row.pageId != null ? { pageId: row.pageId } : {}),
    ...(row.x != null ? { x: row.x } : {}),
    ...(row.y != null ? { y: row.y } : {}),
    from: row.fromName,
    ...(row.fromUserId != null ? { fromUserId: row.fromUserId } : {}),
    text: row.text,
    at: row.at,
    ...(row.forAgent ? { forAgent: true } : {}),
    ...(row.targetAgent != null ? { targetAgent: row.targetAgent } : {}),
    ...(row.claimedBy != null ? { claimedBy: row.claimedBy } : {}),
    ...(row.claimedAt != null ? { claimedAt: row.claimedAt } : {}),
    ...(failedAt !== undefined ? { failedAt } : {}),
    ...(failureReason !== undefined ? { failureReason } : {}),
    ...(row.resolvedBy != null ? { resolvedBy: row.resolvedBy } : {}),
    ...(row.resolvedAt != null ? { resolvedAt: row.resolvedAt } : {}),
    ...(row.resolution === 'addressed' || row.resolution === 'wont_fix' || row.resolution === 'moved'
      ? { resolution: row.resolution }
      : {}),
    ...(row.resolutionRef != null ? { resolutionRef: row.resolutionRef } : {}),
    ...(row.resolutionNote != null ? { resolutionNote: row.resolutionNote } : {}),
    ...(row.parentId != null ? { parentId: row.parentId } : {}),
    ...(row.clientRequestId != null ? { clientRequestId: row.clientRequestId } : {}),
  }
}

function commentRow(c: ElementComment) {
  return {
    id: c.id,
    canvasId: c.canvasId,
    frameId: c.frameId ?? null,
    elementId: c.elementId ?? null,
    elementOrigin: c.elementOrigin ?? null,
    sourceRef: c.sourceRef ?? null,
    mountSource: c.mountSource ?? null,
    annotation: c.annotation ?? null,
    /* the pre-element-id anchor is spent once the comment is saved again */
    selector: null,
    snippet: c.snippet,
    pageId: c.pageId ?? null,
    x: c.x ?? null,
    y: c.y ?? null,
    fromName: c.from,
    fromUserId: c.fromUserId ?? null,
    text: c.text,
    at: c.at,
    forAgent: c.forAgent ?? false,
    targetAgent: c.targetAgent ?? null,
    claimedBy: c.claimedBy ?? null,
    claimedAt: c.claimedAt ?? null,
    failedAt: c.failedAt ?? null,
    failureReason: c.failureReason ?? null,
    resolvedBy: c.resolvedBy ?? null,
    resolvedAt: c.resolvedAt ?? null,
    resolution: c.resolution ?? null,
    resolutionRef: c.resolutionRef ?? null,
    resolutionNote: c.resolutionNote ?? null,
    parentId: c.parentId ?? null,
    clientRequestId: c.clientRequestId ?? null,
  }
}

export function saveComment(c: ElementComment) {
  /* the row as committed now: a queued or retried write must not see a later change */
  const row = commentRow(c)
  trackCommentWrite(
    row.frameId,
    startRowWrite(t.comments, c.id, c.canvasId, () => upsertComment(row)),
  )
}

/** The comment's write, for a caller that must know it landed. */
export function saveCommentNow(c: ElementComment): Promise<void> {
  const row = commentRow(c)
  /* in the comment row's order, like its background saves */
  const write = inRowOrder(t.comments, c.id, c.canvasId, async () => {
    await upsertComment(row)
    rowsUnfiled.delete(`${getTableName(t.comments)}\0${c.id}`)
  })
  trackCommentWrite(row.frameId, write)
  return awaited(write)
}

async function upsertComment(row: ReturnType<typeof commentRow>): Promise<void> {
  await db
    .insert(t.comments)
    .values(row)
    .onConflictDoUpdate({
      target: t.comments.id,
      set: {
        /* a moved thread keeps its id and takes a new anchor */
        frameId: row.frameId,
        elementId: row.elementId,
        elementOrigin: row.elementOrigin,
        sourceRef: row.sourceRef,
        annotation: row.annotation,
        selector: row.selector,
        snippet: row.snippet,
        pageId: row.pageId,
        x: row.x,
        y: row.y,
        /* a request handed back to the person is no longer the agent's */
        forAgent: row.forAgent,
        claimedBy: row.claimedBy,
        claimedAt: row.claimedAt,
        failedAt: row.failedAt,
        failureReason: row.failureReason,
        resolvedBy: row.resolvedBy,
        resolvedAt: row.resolvedAt,
        /* an unresolve clears all three with the resolved stamp */
        resolution: row.resolution,
        resolutionRef: row.resolutionRef,
        resolutionNote: row.resolutionNote,
      },
    })
}

/** A retry key reused with other text in the same thread. */
export class ClientRequestConflictError extends Error {
  readonly clientRequestId: string
  constructor(clientRequestId: string) {
    super(`client_request_id ${clientRequestId} was already used in this thread with different text`)
    this.clientRequestId = clientRequestId
    this.name = 'ClientRequestConflictError'
  }
}

/** A NEW comment: the row and its comment_events row in ONE transaction. Unlike
 *  the write-through saves it is awaited and its failure is thrown, so the
 *  request fails and neither row is stored.
 *
 *  A keyed reply (`clientRequestId`) is stored at most once per thread: the
 *  insert yields to the unique index, and the stored text is compared in the
 *  same transaction. Returns undefined when stored, the first reply when the
 *  key and text repeat, and throws ClientRequestConflictError when the text
 *  differs. Two concurrent callers queue on the index entry, so one inserts
 *  and the other reads the committed row. */
export function saveNewComment(c: ElementComment, actorKind: ActorKind = 'user'): Promise<ElementComment | undefined> {
  const write = inRowOrder(t.comments, c.id, c.canvasId, () => insertNewComment(c, actorKind))
  trackCommentWrite(c.frameId, write)
  return write
}

async function insertNewComment(c: ElementComment, actorKind: ActorKind): Promise<ElementComment | undefined> {
  return db.transaction(async (tx) => {
    if (c.clientRequestId !== undefined && c.parentId !== undefined) {
      const inserted = await tx
        .insert(t.comments)
        .values(commentRow(c))
        .onConflictDoNothing({
          target: [t.comments.parentId, t.comments.clientRequestId],
          where: sql`${t.comments.clientRequestId} is not null`,
        })
        .returning({ id: t.comments.id })
      if (inserted.length === 0) {
        const [first] = await tx
          .select()
          .from(t.comments)
          .where(and(eq(t.comments.parentId, c.parentId), eq(t.comments.clientRequestId, c.clientRequestId)))
          .limit(1)
        if (!first) throw new Error('keyed comment insert yielded to a row that is gone')
        if (first.text !== c.text) throw new ClientRequestConflictError(c.clientRequestId)
        return commentFromRow(first)
      }
    } else {
      await tx.insert(t.comments).values(commentRow(c))
    }
    await tx.insert(t.commentEvents).values({
      canvasId: c.canvasId,
      commentId: c.id,
      parentId: c.parentId ?? null,
      fromUserId: c.fromUserId ?? null,
      actorKind,
      at: c.at,
    })
    return undefined
  })
}

/** The reply stored under this retry key in a thread, if any. */
export async function findReplyByRequestId(
  rootId: string,
  clientRequestId: string,
): Promise<ElementComment | undefined> {
  const [row] = await db
    .select()
    .from(t.comments)
    .where(and(eq(t.comments.parentId, rootId), eq(t.comments.clientRequestId, clientRequestId)))
    .limit(1)
  return row ? commentFromRow(row) : undefined
}

/** One stored comment by id, for ids that have left the in-memory window. */
export async function findCommentRow(commentId: string): Promise<ElementComment | undefined> {
  const [row] = await db.select().from(t.comments).where(eq(t.comments.id, commentId)).limit(1)
  return row ? commentFromRow(row) : undefined
}

/** The whole thread the comment belongs to (root and every reply), oldest first. */
export async function loadCommentThread(commentId: string): Promise<ElementComment[]> {
  const found = await findCommentRow(commentId)
  if (!found) return []
  const rootId = found.parentId ?? found.id
  const rows = await db
    .select()
    .from(t.comments)
    .where(or(eq(t.comments.id, rootId), eq(t.comments.parentId, rootId)))
    .orderBy(asc(t.comments.at))
  return rows.map((row) => commentFromRow(row))
}

export interface CommentEvent {
  id: number
  canvasId: string
  commentId: string
  parentId: string | null
  fromUserId: string | null
  /** Null on events written before the column existed. */
  actorKind: ActorKind | null
  at: number
  comment: ElementComment
}

/** Events nobody has acknowledged yet, oldest id first, with their comment. No
 *  cursor: an event that commits late is still unacknowledged on the next read. */
export async function listUnackedCommentEvents(canvasId: string, limit: number): Promise<CommentEvent[]> {
  const rows = await db
    .select({ event: t.commentEvents, comment: t.comments })
    .from(t.commentEvents)
    .innerJoin(t.comments, eq(t.comments.id, t.commentEvents.commentId))
    .where(and(eq(t.commentEvents.canvasId, canvasId), isNull(t.commentEvents.ackedAt)))
    .orderBy(asc(t.commentEvents.id))
    .limit(limit)
  return rows.map(({ event, comment }) => ({
    id: event.id,
    canvasId: event.canvasId,
    commentId: event.commentId,
    parentId: event.parentId,
    fromUserId: event.fromUserId,
    actorKind: event.actorKind,
    at: event.at,
    comment: commentFromRow(comment),
  }))
}

/** Acknowledge events by id, only those on canvases `canAck` allows. Returns the
 *  ids now acknowledged; an already-acknowledged id is not an error. */
export async function ackCommentEvents(
  ids: number[],
  canAck: (canvasId: string) => boolean | Promise<boolean>,
): Promise<number[]> {
  if (ids.length === 0) return []
  const found = await db
    .select({ id: t.commentEvents.id, canvasId: t.commentEvents.canvasId })
    .from(t.commentEvents)
    .where(inArray(t.commentEvents.id, ids))
  const mayAck = new Map<string, boolean>()
  for (const canvasId of new Set(found.map((e) => e.canvasId))) mayAck.set(canvasId, await canAck(canvasId))
  const allowed = found.filter((e) => mayAck.get(e.canvasId)).map((e) => e.id)
  if (allowed.length === 0) return []
  await db
    .update(t.commentEvents)
    .set({ ackedAt: Date.now() })
    .where(and(inArray(t.commentEvents.id, allowed), isNull(t.commentEvents.ackedAt)))
  return allowed
}

/* A canvas's comments are read into memory when the canvas is in use (actions.comments) and
   dropped when it is left; boot reads none. What spans canvases asks the table. */

/** How many comments of a canvas memory keeps, newest first. */
const COMMENTS_KEPT = 100

/** A canvas's newest `COMMENTS_KEPT` comments, newest first, with the writes still on their way. */
export async function readComments(canvasId: string): Promise<ElementComment[]> {
  await pendingRowWrites(canvasId, t.comments)
  const rows = await db
    .select()
    .from(t.comments)
    .where(eq(t.comments.canvasId, canvasId))
    .orderBy(desc(t.comments.at))
    .limit(COMMENTS_KEPT)
  return rows.map((row) => commentFromRow(row))
}

/** Is a comment write of this canvas queued, in flight, or given up with no later one landed?
 *  Then memory holds what the table does not, and its comments stay in memory. */
export function commentWritePending(canvasId: string): boolean {
  const prefix = `${getTableName(t.comments)}\0`
  for (const [key, queued] of rowWrites) if (queued.canvasId === canvasId && key.startsWith(prefix)) return true
  for (const [key, of] of rowsUnfiled) if (of === canvasId && key.startsWith(prefix)) return true
  return false
}

/** The canvas a comment is on, by its id alone (a link, a route), or undefined for none. */
export async function readCommentCanvas(commentId: string): Promise<string | undefined> {
  await rowWrites.get(`${getTableName(t.comments)}\0${commentId}`)?.write
  const [row] = await db.select({ canvasId: t.comments.canvasId }).from(t.comments).where(eq(t.comments.id, commentId))
  return row?.canvasId
}

/** Does a comment on this canvas ask an agent for work nobody has taken yet? */
export async function hasOpenAgentComments(canvasId: string): Promise<boolean> {
  await pendingRowWrites(canvasId, t.comments)
  const [row] = await db
    .select({ id: t.comments.id })
    .from(t.comments)
    .where(
      and(
        eq(t.comments.canvasId, canvasId),
        eq(t.comments.forAgent, true),
        isNull(t.comments.claimedBy),
        isNull(t.comments.failedAt),
        isNull(t.comments.resolvedAt),
      ),
    )
    .limit(1)
  return !!row
}

/** At boot: a request an agent had claimed but not finished when the process stopped will not
 *  be finished, so it is failed, for the person to retry. Then the comments still anchored by a
 *  positional CSS path from before element ids: comment id -> that path. */
async function bootComments(): Promise<Map<string, string>> {
  await db
    .update(t.comments)
    .set({ failedAt: Date.now(), failureReason: 'The agent stopped before finishing. Retry when you are ready.' })
    .where(and(isNotNull(t.comments.claimedBy), isNull(t.comments.resolvedAt), isNull(t.comments.failedAt)))
  const legacy = await db
    .select({ id: t.comments.id, selector: t.comments.selector })
    .from(t.comments)
    .where(
      and(isNull(t.comments.elementId), isNotNull(t.comments.frameId), notInArray(t.comments.selector, ['', 'body'])),
    )
  return new Map(legacy.flatMap(({ id, selector }) => (selector ? [[id, selector] as const] : [])))
}

/* Activity lines are never held in memory: each is written here and sent to the canvas's room
   as it happens, and read back from the table when something shows them (the Activity tab, the
   home feed). */

function activityItem(row: typeof t.activity.$inferSelect): ActivityItem {
  return {
    id: row.id,
    actorName: row.actorName,
    actorKind: row.actorKind as ActivityItem['actorKind'],
    actorColor: row.actorColor,
    message: row.message,
    ...(row.frameId != null ? { frameId: row.frameId } : {}),
    at: row.at,
  }
}

/** A canvas's newest activity lines, newest first: with the lines still on their way to the
 *  table, so a reader who joined after one was sent to the room still gets it. */
export async function readActivity(canvasId: string, limit: number): Promise<ActivityItem[]> {
  await pendingRowWrites(canvasId, t.activity)
  const rows = await db
    .select()
    .from(t.activity)
    .where(eq(t.activity.canvasId, canvasId))
    .orderBy(desc(t.activity.at))
    .limit(limit)
  return rows.map(activityItem)
}

/** The newest activity lines across these canvases, newest first, each with its canvas. */
export async function readRecentActivity(
  canvasIds: readonly string[],
  limit: number,
): Promise<(ActivityItem & { canvasId: string })[]> {
  if (!canvasIds.length) return []
  /* each canvas's newest few through (canvas_id, at), then the newest of those: never every row */
  const result = await db.execute(sql`
    select a.id, a.canvas_id, a.actor_name, a.actor_kind, a.actor_color, a.message, a.frame_id, a.at
    from canvases c
    cross join lateral (
      select * from activity where activity.canvas_id = c.id order by activity.at desc limit ${limit}
    ) a
    where c.id in (${sql.join(
      canvasIds.map((id) => sql`${id}`),
      sql`, `,
    )})
    order by a.at desc
    limit ${limit}`)
  const rows = (result as unknown as { rows: Record<string, unknown>[] }).rows
  return rows.map((row) => ({
    ...activityItem({
      id: String(row.id),
      canvasId: String(row.canvas_id),
      actorName: String(row.actor_name),
      actorKind: String(row.actor_kind),
      actorColor: String(row.actor_color),
      message: String(row.message),
      frameId: row.frame_id == null ? null : String(row.frame_id),
      at: Number(row.at),
    }),
    canvasId: String(row.canvas_id),
  }))
}

export function saveActivity(canvasId: string, item: ActivityItem) {
  queueRowWrite(t.activity, item.id, canvasId, () =>
    db
      .insert(t.activity)
      .values({
        id: item.id,
        canvasId,
        actorName: item.actorName,
        actorKind: item.actorKind,
        actorColor: item.actorColor,
        message: item.message,
        frameId: item.frameId ?? null,
        at: item.at,
      })
      .onConflictDoNothing(),
  )
}

/** What this module has waiting for the database, counted: frames not yet stored (on their
 *  debounce, in flight or failed), queued version and component writes, and the background
 *  writes in flight (`swallow`: canvas rows, comments, activity, the task and feedback queues),
 *  and the writes callers await (`awaited`: canvas and page copies). */
export function pendingWrites() {
  return {
    frames: dirtyFrames.size,
    versions: versionWrites.size,
    components: componentWrites.size,
    background: unawaitedWrites.size,
    awaited: awaitedWrites.size,
  }
}

/** Shutdown: every write this module has waiting, landed, and what was waiting when it began.
 *  A component write waiting out a retry gets its last try at once, every dirty frame is written
 *  (a failed one included, not only the debounced ones), then `settleWrites` waits for the rest,
 *  the background writes and the task and feedback queues among them, again while one leaves
 *  another behind. */
export async function flush(getFrame: (id: string) => Frame | undefined): Promise<ReturnType<typeof pendingWrites>> {
  const waiting = pendingWrites()
  /* a frame's row waits for its canvas's component writes (it may hold references to them),
     and must not sit out a retry's wait behind one */
  draining = true
  for (const wake of [...retryWaits]) wake()
  const ids = [...dirtyFrames.keys()]
  for (const [, timer] of frameTimers) clearTimeout(timer)
  frameTimers.clear()
  await Promise.allSettled(
    ids.map((id) => {
      const f = getFrame(id)
      return f ? writeFrame(f) : Promise.resolve()
    }),
  )
  await settleWrites(getFrame)
  return waiting
}

/** The writes this module has waiting, landed: the last part of `flush`, and for tests
 *  (`POST /test/settle-writes`, behind DOOP_TEST_HOOKS) a way to read stored state or restart the
 *  server without sleeping past FRAME_DEBOUNCE_MS. A debounced frame row is written now instead of
 *  when its timer fires; then queued version and component writes, every background write
 *  (`swallow`), and the writes callers await (`awaited`) are awaited, again
 *  while one leaves another behind. On its own it leaves the server as it runs: a failed component
 *  write keeps its retry wait (up to 35 s) and a frame whose write failed is not tried again. */
export async function settleWrites(getFrame: (id: string) => Frame | undefined): Promise<void> {
  const idle = () =>
    !frameTimers.size && !versionWrites.size && !componentWrites.size && !unawaitedWrites.size && !awaitedWrites.size
  for (let round = 0; round < 20; round++) {
    const due = [...frameTimers]
    frameTimers.clear()
    for (const [, timer] of due) clearTimeout(timer)
    await Promise.allSettled(
      due.map(([id]) => {
        const f = getFrame(id)
        return f ? writeFrame(f) : Promise.resolve()
      }),
    )
    await pendingVersionWrites(() => true)
    await pendingComponentWrites()
    await Promise.allSettled([...unawaitedWrites, ...awaitedWrites])
    if (idle()) return
  }
  throw new Error('database writes kept coming after 20 rounds')
}

/* ------------------------------------------------------------------ */
/* Boot hydration                                                     */
/* ------------------------------------------------------------------ */

export interface Hydrated {
  canvases: Canvas[]
  /** comment id -> the positional CSS path an element comment was anchored
   *  by before element ids; `backfillElementIds` turns each into a stamp */
  legacyCommentSelectors: Map<string, string>
  decisions: Map<string, DesignDecision[]>
  proposals: Map<string, MemoryProposal[]>
  /** soft-deleted frames and pages per canvas, kept out of `canvases[].frames` */
  trash: Map<string, { frames: Frame[]; pages: DeletedPage[] }>
}

const LOG_CAP = 100

/* every column but the retired inline history, which is most of the table's bytes */
const { legacyHistory: _legacyHistory, ...componentColumns } = getTableColumns(t.components)

export async function hydrate(): Promise<Hydrated> {
  const [
    canvasRows,
    frameRows,
    legacyCommentSelectors,
    guidelineRows,
    componentRows,
    tokenRows,
    referenceRows,
    decisionRows,
    proposalRows,
    memberRows,
  ] = await Promise.all([
    db.select().from(t.canvases),
    /* every column but html: frame HTML is most of the database and loads
       per canvas when something needs it (store.load) */
    db.select(frameMetaColumns).from(t.frames),
    bootComments(),
    db.select().from(t.guidelines).orderBy(t.guidelines.name),
    db.select(componentColumns).from(t.components).orderBy(t.components.name),
    db.select().from(t.designTokens).orderBy(t.designTokens.order, t.designTokens.name),
    db.select().from(t.memoryReferences).orderBy(desc(t.memoryReferences.pinnedAt)),
    db.select().from(t.decisions).orderBy(desc(t.decisions.at)),
    db.select().from(t.memoryProposals).orderBy(desc(t.memoryProposals.at)),
    db.select().from(t.canvasMembers).orderBy(t.canvasMembers.addedAt),
  ])

  const canvases: Canvas[] = canvasRows.map((c) => ({
    id: c.id,
    name: c.name,
    pages: c.pages ?? undefined,
    ...(c.guides?.length ? { guides: c.guides } : {}),
    ...(c.tokenThemes?.length ? { tokenThemes: c.tokenThemes } : {}),
    ownerId: c.ownerId ?? undefined,
    /* 'view' / 'comment' / 'edit'; null and anything unknown read as private */
    linkAccess: storedLinkAccess(c.linkAccess),
    ...(c.publishedAt != null ? { publishedAt: c.publishedAt } : {}),
    ...(c.description ? { description: c.description } : {}),
    ...(isCommunityCategory(c.category) ? { category: c.category } : {}),
    ...(c.copyCount ? { copyCount: c.copyCount } : {}),
    ...(c.workspaceId ? { workspaceId: c.workspaceId } : {}),
    ...(c.projectId ? { projectId: c.projectId } : {}),
    ...(c.workspaceId && c.folderId ? { folderId: c.folderId } : {}),
    ...(c.thumbnailFrameId ? { thumbnailFrameId: c.thumbnailFrameId } : {}),
    ...(c.previewFrameId != null ? { previewFrameId: c.previewFrameId } : {}),
    ...(c.deletedAt != null ? { deletedAt: c.deletedAt, deletedBy: c.deletedBy ?? undefined } : {}),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    frames: [],
  }))
  const byId = new Map(canvases.map((c) => [c.id, c]))
  for (const m of memberRows) {
    const c = byId.get(m.canvasId)
    if (!c) continue
    ;(c.memberIds ??= []).push(m.userId)
    if (m.role === 'view' || m.role === 'comment') c.memberRoles = { ...c.memberRoles, [m.userId]: m.role }
  }
  const trash = new Map<string, { frames: Frame[]; pages: DeletedPage[] }>()
  const trashOf = (canvasId: string) => {
    let entry = trash.get(canvasId)
    if (!entry) trash.set(canvasId, (entry = { frames: [], pages: [] }))
    return entry
  }
  for (const c of canvasRows) if (c.deletedPages?.length) trashOf(c.id).pages = c.deletedPages
  for (const { deletedAt, archiveOrigin, mountTag, ...f } of frameRows) {
    const mountSource = mountTag ? frameMountSource({ html: mountTag }) : undefined
    const frame = {
      ...f,
      ...(archiveOrigin ? { archiveOrigin } : {}),
      ...(mountSource ? { mountSource } : {}),
      pageId: f.pageId ?? undefined,
      demo: f.demo ?? undefined,
      hidden: f.hidden ?? undefined,
      locked: f.locked ?? undefined,
      lockEpoch: f.lockEpoch ?? undefined,
      lockAttestationId: f.lockAttestationId ?? undefined,
      lockedBy: f.lockedBy ?? undefined,
      lockedAt: f.lockedAt ?? undefined,
      lockReason: f.lockReason ?? undefined,
      nonScreenReason: f.nonScreenReason ?? undefined,
      z: f.z ?? undefined,
      rotation: f.rotation ?? undefined,
      ...(deletedAt != null ? { deletedAt } : {}),
    } as Frame
    unloadHtml(frame)
    if (deletedAt != null) {
      if (byId.has(f.canvasId)) trashOf(f.canvasId).frames.push(frame)
    } else byId.get(f.canvasId)?.frames.push(frame)
  }
  for (const c of canvases) c.frames.sort(byStack)
  for (const r of referenceRows) {
    const c = byId.get(r.canvasId)
    if (!c) continue
    ;(c.references ??= []).push({
      id: r.id,
      frameId: r.frameId,
      title: r.title,
      html: r.html,
      width: r.width,
      height: r.height,
      pinnedBy: r.pinnedBy,
      pinnedAt: r.pinnedAt,
    })
  }
  /* earlier revisions are read per canvas when something needs them (store.loadRevisions) */
  revisionsFiled.clear()
  for (const row of componentRows) {
    const c = byId.get(row.canvasId)
    if (!c) continue
    const { canvasId: _canvasId, code, source, status, deletedAt, deletedBy, renderRev, ...def } = row
    const read: ComponentDef = {
      ...def,
      ...(renderRev != null && renderRev < def.rev ? { renderRev } : {}),
      history: [],
      ...(code ? { code } : {}),
      ...(source ? { source } : {}),
      ...(status === 'deleted' ? { status, deletedAt: deletedAt ?? def.updatedAt, deletedBy: deletedBy ?? '' } : {}),
    }
    storedDefs.add(read)
    ;(c.components ??= []).push(read)
  }
  for (const g of guidelineRows) {
    const c = byId.get(g.canvasId)
    if (!c) continue
    ;(c.guidelines ??= []).push({
      name: g.name,
      markdown: g.markdown,
      ...(g.title != null ? { title: g.title } : {}),
      updatedAt: g.updatedAt,
      updatedBy: g.updatedBy,
      ...(g.x != null ? { x: g.x } : {}),
      ...(g.y != null ? { y: g.y } : {}),
    })
  }
  for (const row of tokenRows) {
    const c = byId.get(row.canvasId)
    if (!c) continue
    ;(c.tokens ??= []).push({
      name: row.name,
      type: row.type as TokenType,
      value: row.value,
      ...(row.themes && Object.keys(row.themes).length ? { themes: row.themes } : {}),
      ...(row.description != null ? { description: row.description } : {}),
      order: row.order,
      updatedAt: row.updatedAt,
      updatedBy: row.updatedBy,
    })
  }

  const decisions = new Map<string, DesignDecision[]>()
  for (const row of decisionRows) {
    const list = decisions.get(row.canvasId) ?? []
    if (list.length >= LOG_CAP) continue
    list.push({
      id: row.id,
      text: row.text,
      ...(row.summary != null ? { summary: row.summary } : {}),
      source: row.source as DesignDecision['source'],
      ...(row.frameId != null ? { frameId: row.frameId } : {}),
      from: row.fromName,
      ...(row.agentName != null ? { agentName: row.agentName } : {}),
      at: row.at,
      ...(row.distilledAt != null ? { distilledAt: row.distilledAt } : {}),
    })
    decisions.set(row.canvasId, list)
  }

  const proposals = new Map<string, MemoryProposal[]>()
  for (const row of proposalRows) {
    const list = proposals.get(row.canvasId) ?? []
    if (list.length >= LOG_CAP) continue
    list.push({
      id: row.id,
      guideName: row.guideName,
      ...(row.guideTitle != null ? { guideTitle: row.guideTitle } : {}),
      rule: row.rule,
      rationale: row.rationale,
      basedOn: row.basedOn.split(',').filter(Boolean),
      at: row.at,
      status: row.status as MemoryProposal['status'],
      ...(row.resolvedBy != null ? { resolvedBy: row.resolvedBy } : {}),
      ...(row.resolvedAt != null ? { resolvedAt: row.resolvedAt } : {}),
    })
    proposals.set(row.canvasId, list)
  }

  return { canvases, legacyCommentSelectors, decisions, proposals, trash }
}

/** One-time import of the pre-DB data/store.json so existing canvases survive. */
export async function importLegacyJson(): Promise<Canvas[] | null> {
  const file = path.join(process.cwd(), 'data', 'store.json')
  let parsed: Canvas[]
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null
  for (const c of parsed) {
    await db
      .insert(t.canvases)
      .values({ id: c.id, name: c.name, createdAt: c.createdAt, updatedAt: c.updatedAt })
      .onConflictDoNothing()
    for (const f of c.frames) await writeFrame(f)
  }
  fs.renameSync(file, `${file}.imported`)
  console.log(`[db] imported ${parsed.length} canvas(es) from legacy store.json`)
  return parsed
}

/* Lock pins (CHE-7062, G5b). `frame_pins` is the truth; `frame_pin_frames` holds one row per frame of an active
   pin, its primary key being what stops two pins from holding one frame even across processes. */
function pinRowOf(pin: Pin) {
  return {
    cardRequestId: pin.cardRequestId,
    pinId: pin.pinId,
    state: pin.state,
    frames: pin.frames,
    pickRequestId: pin.pickRequestId ?? null,
    pickedFrameId: pin.pickedFrameId ?? null,
    r1: pin.r1 ?? null,
    r2: pin.r2 ?? null,
    releaseReason: pin.releaseReason ?? null,
    stateChangedAt: pin.stateChangedAt,
    createdAt: pin.createdAt,
  }
}

export async function loadPins(): Promise<Pin[]> {
  const rows = await db.select().from(t.framePins)
  return rows.map((r) => ({
    cardRequestId: r.cardRequestId,
    pinId: r.pinId,
    state: r.state,
    frames: r.frames,
    ...(r.pickRequestId ? { pickRequestId: r.pickRequestId } : {}),
    ...(r.pickedFrameId ? { pickedFrameId: r.pickedFrameId } : {}),
    ...(r.r1 ? { r1: r.r1 } : {}),
    ...(r.r2 ? { r2: r.r2 } : {}),
    ...(r.releaseReason ? { releaseReason: r.releaseReason } : {}),
    stateChangedAt: r.stateChangedAt,
    createdAt: r.createdAt,
  }))
}

/** One transaction per pin step. `insert` takes the active rows with it; a RELEASED pin gives them up and may raise
 *  the epoch of its frames in the same commit (F1 on a void card). */
export async function writePin(pin: Pin, mode: 'insert' | 'update', epochs: { frameId: string; epoch: number }[] = []) {
  await db.transaction(async (tx) => {
    if (mode === 'insert') {
      await tx.insert(t.framePins).values(pinRowOf(pin))
      await tx
        .insert(t.framePinFrames)
        .values(pin.frames.map((f) => ({ frameId: f.frameId, cardRequestId: pin.cardRequestId })))
    } else {
      const { cardRequestId, ...set } = pinRowOf(pin)
      await tx.update(t.framePins).set(set).where(eq(t.framePins.cardRequestId, cardRequestId))
      if (pin.state === 'RELEASED')
        await tx.delete(t.framePinFrames).where(eq(t.framePinFrames.cardRequestId, cardRequestId))
    }
    for (const e of epochs) await tx.update(t.frames).set({ lockEpoch: e.epoch }).where(eq(t.frames.id, e.frameId))
  })
}
