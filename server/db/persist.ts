import fs from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from './index.ts'
import * as t from './schema.ts'
import { extractAssetIds } from '../assets.ts'
import type { Pin } from '../pinState.ts'
import { roleByAgentName } from '../../shared/agents.ts'
import { framePageId } from '../../shared/pages.ts'
import type { AttestationRow } from '../../shared/designCompleteness.ts'
import { isCommunityCategory } from '../../shared/types.ts'
import { storedLinkAccess } from '../../shared/canvasRole.ts'
import type {
  ActivityItem,
  ActorKind,
  AgentTask,
  CardScope,
  Canvas,
  DesignDecision,
  ElementComment,
  Frame,
  FrameVersion,
  FrameVersionInfo,
  GuidelineDoc,
  MemoryProposal,
  MemoryReference,
  RepoCardKind,
  RepoCardPayload,
  TaskFeedback,
} from '../../shared/types.ts'

/**
 * Write-through persistence: the in-memory maps stay the source of truth and
 * the hot path; every committed mutation is mirrored here asynchronously.
 * Nothing on the live path (presence, cursors, reveal ticks) awaits the DB.
 */

function swallow(p: Promise<unknown>) {
  p.catch((err) => console.error('[db] write failed', err))
}

/** every mutable canvas column, so insert and upsert can't drift apart */
function canvasColumns(c: Canvas) {
  return {
    name: c.name,
    pages: c.pages ?? null,
    guides: c.guides?.length ? c.guides : null,
    ownerId: c.ownerId ?? null,
    linkAccess: storedLinkAccess(c.linkAccess) ?? null,
    publishedAt: c.publishedAt ?? null,
    description: c.description ?? null,
    category: c.category ?? null,
    copyCount: c.copyCount ?? 0,
    workspaceId: c.workspaceId ?? null,
    projectId: c.projectId ?? null,
    updatedAt: c.updatedAt,
  }
}

export function saveCanvas(c: Canvas) {
  swallow(
    db
      .insert(t.canvases)
      .values({ id: c.id, ...canvasColumns(c), createdAt: c.createdAt })
      .onConflictDoUpdate({ target: t.canvases.id, set: canvasColumns(c) }),
  )
}

/** Persist a newly duplicated canvas as one unit. Unlike ordinary live edits,
 * duplication must not report success until every copied row is durable. */
export async function saveCanvasCopy(c: Canvas, authors: PageAuthorInput[] = []): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(t.canvases).values({ id: c.id, ...canvasColumns(c), createdAt: c.createdAt })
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
}

export function saveMember(canvasId: string, userId: string, addedBy: string, addedAt: number) {
  swallow(db.insert(t.canvasMembers).values({ canvasId, userId, addedBy, addedAt }).onConflictDoNothing())
}

export function deleteMember(canvasId: string, userId: string) {
  swallow(
    db.delete(t.canvasMembers).where(and(eq(t.canvasMembers.canvasId, canvasId), eq(t.canvasMembers.userId, userId))),
  )
}

/* Single-shot writes (one save per explicit edit) — no debounce needed. */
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
  swallow(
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
  swallow(db.delete(t.guidelines).where(and(eq(t.guidelines.canvasId, canvasId), eq(t.guidelines.name, name))))
}

/* Append-only doc history: a snapshot per save, '' marks a deletion. */
const MAX_GUIDELINE_VERSIONS = 50

export function saveGuidelineVersion(canvasId: string, name: string, markdown: string, by: string, at: number) {
  swallow(appendGuidelineVersion(canvasId, name, markdown, by, at))
}

async function appendGuidelineVersion(canvasId: string, name: string, markdown: string, by: string, at: number) {
  await db.insert(t.guidelineVersions).values({ id: nanoid(10), canvasId, name, markdown, savedAt: at, savedBy: by })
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
  swallow(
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
  swallow(db.delete(t.memoryReferences).where(eq(t.memoryReferences.id, id)))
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
  swallow(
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
  swallow(
    db
      .insert(t.memoryProposals)
      .values(row)
      .onConflictDoUpdate({
        target: t.memoryProposals.id,
        set: { status: row.status, resolvedBy: row.resolvedBy, resolvedAt: row.resolvedAt },
      }),
  )
}

/* Streaming appends update a frame's html on every chunk — debounce per frame
   so the DB sees one row write per burst, not one per keystroke of the reveal. */
const frameTimers = new Map<string, NodeJS.Timeout>()
const FRAME_DEBOUNCE_MS = 400

/** Persist a duplicated page as one unit: the canvas's new page list and
 * every copied frame land together or not at all, so a copy is never half
 * there after a crash. Like saveCanvasCopy, success means durable. */
export async function savePageCopy(
  c: Canvas,
  frames: Frame[],
  beforeCommit?: () => void,
  /** the ledger rows of the copy, read at the commit so a writer that landed meanwhile is inherited too */
  authors: () => PageAuthorInput[] = () => [],
): Promise<void> {
  let written: PageAuthorInput[] = []
  await db.transaction(async (tx) => {
    await tx.update(t.canvases).set(canvasColumns(c)).where(eq(t.canvases.id, c.id))
    written = authors()
    await insertAuthors(tx, written)
    if (!frames.length) return beforeCommit?.()
    await tx.insert(t.frames).values(
      frames.map((frame) => ({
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
      })),
    )
    const refs = frames.flatMap((frame) =>
      [...extractAssetIds(frame.html)].map((assetId) => ({ assetId, frameId: frame.id })),
    )
    if (refs.length) await tx.insert(t.assetRefs).values(refs)
    /* the last word before the rows become durable: a throw here rolls the whole copy back */
    beforeCommit?.()
  })
  rememberAuthors(written)
}

export function saveFrame(f: Frame, immediate = false) {
  const existing = frameTimers.get(f.id)
  if (existing) clearTimeout(existing)
  if (immediate) {
    frameTimers.delete(f.id)
    swallow(writeFrame(f))
    return
  }
  frameTimers.set(
    f.id,
    setTimeout(() => {
      frameTimers.delete(f.id)
      swallow(writeFrame(f)) // f is mutated in place by the store, so the ref holds the latest state
    }, FRAME_DEBOUNCE_MS),
  )
}

/* Frame rows and their ledger rows (page_authors) become durable together. Every frame write and
   delete runs on one serial queue; each job takes the ledger rows pending for its frame in the same
   tick it reads the frame, and commits them in one transaction with the frame. A failed commit puts
   the rows back and leaves the frame row as it was, so the next write or flush retries both and a
   frame state is never durable without the writers that produced it. */
let frameQueue: Promise<unknown> = Promise.resolve()
const pendingAuthors = new Map<string, (typeof t.pageAuthors.$inferInsert)[]>()

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

function serial(job: () => Promise<unknown>) {
  const run = frameQueue.then(job)
  frameQueue = run.catch(() => undefined)
  return run
}

function takeAuthors(frameId: string) {
  const taken = pendingAuthors.get(frameId) ?? []
  pendingAuthors.delete(frameId)
  return taken
}

/** Run `work` with the frame's pending ledger rows inserted in the same transaction; keep the rows on failure. */
async function withAuthors(frameId: string, work: (tx: Tx) => Promise<unknown>) {
  const authors = takeAuthors(frameId)
  try {
    await db.transaction(async (tx) => {
      if (authors.length) await tx.insert(t.pageAuthors).values(authors).onConflictDoNothing()
      await work(tx)
    })
  } catch (err) {
    pendingAuthors.set(frameId, [...authors, ...(pendingAuthors.get(frameId) ?? [])])
    throw err
  }
}

/** Awaited frame write (CHE-7062 B7): a lock or unlock is answered only once this resolves. It cancels the
 *  debounced write of the same frame, which would only repeat it. */
export async function saveFrameNow(f: Frame): Promise<void> {
  const pending = frameTimers.get(f.id)
  if (pending) clearTimeout(pending)
  frameTimers.delete(f.id)
  await writeFrame(f)
}

function writeFrame(f: Frame) {
  return serial(async () => {
    const row = {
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
      approval: f.approval ?? null,
    }
    const { id, createdAt, ...set } = row
    await withAuthors(f.id, (tx) => tx.insert(t.frames).values(row).onConflictDoUpdate({ target: t.frames.id, set }))
    await syncAssetRefs(f.id, f.html)
  })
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

export function saveFrameVersion(version: FrameVersion) {
  queueVersionWrite(version.frameId, version.canvasId, () => appendFrameVersion(version))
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
    html: row.html,
  }
}

/* asset_refs is a projection of frame HTML: recompute this frame's full ref
   set on every durable write (never increment/decrement — nothing to drift).
   Boot reconciles the whole table, so a lost write here self-heals. */
async function syncAssetRefs(frameId: string, html: string) {
  const ids = [...extractAssetIds(html)]
  await db.delete(t.assetRefs).where(eq(t.assetRefs.frameId, frameId))
  if (ids.length) {
    await db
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

export function deleteCanvas(canvasId: string) {
  /* refs must go before the frames rows the subquery reads */
  swallow(
    db
      .delete(t.assetRefs)
      .where(
        inArray(
          t.assetRefs.frameId,
          db.select({ id: t.frames.id }).from(t.frames).where(eq(t.frames.canvasId, canvasId)),
        ),
      )
      .then(() => db.delete(t.frames).where(eq(t.frames.canvasId, canvasId))),
  )
  swallow(db.delete(t.tasks).where(eq(t.tasks.canvasId, canvasId)))
  swallow(db.delete(t.designAttestations).where(eq(t.designAttestations.canvasId, canvasId)))
  swallow(db.delete(t.feedback).where(eq(t.feedback.canvasId, canvasId)))
  swallow(db.delete(t.comments).where(eq(t.comments.canvasId, canvasId)))
  swallow(db.delete(t.activity).where(eq(t.activity.canvasId, canvasId)))
  swallow(db.delete(t.guidelines).where(eq(t.guidelines.canvasId, canvasId)))
  swallow(db.delete(t.guidelineVersions).where(eq(t.guidelineVersions.canvasId, canvasId)))
  swallow(
    pendingVersionWrites((_, c) => c === canvasId).then(() =>
      db.delete(t.frameVersions).where(eq(t.frameVersions.canvasId, canvasId)),
    ),
  )
  swallow(db.delete(t.memoryReferences).where(eq(t.memoryReferences.canvasId, canvasId)))
  swallow(db.delete(t.decisions).where(eq(t.decisions.canvasId, canvasId)))
  swallow(db.delete(t.memoryProposals).where(eq(t.memoryProposals.canvasId, canvasId)))
  swallow(db.delete(t.canvasMembers).where(eq(t.canvasMembers.canvasId, canvasId)))
  swallow(db.delete(t.canvases).where(eq(t.canvases.id, canvasId)))
}

export function deleteFrame(frameId: string) {
  const timer = frameTimers.get(frameId)
  if (timer) {
    clearTimeout(timer)
    frameTimers.delete(frameId)
  }
  swallow(
    serial(async () => {
      await withAuthors(frameId, (tx) => tx.delete(t.frames).where(eq(t.frames.id, frameId)))
      await db.delete(t.assetRefs).where(eq(t.assetRefs.frameId, frameId))
    }),
  )
  queueVersionWrite(frameId, versionWrites.get(frameId)?.canvasId ?? '', () =>
    db.delete(t.frameVersions).where(eq(t.frameVersions.frameId, frameId)),
  )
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

/** The ledger rows of the given pages, committed ones and the ones still queued with their frame's next save,
 *  so a writer whose frame has not been saved yet is still named (the author set fails closed, never open).
 *  Waits for the running saves first: a job that fails puts its rows back, and the snapshot must see them. */
export async function listPageAuthorsOf(pages: { canvasId: string; pageId: string }[]): Promise<PageAuthorRow[]> {
  if (!pages.length) return []
  await frameQueue
  const wanted = new Set(pages.map((p) => `${p.canvasId}\u0000${p.pageId}`))
  const queued = ([...pendingAuthors.values()].flat() as PageAuthorRow[]).filter((row) =>
    wanted.has(`${row.canvasId}\u0000${row.pageId}`),
  )
  const committed = await db
    .select()
    .from(t.pageAuthors)
    .where(inArray(t.pageAuthors.canvasId, [...new Set(pages.map((p) => p.canvasId))]))
  return [...committed.filter((row) => wanted.has(`${row.canvasId}\u0000${row.pageId}`)), ...queued]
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

async function insertAuthors(tx: Tx, inputs: PageAuthorInput[]) {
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
  await frameQueue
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
    const parsed = JSON.parse(scope) as CardScope
    return typeof parsed?.frameId === 'string' ? { scope: parsed } : {}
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

/* Task rows are written as whole snapshots and never awaited by callers, so
   two quick edits could otherwise race on the pool and leave the older one
   in the table. Writes to the same task queue behind each other instead. */
const taskWrites = new Map<string, Promise<unknown>>()

export function saveTask(canvasId: string, task: AgentTask) {
  const row = {
    id: task.id,
    canvasId,
    agentName: task.agentName,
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
          color: row.color,
          claimedAt: row.claimedAt,
          failedAt: row.failedAt,
          failureReason: row.failureReason,
          pipeline: row.pipeline,
          stage: row.stage,
          frameIds: row.frameIds,
        },
      })
  const queued = (taskWrites.get(task.id) ?? Promise.resolve()).then(write, write)
  taskWrites.set(task.id, queued)
  swallow(queued.finally(() => taskWrites.get(task.id) === queued && taskWrites.delete(task.id)))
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
    completedAt: fb.completedAt ?? null,
    failedAt: fb.failedAt ?? null,
    failureReason: fb.failureReason ?? null,
  }
  swallow(
    db
      .insert(t.feedback)
      .values(row)
      .onConflictDoUpdate({
        target: t.feedback.id,
        set: {
          deliveredAt: row.deliveredAt,
          claimedBy: row.claimedBy,
          completedAt: row.completedAt,
          failedAt: row.failedAt,
          failureReason: row.failureReason,
        },
      }),
  )
}

export function saveComment(c: ElementComment) {
  const row = {
    id: c.id,
    canvasId: c.canvasId,
    frameId: c.frameId ?? null,
    selector: c.selector,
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
    parentId: c.parentId ?? null,
  }
  swallow(
    db
      .insert(t.comments)
      .values(row)
      .onConflictDoUpdate({
        target: t.comments.id,
        set: {
          claimedBy: row.claimedBy,
          claimedAt: row.claimedAt,
          failedAt: row.failedAt,
          failureReason: row.failureReason,
          resolvedBy: row.resolvedBy,
          resolvedAt: row.resolvedAt,
        },
      }),
  )
}

export function saveActivity(canvasId: string, item: ActivityItem) {
  swallow(
    db.insert(t.activity).values({
      id: item.id,
      canvasId,
      actorName: item.actorName,
      actorKind: item.actorKind,
      actorColor: item.actorColor,
      message: item.message,
      frameId: item.frameId ?? null,
      at: item.at,
    }),
  )
}

/** Flush pending debounced frame writes and queued version writes (called
 *  on shutdown): a design must not survive a restart without its history. */
export async function flush(getFrame: (id: string) => Frame | undefined): Promise<void> {
  /* drain the saves already running first: a job that fails puts its ledger rows back, and the
     snapshot below must see them so this flush retries them */
  await frameQueue
  const ids = new Set([...frameTimers.keys(), ...pendingAuthors.keys()])
  for (const [, timer] of frameTimers) clearTimeout(timer)
  frameTimers.clear()
  const results = await Promise.allSettled(
    [...ids].map((id) => {
      const f = getFrame(id)
      /* no live frame: a deleted one whose delete failed, so retry the delete with its ledger rows */
      return f ? writeFrame(f) : serial(() => withAuthors(id, (tx) => tx.delete(t.frames).where(eq(t.frames.id, id))))
    }),
  )
  for (const result of results)
    if (result.status === 'rejected') console.error('[db] flush write failed', result.reason)
  await pendingVersionWrites(() => true)
}

/* ------------------------------------------------------------------ */
/* Boot hydration                                                     */
/* ------------------------------------------------------------------ */

export interface Hydrated {
  canvases: Canvas[]
  tasks: Map<string, AgentTask[]> // canvasId -> newest first
  feedback: Map<string, TaskFeedback[]>
  comments: Map<string, ElementComment[]>
  activity: Map<string, ActivityItem[]>
  decisions: Map<string, DesignDecision[]>
  proposals: Map<string, MemoryProposal[]>
}

const LOG_CAP = 100

export async function hydrate(): Promise<Hydrated> {
  const [
    canvasRows,
    frameRows,
    taskRows,
    feedbackRows,
    commentRows,
    activityRows,
    guidelineRows,
    referenceRows,
    decisionRows,
    proposalRows,
    memberRows,
  ] = await Promise.all([
    db.select().from(t.canvases),
    db.select().from(t.frames),
    db.select().from(t.tasks).orderBy(desc(t.tasks.startedAt)),
    db.select().from(t.feedback).orderBy(desc(t.feedback.at)),
    db.select().from(t.comments).orderBy(desc(t.comments.at)),
    db.select().from(t.activity).orderBy(desc(t.activity.at)),
    db.select().from(t.guidelines).orderBy(t.guidelines.name),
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
    ownerId: c.ownerId ?? undefined,
    /* 'view' / 'comment' / 'edit'; null and anything unknown read as private */
    linkAccess: storedLinkAccess(c.linkAccess),
    ...(c.publishedAt != null ? { publishedAt: c.publishedAt } : {}),
    ...(c.description ? { description: c.description } : {}),
    ...(isCommunityCategory(c.category) ? { category: c.category } : {}),
    ...(c.copyCount ? { copyCount: c.copyCount } : {}),
    ...(c.workspaceId ? { workspaceId: c.workspaceId } : {}),
    ...(c.projectId ? { projectId: c.projectId } : {}),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    frames: [],
  }))
  const byId = new Map(canvases.map((c) => [c.id, c]))
  for (const m of memberRows) {
    const c = byId.get(m.canvasId)
    if (c) (c.memberIds ??= []).push(m.userId)
  }
  for (const f of frameRows)
    byId.get(f.canvasId)?.frames.push({
      ...f,
      pageId: f.pageId ?? undefined,
      demo: f.demo ?? undefined,
      hidden: f.hidden ?? undefined,
      locked: f.locked ?? undefined,
      lockEpoch: f.lockEpoch ?? undefined,
      lockAttestationId: f.lockAttestationId ?? undefined,
    })
  for (const c of canvases) c.frames.sort((a, b) => a.createdAt - b.createdAt)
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

  const now = Date.now()
  const interruptedReason = 'The agent stopped before finishing. Retry when you are ready.'
  const tasks = new Map<string, AgentTask[]>()
  for (const row of taskRows) {
    const list = tasks.get(row.canvasId) ?? []
    /* A task still open across a restart belongs to an agent that's gone.
       Ordinary status tasks close; claimed board cards pause in a visible
       failed state and require a human retry. */
    const isOpenCard = row.queuedBy != null && row.endedAt == null
    /* the cap bounds history, never open work: an unfinished card older than
       the newest hundred rows still belongs on the board (same rule as
       actions.trimTaskLog keeps in memory) */
    if (list.length >= LOG_CAP && !isOpenCard) continue
    const endedAt = isOpenCard ? undefined : (row.endedAt ?? now)
    const interruptedCard = isOpenCard && !!row.agentName
    const failedAt = row.failedAt ?? (interruptedCard ? now : undefined)
    const failureReason = row.failureReason ?? (interruptedCard ? interruptedReason : undefined)
    if (row.endedAt == null && !isOpenCard) swallow(db.update(t.tasks).set({ endedAt }).where(eq(t.tasks.id, row.id)))
    if (interruptedCard && row.failedAt == null) {
      swallow(db.update(t.tasks).set({ failedAt, failureReason }).where(eq(t.tasks.id, row.id)))
    }
    list.push({
      id: row.id,
      agentName: row.agentName,
      ...(row.owner != null ? { owner: row.owner } : {}),
      color: row.color,
      status: row.status,
      startedAt: row.startedAt,
      ...(endedAt !== undefined ? { endedAt } : {}),
      ...(row.auto ? { auto: true } : {}),
      ...(row.queuedBy != null ? { queuedBy: row.queuedBy } : {}),
      ...(row.queuedByUserId != null ? { queuedByUserId: row.queuedByUserId } : {}),
      ...(row.claimedAt != null ? { claimedAt: row.claimedAt } : {}),
      ...(failedAt !== undefined ? { failedAt } : {}),
      ...(failureReason !== undefined ? { failureReason } : {}),
      ...(row.pipeline ? { pipeline: row.pipeline.split(',').filter(Boolean) } : {}),
      ...(row.stage != null ? { stage: row.stage } : {}),
      ...(row.attachments ? { attachments: row.attachments.split(',').filter(Boolean) } : {}),
      ...repoCardFields(row.kind, row.payload),
      ...scopeField(row.scope),
      ...(row.frameIds ? { frameIds: row.frameIds.split(',').filter(Boolean) } : {}),
      ...(row.multicaTaskId ? { multicaTaskId: row.multicaTaskId } : {}),
    })
    tasks.set(row.canvasId, list)
  }

  const feedback = new Map<string, TaskFeedback[]>()
  for (const row of feedbackRows) {
    const list = feedback.get(row.canvasId) ?? []
    if (list.length >= LOG_CAP) continue
    /* only resident agents run in-process; feedback claimed by an outside MCP
       agent may still be in flight elsewhere, so it is left alone */
    const interrupted =
      roleByAgentName(row.claimedBy ?? undefined) != null &&
      row.deliveredAt != null &&
      row.completedAt == null &&
      row.failedAt == null
    const failedAt = row.failedAt ?? (interrupted ? now : undefined)
    const failureReason = row.failureReason ?? (interrupted ? interruptedReason : undefined)
    if (interrupted) swallow(db.update(t.feedback).set({ failedAt, failureReason }).where(eq(t.feedback.id, row.id)))
    list.push({
      id: row.id,
      taskId: row.taskId,
      canvasId: row.canvasId,
      agentName: row.agentName,
      ...(row.targetAgent != null ? { targetAgent: row.targetAgent } : {}),
      from: row.fromName,
      ...(row.fromUserId != null ? { fromUserId: row.fromUserId } : {}),
      text: row.text,
      at: row.at,
      ...(row.deliveredAt != null ? { deliveredAt: row.deliveredAt } : {}),
      ...(row.claimedBy != null ? { claimedBy: row.claimedBy } : {}),
      ...(row.completedAt != null ? { completedAt: row.completedAt } : {}),
      ...(failedAt !== undefined ? { failedAt } : {}),
      ...(failureReason !== undefined ? { failureReason } : {}),
    })
    feedback.set(row.canvasId, list)
  }

  const comments = new Map<string, ElementComment[]>()
  for (const row of commentRows) {
    const list = comments.get(row.canvasId) ?? []
    if (list.length >= LOG_CAP) continue
    const interrupted = row.claimedBy != null && row.resolvedAt == null && row.failedAt == null
    const failedAt = row.failedAt ?? (interrupted ? now : undefined)
    const failureReason = row.failureReason ?? (interrupted ? interruptedReason : undefined)
    if (interrupted) swallow(db.update(t.comments).set({ failedAt, failureReason }).where(eq(t.comments.id, row.id)))
    list.push({
      id: row.id,
      canvasId: row.canvasId,
      ...(row.frameId != null ? { frameId: row.frameId } : {}),
      selector: row.selector,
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
      ...(row.parentId != null ? { parentId: row.parentId } : {}),
    })
    comments.set(row.canvasId, list)
  }

  const activity = new Map<string, ActivityItem[]>()
  for (const row of activityRows) {
    const list = activity.get(row.canvasId) ?? []
    if (list.length >= LOG_CAP) continue
    list.push({
      id: row.id,
      actorName: row.actorName,
      actorKind: row.actorKind as ActivityItem['actorKind'],
      actorColor: row.actorColor,
      message: row.message,
      frameId: row.frameId ?? undefined,
      at: row.at,
    })
    activity.set(row.canvasId, list)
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

  return { canvases, tasks, feedback, comments, activity, decisions, proposals }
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
