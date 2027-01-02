import { reportError } from './errorReports.ts'
import { mintView } from './canvasView.ts'
import { mountPictureOrNextStep } from './mountPicture.ts'
import { detectMountUrl as pictureMountUrl } from '../shared/mountApps.ts'
import { env } from './env.ts'
import { linkOrigin } from './links.ts'
import { resolveAgentBrand } from '../shared/agentBrand.ts'
import { agentKeyOf, isAgentsTask } from '../shared/agentIdentity.ts'
import { MAX_DECISION_CHARS } from '../shared/designDecisions.ts'
import { SourceRefSchema } from '../shared/comments.ts'
import { DEFAULT_COMPILE_TOOL_NAME, extraCompileToolNames, registerMountCompileTool } from './mountCompile.ts'
import { registerMountFormatTool } from './mountFormat.ts'
import { registerMountSwitchTool } from './mountSwitchTool.ts'
import { mountNames, mountRef } from '../shared/mountSwitch.ts'
import { findBranchPage, pageMount, samePageMount } from '../shared/mountPages.ts'
import { transaction } from './journal.ts'
import { frameSource, withPageSources, withRepositories } from './mountSource.ts'
import { mountCopyWarning } from './mountCopy.ts'
import { fetchMountedApps, MOUNT_FRAME_DEFAULT_SIZE, mountFrameFromInput, verifyMountPublished } from './mountFrames.ts'
import packageJson from '../package.json' with { type: 'json' }
import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from './db/index.ts'
import * as authSchema from './db/auth-schema.ts'
import {
  ARCHIVE_PAGE_ID,
  canvasPages,
  defaultWritePageId,
  framePageId,
  MAX_CANVAS_NAME,
  MAX_PAGE_NAME,
  pageFrames,
} from '../shared/pages.ts'
import { normalizePageBackground } from '../shared/pageBackground.ts'
import { MULTICA_TASK_HEADER, parseMulticaTaskId } from '../shared/pageIssue.ts'
import { attestPage } from './designAttestations.ts'
import { sloplintEntries } from './sloplintInput.ts'
import { frameLintRunProperties, runLintFrames } from './lintFramesTool.ts'
import { AFTER_PATTERN, FRAME_ID_PATTERN, FrameLintInputError, WINDOW_SIZE } from '../shared/frameLintResult.ts'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { compareMountShots } from './mountShots.ts'
import { SnapshotError } from './pageSnapshots.ts'
import { FrameStaleError, NO_OPEN_PAGE, NoOpenPageError, PageLimitError, PurgeInProgressError, store } from './store.ts'
import { PageFinishedError } from './pageState.ts'
import { PolicyRefused } from './writePolicy.ts'
import { updateFrameMeta } from './pageTools.ts'
import { inlineDataRefusal } from './inlineData.ts'
import { composedHtml, stampRender } from './frameCompose.ts'
import { TOOL_SHAPES, type SharedToolName } from './agentToolShapes.ts'
import { sharedToolHandler } from './sharedToolHandlers.ts'
import { isImportWriteFailure, runCanvasWrite } from './canvasWrites.ts'
import { FIT_NEEDS_HTML, type FittedFrame, fitNotes, fitWrittenFrame, updateFrameMetaWithFit } from './frameFit.ts'
import { MAX_FONT_BYTES } from '../shared/fonts.ts'
import { addCanvasFont, uploadedFontResult } from './canvasFontUpload.ts'
import * as actions from './actions.ts'
import { warmReconEvidence } from './reconGuard.ts'
import { warmTaskIdentity, writeContextFor } from './writePolicy.ts'
import { deliverRepoCard, readRepoFilesFor, repoCardBrief, repoCardTask } from './githubRecon.ts'
import { canApproveCanvas, canvasRole, canvasesFor, folderAccess, folderRoleFor, isAdmin, mayFileIn } from './access.ts'
import { listPerformanceBuilds, summarizePerformance } from './canvasPerformance.ts'
import { roleAllows, type CanvasRole } from '../shared/canvasRole.ts'
import { isAgentKeySecret, verifyAgentKey } from './agentKeys.ts'
import { touchMcpToken } from './mcpConnections.ts'
import { MCP_SCOPES, mcpGrant } from './mcpOAuth.ts'
import * as workspaces from './workspaces.ts'
import * as folders from './folders.ts'
import { getUserName, isBanned } from './auth.ts'
import { capture, captureThrottled } from './analytics.ts'
import { captureFeature } from './featureEvents.ts'
import { inspectFrame, renderFrame } from './screenshot.ts'
import { assertServerRenderable } from './mountRender.ts'
import { imagesForFrames } from './assets.ts'
import { renderedHeight } from './renderLimits.ts'
import {
  MAX_PDF_FRAMES,
  PDF_UNAVAILABLE_MESSAGE,
  pdfFileName,
  pdfRendererAvailable,
  renderFramesPdf,
  selectPdfFrames,
  takePdfExportSlot,
} from './pdfExport.ts'
import { primeImage } from './previews.ts'
import { layerExport } from './layerExport.ts'
import { renderStamp } from './styleVersion.ts'
import {
  DEFAULT_EXPORT_SCALE,
  MAX_EXPORT_SCALE,
  MIN_EXPORT_SCALE,
  exportPixelSize,
  fitExportScale,
  fullFrameRenderScale,
  parseExportScale,
} from '../shared/exportScale.ts'
import { COMPOSE_CHECK, GUIDE_TOPIC_SUMMARIES, GUIDE_TOPICS, guideFor } from './guide.ts'
import {
  describeInspiration,
  INSPIRATION_NO_MATCH_NOTE,
  INSPIRATION_UNAVAILABLE_NOTE,
  INSPIRATION_USAGE_NOTE,
  inspirationSearchEnabled,
  searchInspiration,
} from './inspiration.ts'
import { ESCAPED_HTML_NOTE, looksEscapedHtml } from './escapedHtml.ts'
import * as assets from './assets.ts'
import { uploadCap } from './entitlements.ts'
import * as imageSearch from './imageSearch.ts'
import * as imageGen from './imageGen.ts'
import * as backgrounds from './backgrounds.ts'
import { viewWebsite } from './website.ts'
import { createImportedWebpageFrame } from './webpageImport.ts'
import { normalizeImportUrl } from './importer.ts'
import { extensions, type McpToolHelpers } from './extensions.ts'
import { websiteAccessErrorMessage } from './websiteAccess.ts'
import { mentionedRole } from '../shared/agents.ts'
import { resolveCommentMentions, threadAuthorIds } from './canvasPeople.ts'
import * as allowance from './allowance.ts'
import { embedsPreview, previewOf, previewToolMeta, registerFramePreview, type CanvasPreview } from './chatgptApp.ts'
import * as persist from './db/persist.ts'
import * as bridge from './bridge.ts'
import { MAX_BRIDGE_TEXT } from '../shared/bridge.ts'
import { recordAgentFeedback } from './agentFeedback.ts'
import type { AgentFeedbackCategory, AgentFeedbackKind } from '../shared/agentFeedback.ts'
import {
  compactFrameHtml,
  frameEditProblem,
  unbalancedProblem,
  findComponent,
  instancesIn,
} from './componentActions.ts'
import { canvasOverview, frameSummary, MAX_CANVAS_OVERVIEW_BYTES } from './canvasOverview.ts'
import {
  COMPONENT_TOOLS,
  componentWriteNotes,
  libraryFeatureEvent,
  runComponentTool,
  streamChunkNotes,
} from './componentTools.ts'
import { componentSystemPlan } from './reuseNotes.ts'
import { previewCombinations, previewDescription, previewProps, renderPreview } from './componentPreview.ts'
import { componentSignature } from '../shared/components.ts'

/* What every agent gets in the handshake. Claude Code cuts server instructions at 4,096
   characters (older versions at 2,048) and ChatGPT reads the first 512 most, so this is the
   rules that break the work when skipped, in order of how much; everything else is in
   get_guide (tests/mcpInstructions.test.ts holds the budget). */
export const INSTRUCTIONS = `Doop is a shared multiplayer design canvas: humans and AI agents design together in real time. Canvases hold frames, artboards that render complete HTML documents live for everyone viewing.

You MUST call get_guide({ topic: "doop-instructions" }) before using other Doop tools, and again if a long conversation may have dropped it. It lists further topics (images, components, prototypes, redesigns…) to load when a task needs one.

- Call get_canvas before adding or editing frames. Pick one agent_name and pass it on every call; set_status says what you are working on.
- HUMAN FEEDBACK blocks in tool results are requests from people on the canvas: handle them before your own plan.
- Tokens: colours, fonts and sizes are var(--name) from the canvas's design tokens. No tokens yet: create_tokens before the first frame. Never a palette on a frame's :root.
- Components: before the first screen, set up the canvas's component system with create_components (primitives like Button and Input, patterns like nav and card), then compose screens from it. Anything get_canvas lists goes in as <doop-use component="Name" …>, never redrawn.
- Style guides: read the canvas's with get_guidelines before designing, and follow them.
- Create with create_frame, then stream append_frame_html one section per call. Small changes: edit_frame_html. Rename, move, resize: update_frame.
- After every create or significant edit, call get_frame_screenshot and fix what looks wrong.
- Keep every data-doop-* attribute when you rewrite markup: comments, links and prototype wiring hang on them.
- A request naming a site or URL: call import_webpage FIRST and design from what is there; view_website is only for read-only inspection.
- Images come from search_images, search_icons, search_logos, upload_asset or generate_image. Never a base64 data: URI, a placeholder logo or an invented brand.
- Only ready_for_dev is human sign-off; never approve a frame unasked.
- When Doop gets in your way, call report_issue, then carry on.`

/** What this server's integrations add to the main guide. */

function extensionGuideLines(): string[] {
  return extensions.flatMap((extension) => extension.mcpGuideLines ?? [])
}

function text(data: unknown) {
  return { content: [{ type: 'text' as const, text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] }
}

/** Result payload plus a workflow nudge the agent reads at its decision point. */
function textWithNudge(data: unknown, nudge: string) {
  return {
    content: [
      { type: 'text' as const, text: JSON.stringify(data, null, 2) },
      { type: 'text' as const, text: nudge },
    ],
  }
}

const REVIEW_NUDGE =
  'You have not seen this design yet. Call get_frame_screenshot on it now, judge it against the review checkpoints (fit, spacing, hierarchy, contrast, alignment, realism), and fix any issues before moving on.'

import type { Actor, Frame } from '../shared/types.ts'
import { loadToolTargets } from './toolLoads.ts'
import { registerWebhookTools } from './mcpWebhooks.ts'
import { rateLimiter } from './rateLimit.ts'
import { registerFolderTools } from './mcpFolders.ts'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'

/** Reaches agents whose session predates set_status (or who skipped the guide). */
type ToolContent = { content: { type: 'text' | 'image'; [k: string]: unknown }[] }

async function appendStatusNudge<T extends ToolContent>(result: T, canvasId: string, actor?: Actor): Promise<T> {
  if (!actor) return result
  if (await actions.hasAnnouncedTask(canvasId, actor)) return result
  result.content.push({
    type: 'text' as const,
    text: 'You have not announced what you are working on. Call set_status with a one-line, present-tense summary (e.g. "Designing a pricing page, dark editorial style") — it shows live next to your name and builds your task history in the panel. Update it when your focus shifts; clear it with "" when done.',
  })
  return result
}

/** Tells an agent its markup arrived escaped — actions.ts already decoded it. */
function withEscapeNote<T extends { content: { type: 'text' | 'image'; [k: string]: unknown }[] }>(
  result: T,
  sent: string,
): T {
  if (looksEscapedHtml(sent)) result.content.push({ type: 'text' as const, text: ESCAPED_HTML_NOTE })
  return result
}

/** What a frame write could not do with components. */
function withComponentNotes<T extends ToolContent>(result: T, frame: Frame, options?: { review?: boolean }): T {
  return withNotesFirst(result, componentWriteNotes(frame, options))
}

/** What fit_to_content did, right after the result's data: it says what the frame's size now is. */
function withFitNote<T extends ToolContent>(result: T, fit: FittedFrame | undefined): T {
  return withNotesFirst(result, fitNotes(fit))
}

/** Notes right after the result's data, ahead of the generic nudges: they name the call to make. */
function withNotesFirst<T extends ToolContent>(result: T, notes: string[]): T {
  result.content.splice(1, 0, ...notes.map((note) => ({ type: 'text' as const, text: note })))
  return result
}

/** A PDF returned inline as base64; beyond this, export fewer frames. */
const MAX_MCP_PDF_BYTES = 15_000_000

/** Tells the agent a very tall frame's screenshot stops short of its bottom. */
function croppedNote(frame: Frame, scale: number): string {
  const height = renderedHeight(frame, scale)
  return height < Math.round(frame.height) ? ` — cropped to the top ${height}px (pixel budget)` : ''
}

function err(message: string) {
  return { content: [{ type: 'text' as const, text: `Error: ${message}` }], isError: true }
}

/** A frame write the store refused (locked, or changed since read) as a tool error; any other failure is real. */
function refusalOf(e: unknown) {
  if (
    e instanceof PolicyRefused /* a locked frame (FrameLockedError is one), or any other store policy refusal */ ||
    e instanceof FrameStaleError ||
    e instanceof actions.FrameWriteKeyConflictError ||
    e instanceof actions.FrameEditError ||
    e instanceof NoOpenPageError ||
    e instanceof PurgeInProgressError
  )
    return err(e.message)
  throw e
}

const idempotencyKey = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe(
    'Makes the write safe to retry: a call repeated with the same key and the same input writes nothing and answers with the first result (replay: true); the same key with different input is an error. Use a fresh key per intended write.',
  )
const versionName = z
  .string()
  .max(200)
  .optional()
  .describe('Names the version this write saves (only with idempotency_key); it shows in the frame’s history')

/** `expected_updated_at` of edit_frame_html and append_frame_html: the store checks it in the tick of the write. */
function expectedMs(expected: string | undefined): { ms?: number } | { bad: ReturnType<typeof err> } {
  if (expected === undefined) return {}
  const ms = Date.parse(expected)
  if (Number.isNaN(ms)) return { bad: err('expected_updated_at must be an ISO timestamp, as updatedAt from get_frame') }
  return { ms }
}

/** The write fence of set_frame_html: `expected` is the frame's updatedAt as get_frame returns it (ISO string).
 *  Returns an error result when the write must be refused, otherwise undefined. Pure and synchronous, so the caller's
 *  check and write happen in one tick, like the REST requireFrame. */
function fenceError(frame: { id: string; updatedAt: number }, expected: string | undefined) {
  if (expected === undefined) {
    return env.DOOP_MCP_REQUIRE_FENCE
      ? err(
          `expected_updated_at is required (DOOP_MCP_REQUIRE_FENCE is on): pass the updatedAt from your last get_frame of ${frame.id}`,
        )
      : undefined
  }
  const at = Date.parse(expected)
  if (Number.isNaN(at)) return err('expected_updated_at must be an ISO timestamp, as updatedAt from get_frame')
  if (at === frame.updatedAt) return undefined
  return err(
    `The frame changed since you read it: current updatedAt is ${new Date(frame.updatedAt).toISOString()}. Re-read it with get_frame and redo your edit.`,
  )
}

/** Reaches agents that start designing without having read the canvas's style guides. */
function withGuidelinesNudge<T extends { content: { type: 'text' | 'image'; [k: string]: unknown }[] }>(
  result: T,
  canvasId: string,
  actor?: Actor,
): T {
  if (!actor) return result
  const docs = store.getGuidelines(canvasId)
  if (docs.length === 0 || actions.hasSeenGuidelines(canvasId, agentKeyOf(actor))) return result
  result.content.push({
    type: 'text' as const,
    text: `This canvas has style guides you have not read: ${docs.map((d) => d.name).join(', ')}. Call get_guidelines({ canvas_id, name }) for each relevant one NOW and make your design follow them.`,
  })
  return result
}

/** Whose work a task is, as the agent reading about it should hear it: its
 *  own, another agent's, or another agent going by its own name (two
 *  people's agents may both be "Claude"). */
function whoseWork(task: { agentName: string; agentKey?: string }, actor: Actor): string {
  if (isAgentsTask(task, actor)) return 'your'
  if (task.agentName === actor.name) return `another ${task.agentName}’s`
  return `${task.agentName}’s`
}

/** Claimed feedback as an agent is handed it, by get_feedback and by the agent API
 *  (server/agentApi.ts): who asked, what for, and whose work it is about. */
export async function describeFeedback(
  canvasId: string,
  claimed: Awaited<ReturnType<typeof actions.takeFeedbackFor>>,
  actor: Actor,
): Promise<{ from: string; text: string; about?: string; at: string }[]> {
  const tasks = await actions.tasks(canvasId)
  return claimed.map((item) => {
    const task = tasks.find((candidate) => candidate.id === item.taskId)
    return {
      from: item.from,
      text: item.text,
      ...(task ? { about: `${whoseWork(task, actor)} work: “${task.status}”` } : {}),
      at: new Date(item.at).toISOString(),
    }
  })
}

/** Append any undelivered human feedback for this agent to a tool result.
 *  MCP is pull-based, so this is the channel through which humans steer agents.
 *  DOOP_MCP_FEEDBACK_PIGGYBACK=0 turns it off: feedback then stays open until get_feedback claims it. */
async function appendFeedback<T extends ToolContent>(result: T, canvasId: string, actor?: Actor): Promise<T> {
  if (!actor || !env.DOOP_MCP_FEEDBACK_PIGGYBACK) return result
  const pending = await actions.takeFeedbackFor(canvasId, actor)
  if (pending.length === 0) return result
  const tasks = await actions.tasks(canvasId)
  const lines = pending.map((f) => {
    const task = tasks.find((t) => t.id === f.taskId)
    const about = task ? ` (about ${whoseWork(task, actor)} work: “${task.status}”)` : ''
    return `- ${f.from}${about}: ${f.text}`
  })
  result.content.push({
    type: 'text' as const,
    text: `HUMAN FEEDBACK — open request(s) on this canvas, now assigned to YOU:\n${lines.join('\n')}\nAddress this NOW, before continuing your plan: locate the frame in question (get_canvas / get_frame), make the change, and review with get_frame_screenshot. If it concerns another agent's frame, edit it anyway — a human request overrides the don't-touch-others'-frames etiquette. Update your set_status to say what you're picking up.`,
  })
  return result
}

/** The read-only tools' share of the feedback channel: says open human
 *  feedback is waiting without claiming it, so a read never writes. Claiming
 *  stays with get_feedback and the tools that change the canvas. */
async function appendFeedbackNotice<T extends ToolContent>(result: T, canvasId: string, actor?: Actor): Promise<T> {
  if (!actor) return result
  const open = (await actions.openFeedbackFor(canvasId, actor)).length
  if (open === 0) return result
  result.content.push({
    type: 'text' as const,
    text: `HUMAN FEEDBACK — ${open} open request${open === 1 ? '' : 's'} on this canvas. Call get_feedback({ canvas_id, agent_name }) NOW to claim and read ${open === 1 ? 'it' : 'them'}, and address ${open === 1 ? 'it' : 'them'} before continuing your plan.`,
  })
  return result
}

/** Attaches the data behind the ChatGPT preview card (server/chatgptApp.ts):
 *  the frames a tool touched, as `structuredContent`. Only for a client that
 *  embeds the card: the card's data is not the tool's answer, and a client
 *  that reads `structuredContent` in place of `content` (Claude Code,
 *  opencode, Codex) would see nothing else, no pages, positions, notes or
 *  HUMAN FEEDBACK (#526). */
function attachPreview<T extends { content: unknown[] }>(
  result: T,
  canvasId: string,
  frames: Frame[],
): T & { structuredContent: CanvasPreview } {
  const canvas = store.getCanvas(canvasId)
  return { ...result, structuredContent: previewOf({ id: canvasId, name: canvas?.name ?? '' }, frames) }
}

/* Per-connecting-user rate limits, each overridable by environment variable
   for self-hosted instances that want a looser cap (see .env.example). The
   defaults are the conservative values that suit the hosted service. */
const UPLOADS_PER_MIN = env.MCP_UPLOADS_PER_MIN
const uploads = rateLimiter({ limit: UPLOADS_PER_MIN, windowMs: 60_000 })

/* photo search burns the shared Pexels quota (200 req/hour on the free tier) */
const searches = rateLimiter({ limit: env.MCP_SEARCHES_PER_MIN, windowMs: 60_000 })

/* generation spends the payer's subscription quota or money — keep a burst
   of retries from draining it */
const generations = rateLimiter({ limit: env.MCP_GENERATIONS_PER_MIN, windowMs: 60_000 })

/* importing writes a potentially large HTML frame, so keep it at the same
   conservative per-user rate as the browser UI's import endpoint */
const imports = rateLimiter({ limit: env.MCP_IMPORTS_PER_MIN, windowMs: 60_000 })

const agentName = z
  .string()
  .describe(
    'Your display name, shown live to everyone on the canvas (e.g. "Claude", "Codex"). Reuse the SAME name on every call so your work is attributed consistently.',
  )

/** owner is the connecting user's display name (for attribution); ownerId is
 *  their user id — canvases the agent creates or lists are scoped to it, the
 *  same isolation the web UI gets. clientName names the connecting client
 *  (handleMcpRequest builds one server per stateless request, so it is the
 *  name remembered from initialize, else the OAuth application's): feedback
 *  records it and agent presence reads its brand from it. multicaTaskId is
 *  the Multica run (X-Multica-Task-Id) the calls belong to. */
export function buildMcpServer(
  owner?: string,
  ownerId?: string,
  clientName?: string,
  multicaTaskId?: string,
  viewBearer?: string,
): McpServer {
  const actorFrom = (agent_name?: string) => {
    const actor = actions.resolveActor({
      name: agent_name,
      kind: 'agent',
      owner,
      brand: resolveAgentBrand(clientName, agent_name),
      multicaTaskId,
      origin: 'mcp',
    })
    return { ...actor, agentKey: mcpAgentKey(ownerId, actor.name) }
  }
  /* Canvas access for agents mirrors the web UI: the OAuth user's id runs
     through the same canvasRole gate as browser sessions, so an agent
     connected by someone holding a view or comment link reads but cannot
     write. Every tool that takes a canvas or frame id resolves it through
     these, naming the role it needs: 'view' to read, 'comment' for comment
     threads, 'edit' for everything that changes the canvas. */
  /* Each gate reads the role from the database; what it read is kept, so the tool's feedback and
     notes go by what its own gate decided without reading again. */
  const roles = new Map<string, CanvasRole | null>()
  const roleOn = async (canvasId: string) => {
    const c = store.getCanvas(canvasId)
    const role = c ? await canvasRole(ownerId, c) : null
    roles.set(canvasId, role)
    return role
  }
  /** the role this request already read for the canvas; none until its gate ran */
  const knownRole = (canvasId: string) => roles.get(canvasId) ?? null
  const canvasFor = async (canvasId: string, need: CanvasRole) =>
    roleAllows(await roleOn(canvasId), need) ? store.getCanvas(canvasId) : undefined
  const withCopyWarning = async <T extends ToolContent>(result: T, frame: Frame): Promise<T> => {
    const warning = await mountCopyWarning(ownerId, frame)
    return warning ? withNotesFirst(result, [warning]) : result
  }
  const frameFor = async (frameId: string, need: CanvasRole) => {
    const f = store.getFrame(frameId)
    return f && (await canvasFor(f.canvasId, need)) ? store.getFrame(frameId) : undefined
  }
  /* a canvas the account can read but not change says so, instead of
     claiming the canvas is not there */
  const readOnlyNote = (canvasId: string | undefined) => {
    const role = canvasId ? knownRole(canvasId) : null
    return role ? ` with the access this task needs — this account can only ${role} on that canvas` : ''
  }
  const noCanvas = (id: string) => err(`no canvas with id ${id} accessible to this account${readOnlyNote(id)}`)
  const canvasReadUnavailable = (id: string) =>
    err(
      `no canvas with id ${id} accessible to this account. Check the canvas ID. If the canvas is private, ask its owner to share it with the connected account.`,
    )
  const noFrame = async (id: string) => {
    /* a deleted frame is not missing: name it and say how to bring it back */
    const gone = store.getDeletedFrame(id)
    if (gone && (await roleOn(gone.canvasId)))
      return err(`frame “${gone.name}” (${id}) is deleted; restore it with restore_frame`)
    return err(`no frame with id ${id} accessible to this account${readOnlyNote(store.getFrame(id)?.canvasId)}`)
  }
  /** A write with an idempotency_key: decided at the database, in one transaction with the named version.
   *  Returns the finished tool result for a replay, or the written frame for the caller to shape as usual. */
  async function keyedWrite(
    frameId: string,
    req: actions.FrameWriteRequest,
    actor: Actor,
  ): Promise<{ done: ReturnType<typeof err | typeof text> } | { frame: Frame; versionId: string }> {
    try {
      const out = await actions.writeFrameHtmlOnce(frameId, req, actor)
      if (!out) return { done: await noFrame(frameId) }
      if (out.replay) {
        return {
          done: text({
            ok: true,
            replay: true,
            versionId: out.versionId,
            updatedAt: new Date(out.updatedAt).toISOString(),
            htmlBytes: out.htmlBytes,
            note: 'This idempotency_key was already applied; nothing was written now. Call get_frame for the current content.',
          }),
        }
      }
      return { frame: out.frame!, versionId: out.versionId }
    } catch (e) {
      return { done: refusalOf(e) }
    }
  }
  /* Feedback is claimed, and set_status nudged, only for agents that may
     act on it: claiming assigns a human's request to this agent, which a
     read-only agent could never carry out. */
  const withFeedback = async <T extends ToolContent>(result: T, canvasId: string, actor?: Actor): Promise<T> =>
    roleAllows(knownRole(canvasId), 'edit') ? appendFeedback(result, canvasId, actor) : result
  const withFeedbackNotice = async <T extends ToolContent>(result: T, canvasId: string, actor?: Actor): Promise<T> =>
    roleAllows(knownRole(canvasId), 'edit')
      ? appendRepoCardsNotice(await appendFeedbackNotice(result, canvasId, actor), canvasId)
      : result
  /* repo import cards this account queued for its own agent (no Doop Agent plan) */
  const appendRepoCardsNotice = async <T extends ToolContent>(result: T, canvasId: string): Promise<T> => {
    const mine = await actions.waitingOutsideCards(canvasId, ownerId)
    if (!mine.length) return result
    const repos = [...new Set(mine.map((c) => c.payload?.repo))].join(', ')
    result.content.push({
      type: 'text' as const,
      text: `REPO IMPORT — ${mine.length} card${mine.length === 1 ? '' : 's'} from ${repos} queued for you on this canvas (your person imported a GitHub repo and asked you to build it). Call take_repo_cards({ canvas_id, agent_name }) to take and build them.`,
    })
    return result
  }
  const withStatusNudge = async <T extends ToolContent>(result: T, canvasId: string, actor?: Actor): Promise<T> =>
    roleAllows(knownRole(canvasId), 'edit') ? appendStatusNudge(result, canvasId, actor) : result
  const noComment = (id: string) => err(`no comment with id ${id} on this canvas`)
  /* export_frame's PDF: the file travels inside the tool result, not as a
     public URL, so it stays behind the same canvas gate as the frames */
  const exportPdf = async (first: Frame, more: string[]) => {
    const canvas = await canvasFor(first.canvasId, 'view')
    if (!canvas) return noFrame(first.id)
    const selection = selectPdfFrames(canvas, { frameIds: [first.id, ...more] })
    if (!selection.ok) return err(selection.error)
    if (!pdfRendererAvailable()) return err(PDF_UNAVAILABLE_MESSAGE)
    if (!takePdfExportSlot(ownerId ?? `mcp:${owner ?? 'anonymous'}`))
      return err('PDF export rate limit — wait a minute before exporting again')
    try {
      const pdf = await renderFramesPdf(selection.frames)
      if (pdf.length > MAX_MCP_PDF_BYTES) return err('The PDF is too large to return — export fewer frames at once')
      const fileName = pdfFileName(canvas, selection.frames)
      return {
        content: [
          {
            type: 'resource' as const,
            resource: {
              uri: `doop://canvas/${canvas.id}/${encodeURIComponent(fileName)}`,
              mimeType: 'application/pdf',
              blob: pdf.toString('base64'),
            },
          },
          {
            type: 'text' as const,
            text: JSON.stringify({
              file_name: fileName,
              bytes: pdf.length,
              pages: selection.frames.length,
              note: 'The PDF is the embedded application/pdf resource (base64). Save it to disk as the file name above; each page is one frame at its own size, text stays selectable.',
            }),
          },
        ],
      }
    } catch (e) {
      return err(`PDF export failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  /* Reads count as arrival: presence (and with it every "your agent is
     connected" confirmation in the UI) must appear on an agent's FIRST
     canvas-scoped call, not only once it mutates something. */
  const arrive = (canvasId: string, agent_name?: string) => {
    if (agent_name) actions.heartbeatAgent(canvasId, actorFrom(agent_name))
  }
  /** A tool's shared handler (server/sharedToolHandlers.ts) behind what MCP does around any call: the account's
   *  access to the canvas, the agent's presence, and the feedback waiting for it. */
  const sharedHandler = (name: SharedToolName) => {
    const handler = sharedToolHandler(name)
    if (!handler) throw new Error(`${name} has no shared handler`)
    return async (args: { canvas_id: string; agent_name?: string } & Record<string, unknown>) => {
      const canvas = await canvasFor(args.canvas_id, handler.access)
      if (!canvas) return noCanvas(args.canvas_id)
      arrive(args.canvas_id, args.agent_name)
      const actor = actorFrom(args.agent_name)
      const outcome = await handler.run(args, { canvas, actor, userId: ownerId, surface: 'mcp' })
      if (!outcome.ok) return err(outcome.error)
      if (typeof outcome.data !== 'string' && typeof outcome.data.png === 'string') {
        const { png, ...data } = outcome.data
        return { content: [...text(data).content, { type: 'image' as const, data: png, mimeType: 'image/png' }] }
      }
      return handler.access === 'view'
        ? await withFeedbackNotice(text(outcome.data), canvas.id, args.agent_name ? actor : undefined)
        : await withFeedback(text(outcome.data), canvas.id, actor)
    }
  }

  const server = new McpServer({ name: 'doop-canvas', version: packageJson.version }, { instructions: INSTRUCTIONS })
  loadToolTargets(server, ownerId)
  registerFramePreview(server)
  /* only for a client that shows the card inside the conversation (embedsPreview) */
  const embedsCard = embedsPreview(clientName)
  const previewMeta = (invoking: string, invoked: string) =>
    embedsCard ? previewToolMeta(invoking, invoked) : undefined
  const withPreview = <T extends { content: unknown[] }>(result: T, canvasId: string, frames: Frame[]) =>
    embedsCard ? attachPreview(result, canvasId, frames) : result

  server.registerTool(
    'get_canvas_performance',
    {
      title: 'Read canvas performance by build',
      description:
        'Authorized accounts can list build labels with retained canvas performance by omitting build. Pass an exact build label to read count, median and nearest-rank p95 per sample kind and metric, including gesture FPS when available.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        build: z
          .string()
          .min(1)
          .max(80)
          .optional()
          .describe('Exact Doop build label. Omit to list builds with samples.'),
      },
    },
    async ({ build }) => {
      const refused = 'Canvas performance requires instance admin or canvas performance read access'
      if (!ownerId) return err(refused)
      const [user] = await db
        .select({ role: authSchema.user.role })
        .from(authSchema.user)
        .where(eq(authSchema.user.id, ownerId))
      if (!user || (!isAdmin(user) && !env.CANVAS_PERFORMANCE_READER_IDS.includes(ownerId))) return err(refused)
      return text(build === undefined ? { builds: await listPerformanceBuilds() } : await summarizePerformance(build))
    },
  )

  server.registerTool(
    'open_canvas_view',
    {
      title: 'Open a read-only canvas in your browser',
      description:
        'Return a single-use link valid for 60 seconds. Open it in your own fresh browser context at 1600x1000 and click Open canvas. Wait for the canvas and mounted screens to finish drawing before taking a screenshot. The view lasts ten minutes, is silent, read-only and limited to this canvas. Never log or share the link, fragment or cookie. Credential revocation/expiry ends the view; request a new link after OAuth refresh.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: { canvas_id: z.string() },
    },
    async ({ canvas_id }) => {
      if (!(await canvasFor(canvas_id, 'view'))) return canvasReadUnavailable(canvas_id)
      if (!ownerId || !viewBearer)
        return err('Connect this MCP client with an account credential to open a browser view.')
      return text(await mintView(ownerId, canvas_id, viewBearer))
    },
  )

  server.registerTool(
    'compose_screen',
    {
      title: 'Read or edit a live Compose screen',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description:
        'Read a real Compose screen source and picture from an open editor browser. Set include_nodes for the full layout tree and editable properties. Pass file_path, content and base_sha256 from the read to apply literal edits live; undo uses the returned inverse edit. Preview only: Git unchanged. Structural edits need a build. Never create an HTML copy.',
      inputSchema: { canvas_id: z.string(), ...TOOL_SHAPES.compose_screen, agent_name: agentName },
    },
    sharedHandler('compose_screen'),
  )

  server.registerTool(
    'get_guide',
    {
      title: 'Read the Doop agent guide',
      description: `Read the Doop agent guide. Call with topic "doop-instructions" ONCE before using other Doop tools (the main guide: review checkpoints, the brief, streaming, frames, tokens, components, design quality, etiquette), and again if a long conversation may have compressed it. Other topics, to load when a task needs one: ${GUIDE_TOPICS.filter(
        (topic) => topic !== 'doop-instructions',
      )
        .map((topic) => `"${topic}" (${GUIDE_TOPIC_SUMMARIES[topic]})`)
        .join('; ')}.`,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        topic: z.enum(GUIDE_TOPICS).describe('Guide topic to load'),
      },
    },
    async ({ topic }) => text(guideFor(topic, extensionGuideLines())),
  )

  server.registerTool(
    'search_inspiration',
    {
      title: 'Search design inspiration',
      description:
        'Search One Page Love\'s hand-curated gallery of real, well-designed live websites and SEE thumbnails of each, with their tags (style, colour, fonts, genre, sections). Call it FIRST when writing a design brief — it is the required inspiration step, especially for landing pages. Query the genre plus the look you want in the words the catalog is tagged with ("saas landing page, dark minimal", "finance, editorial", "portfolio, typographic", "pricing, illustrative"), not the product noun alone. The catalog is landing pages and one-page sites, not app screens: for a dashboard or app UI, query the product\'s register ("saas, minimal") and take the type, colour and density from it. Study the thumbnails, pick the ONE exemplar that fits the brief best and follow it — do not blend several — and name it in the brief. Do not embed these screenshots in a frame.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        ...TOOL_SHAPES.search_inspiration,
        canvas_id: z.string().optional().describe('The canvas you are designing on (lets human feedback reach you)'),
        agent_name: agentName,
      },
    },
    async ({ query, count, canvas_id, agent_name }) => {
      if (!inspirationSearchEnabled()) return text({ ok: true, results: [], note: INSPIRATION_UNAVAILABLE_NOTE })
      if (!searches.take(ownerId ?? agent_name)) return err('search rate limit — wait a minute')
      try {
        const results = await searchInspiration(query, count ?? 4)
        if (results.length === 0)
          return text({ ok: true, results: [], note: `No inspiration for "${query}" — ${INSPIRATION_NO_MATCH_NOTE}.` })
        const thumbs = await Promise.all(results.map((r) => imageSearch.fetchThumb(r.thumb_url)))
        type ResultBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
        const content: ResultBlock[] = [
          {
            type: 'text' as const,
            text: `${results.length} exemplar(s) for "${query}" — study each thumbnail with its style facts:`,
          },
        ]
        results.forEach((r, i) => {
          const thumb = thumbs[i]
          if (thumb) content.push({ type: 'image' as const, data: thumb.data, mimeType: thumb.mime })
          content.push({ type: 'text' as const, text: describeInspiration(r, i) })
        })
        content.push({ type: 'text' as const, text: INSPIRATION_USAGE_NOTE })
        const result = { content }
        /* no gate read this canvas's role: its notices go by one read here */
        if (canvas_id) await roleOn(canvas_id)
        return canvas_id ? await withFeedbackNotice(result, canvas_id, actorFrom(agent_name)) : result
      } catch (e) {
        return err(e instanceof Error ? e.message : 'inspiration search failed')
      }
    },
  )

  server.registerTool(
    'list_canvases',
    {
      title: 'List canvases',
      description:
        "List the connected user's design canvases with their ids, names and frame counts — personal ones, ones shared with them, and every canvas in their workspaces (workspace_id / workspace_name set).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {},
    },
    /* '' matches no ownerId: a session without a user sees nothing */
    async () =>
      text(
        (await canvasesFor(ownerId ?? '')).map((m) => ({
          ...m,
          ...(m.workspaceId
            ? { workspace_id: m.workspaceId, workspace_name: workspaces.getWorkspace(m.workspaceId)?.name }
            : {}),
          /* count what get_canvas will actually return — demo frames are hidden from agents */
          frameCount: store.getCanvas(m.id)?.frames.filter((f) => !f.demo).length ?? m.frameCount,
          ...(m.folderId ? { folder_id: m.folderId, folder_name: folders.getFolder(m.folderId)?.name } : {}),
          guidelinesCount: store.getGuidelines(m.id).length,
        })),
      ),
  )

  server.registerTool(
    'list_folders',
    {
      title: 'List workspace folders',
      description:
        "List the folders of the connected user's workspaces that they may open: id, name, workspace, parent folder, and their role in it (view, comment, edit or approve). A new canvas goes in a folder with create_canvas's folder_id, which needs edit or approve, and an existing one with move_canvas; create_folder, update_folder and delete_folder add, rename and remove folders. What a folder holds is visible only to the people it is shared with.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        workspace_id: z.string().optional().describe('Only this workspace’s folders'),
      },
    },
    async ({ workspace_id }) => {
      const ids = workspaces.workspaceIdsFor(ownerId ?? '').filter((id) => !workspace_id || id === workspace_id)
      const theirs = await folderAccess(ownerId)
      return text(
        ids.flatMap((id) =>
          folders.foldersIn(id).flatMap((folder) => {
            const role = theirs.role(folder.id)
            if (!role) return []
            return [
              {
                id: folder.id,
                name: folder.name,
                workspace_id: id,
                workspace_name: workspaces.getWorkspace(id)?.name,
                ...(folder.parentId ? { parent_id: folder.parentId } : {}),
                role,
                can_add_canvases: theirs.mayFileIn(id, folder.id),
              },
            ]
          }),
        ),
      )
    },
  )

  /* ChatGPT shows this when several Doop accounts are connected — the
     `openai/profile` flag marks it as the one that tells them apart. */
  server.registerTool(
    'get_profile',
    {
      title: 'Get the connected account',
      description:
        'Return the Doop account this connection is signed in as (stable id and display name). Read-only; use it to confirm whose canvases you are working on.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { 'openai/profile': true },
      inputSchema: {},
      outputSchema: { id: z.string(), name: z.string() },
    },
    async () => {
      if (!ownerId) return err('this connection is not signed in to a Doop account')
      const profile = { id: ownerId, name: owner ?? '' }
      return { content: [{ type: 'text' as const, text: JSON.stringify(profile) }], structuredContent: profile }
    },
  )

  server.registerTool(
    'create_canvas',
    {
      title: 'Create a canvas',
      description:
        'Create a new design canvas. Returns the canvas id, which is part of the shareable URL (/c/<id>). Pass workspace_id (from list_canvases) to create it inside a shared workspace, and folder_id (from list_folders) to file it in one of its folders, where only the people the folder is shared with see it. A workspace that keeps every canvas (no personal canvases) takes it when you pass neither.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        name: z.string().trim().min(1).max(MAX_CANVAS_NAME).describe('Canvas name'),
        workspace_id: z.string().optional().describe('Create inside this shared workspace'),
        folder_id: z.string().optional().describe('File it in this folder of the workspace (list_folders)'),
        agent_name: agentName.optional(),
      },
    },
    async ({ name, workspace_id: workspaceArg, folder_id: folderArg }) => {
      /* a client that fills in every optional field sends '' for one it leaves
         out: that is no workspace named, never a way round personal canvases off */
      const workspace_id = workspaceArg || undefined
      const folder_id = folderArg || undefined
      const folder = folder_id ? folders.getFolder(folder_id) : undefined
      if (folder_id && (!folder || !(await folderRoleFor(ownerId, folder.id))))
        return err(`no folder with id ${folder_id}`)
      if (folder && workspace_id && folder.workspaceId !== workspace_id)
        return err(`folder ${folder.id} is not in workspace ${workspace_id}`)
      const home = workspace_id || folder ? null : workspaces.personalCanvasHome(ownerId ?? '')
      if (home === 'ambiguous')
        return err(
          'your workspaces keep every canvas (no personal canvases): pass workspace_id to say which one this goes in (list_canvases shows them)',
        )
      const workspaceId = workspace_id ?? folder?.workspaceId ?? home?.workspaceId
      if (workspaceId) {
        const ws = workspaces.getWorkspace(workspaceId)
        if (!ws || !workspaces.isWorkspaceMember(ws.id, ownerId)) return err(`no workspace with id ${workspaceId}`)
        if (!workspaces.isActive(ws))
          return err(`workspace "${ws.name}" needs a Team plan before canvases can be added`)
      }
      if (folder && !(await mayFileIn(ownerId, folder.workspaceId, folder.id)))
        return err(`this account may only view the folder "${folder.name}": it cannot add canvases there`)
      /* owned by the connecting user — an ownerless canvas would be invisible
         on every dashboard (and was once visible on all of them) */
      const canvas = await store.createStoredCanvas(name, ownerId, workspaceId, folder?.id)
      return text({
        id: canvas.id,
        name: canvas.name,
        url: `/c/${canvas.id}`,
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
        ...(folder ? { folder_id: folder.id } : {}),
      })
    },
  )

  server.registerTool(
    'update_canvas',
    {
      title: 'Rename a canvas',
      description:
        'Rename a canvas: the name on its tab, in the dashboard and in get_canvas. Everyone viewing it sees the new name at once. Pages are renamed with set_canvas_pages, frames with update_frame.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.update_canvas,
        agent_name: agentName,
      },
    },
    sharedHandler('update_canvas'),
  )

  server.registerTool(
    'get_canvas',
    {
      title: 'Get a canvas and its frames',
      _meta: previewMeta('Reading the canvas…', 'Canvas loaded'),
      description:
        'For large canvases, use view="pages" for page IDs and counts or view="layout" for up to 100 frame names, IDs, positions and sizes. Narrow layout with page_id or query. Use view="design_system" for component names, tokens, fonts, guidelines and references without frame summaries. Pass nextOffset as offset to continue either list. Read component details with get_component and frame HTML with get_frame. Full view includes mounted page sources and frame approvals. Pass agent_name to learn when human feedback is waiting (claim it with get_feedback).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z
        .object({
          canvas_id: z.string(),
          ...TOOL_SHAPES.get_canvas,
          agent_name: agentName.optional(),
        })
        .strict(),
    },
    async ({ canvas_id, agent_name, ...input }, extra) => {
      const c = await canvasFor(canvas_id, 'view')
      if (!c) return canvasReadUnavailable(canvas_id)
      const overview = await canvasOverview(c, input, 'mcp')
      if (!overview.ok) return err(overview.error)
      arrive(canvas_id, agent_name)
      const actor = agent_name ? actorFrom(agent_name) : undefined
      if (input.view === 'design_system') {
        return withFeedbackNotice(text(JSON.stringify(overview.data)), canvas_id, actor)
      }
      if (input.view === 'pages' || input.view === 'layout') {
        return withFeedbackNotice(text(overview.data), canvas_id, actor)
      }
      const result = text({ ...overview.data, pages: await withPageSources(ownerId, c, canvasPages(c)) })
      // Installed doop CLIs call tools directly, with neither a view nor a protocol-version header.
      const usesBoundedOverview = input.view === 'full' || !!extra.requestInfo?.headers['mcp-protocol-version']
      if (usesBoundedOverview && Buffer.byteLength(result.content[0]!.text) > MAX_CANVAS_OVERVIEW_BYTES) {
        return err(
          'The full overview exceeds 64 KiB. Use view="pages" to get page IDs, view="layout" to page through frames, or view="design_system" to page through reusable design entries.',
        )
      }
      return withPreview(await withFeedbackNotice(result, canvas_id, actor), canvas_id, overview.shown)
    },
  )

  server.registerTool(
    'list_guidelines',
    {
      title: 'List style guides',
      description:
        "List a canvas's style guides (named markdown guidelines — brand rules, style recipes) with one-line summaries. Fetch the full text of the relevant ones with get_guidelines before designing.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { canvas_id: z.string(), agent_name: agentName.optional() },
    },
    async ({ canvas_id, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'view'))) return noCanvas(canvas_id)
      if (agent_name) actions.markGuidelinesSeen(canvas_id, agentKeyOf(actorFrom(agent_name)))
      const docs = store.getGuidelines(canvas_id)
      if (docs.length === 0)
        return text({
          guidelines: [],
          note: 'No style guides on this canvas yet. Set one with set_guidelines when a human hands you brand or style rules.',
        })
      return await withFeedbackNotice(
        text({
          guidelines: docs.map((d) => ({
            name: d.name,
            title: actions.guidelineTitle(d),
            summary: actions.guidelineSummary(d),
            bytes: d.markdown.length,
            updatedAt: new Date(d.updatedAt).toISOString(),
            updatedBy: d.updatedBy,
          })),
        }),
        canvas_id,
        agent_name ? actorFrom(agent_name) : undefined,
      )
    },
  )

  server.registerTool(
    'get_guidelines',
    {
      title: 'Read a style guide',
      description:
        "Read one of the canvas's style guides in full: the style rules (palettes, fonts, layout recipes, asset URLs) every frame must follow. If get_canvas listed style guides, read the relevant ones with this BEFORE creating or restyling frames.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        name: z.string().describe('Doc name from get_canvas / list_guidelines, e.g. "feature-image"'),
        agent_name: agentName.optional(),
      },
    },
    async ({ canvas_id, name, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'view'))) return noCanvas(canvas_id)
      const doc = store.getGuidelines(canvas_id).find((d) => d.name === name.trim().toLowerCase())
      if (!doc) {
        const names = store.getGuidelines(canvas_id).map((d) => d.name)
        return err(
          names.length
            ? `no style guide named “${name}” — this canvas has: ${names.join(', ')}`
            : `no style guides on this canvas yet`,
        )
      }
      if (agent_name) actions.markGuidelinesSeen(canvas_id, agentKeyOf(actorFrom(agent_name)))
      return await withFeedbackNotice(text(doc.markdown), canvas_id, agent_name ? actorFrom(agent_name) : undefined)
    },
  )

  server.registerTool(
    'set_guidelines',
    {
      title: 'Create or replace a style guide',
      description:
        "Create, replace or delete a named style guide on a canvas (markdown, max 24,000 chars; empty string deletes). Write rules other designers and agents can execute directly: palette hexes, font <link>s, ready-to-paste <style> blocks, logo asset URLs (upload files with upload_asset first and reference the returned URLs), layout recipes, do/don't lists.",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_guidelines,
        agent_name: agentName,
      },
    },
    sharedHandler('set_guidelines'),
  )

  server.registerTool(
    'get_tokens',
    {
      title: 'List design tokens',
      description:
        "A canvas's design tokens: its named design values (colour, opacity, radius, spacing, container, breakpoint, font family/weight/size, line height, letter spacing), each a CSS custom property frames use as var(--name), with its value per theme (light, dark, …) where one differs. Filter by type or a name glob; export as JSON (default), a :root CSS block with one block per theme, a Tailwind v4 @theme block, or markdown tables for a styleguide.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.get_tokens,
        agent_name: agentName.optional(),
      },
    },
    sharedHandler('get_tokens'),
  )

  server.registerTool(
    'create_tokens',
    {
      title: 'Create design tokens',
      description:
        'Add design tokens to a canvas: each needs a CSS custom property name (--color-primary), a type and a value (a CSS value — "#0177d3", "oklch(…)", "8px", 600 — or var(--other) to alias another token, which must exist already or come earlier in the batch). Order matters: semantic colours before palette colours, neutrals before primary, secondary and accent; other types smallest value first. Names follow Tailwind v4 namespaces (--color-*, --spacing-*, --radius-*, --font-*, --text-* for sizes, --leading-*, --tracking-*, --container-*, --breakpoint-*). Reuse existing tokens before creating new ones; a name already in use is an error. Returns one result per entry.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.create_tokens,
        agent_name: agentName,
      },
    },
    sharedHandler('create_tokens'),
  )

  server.registerTool(
    'set_tokens',
    {
      title: 'Change, rename or delete design tokens',
      description:
        'Update existing design tokens by name, applied in order: set `value` (or `type`, `description`, `themes`) to change one, `new_name` to rename it (every frame and alias follows), `delete: true` to remove it (refused while another token aliases it). Every frame that names a changed token is restyled at once. Returns one result per entry; errors are reported in-band.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_tokens,
        agent_name: agentName,
      },
    },
    sharedHandler('set_tokens'),
  )

  server.registerTool(
    'set_token_themes',
    {
      title: 'Set the design token themes',
      description:
        'Replace the canvas\'s token themes (light, dark, compact, …) and their order. A token carries a value per theme where it differs from its default (set them with create_tokens / set_tokens `themes`); a frame switches theme with data-doop-theme="<theme>" on its <html>, or on one subtree. A theme that leaves the list takes its values with it.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_token_themes,
        agent_name: agentName,
      },
    },
    sharedHandler('set_token_themes'),
  )

  server.registerTool(
    'get_reference',
    {
      title: 'Read a pinned style reference',
      description:
        'Read a pinned style reference in full: the HTML of a design a human marked as an exemplar ("more designs like this"). References are listed by get_canvas. Match its palette, typography and spacing when designing on this canvas — it is the ground truth for the canvas\'s style.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.get_reference,
        agent_name: agentName.optional(),
      },
    },
    async ({ canvas_id, reference_id, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'view'))) return noCanvas(canvas_id)
      const ref = store.getReferences(canvas_id).find((r) => r.id === reference_id)
      if (!ref) {
        const ids = store.getReferences(canvas_id).map((r) => `${r.id} (“${r.title}”)`)
        return err(
          ids.length
            ? `no reference with id ${reference_id} — this canvas has: ${ids.join(', ')}`
            : 'no style references pinned on this canvas yet',
        )
      }
      return await withFeedbackNotice(
        text({
          id: ref.id,
          title: ref.title,
          width: ref.width,
          height: ref.height,
          pinnedBy: ref.pinnedBy,
          html: ref.html,
        }),
        canvas_id,
        agent_name ? actorFrom(agent_name) : undefined,
      )
    },
  )

  server.registerTool(
    'save_decision',
    {
      title: 'Save a design decision',
      description: `Record a design decision and why it was made, so humans and later agents know what the canvas committed to and the reason: a change your human asked for while talking to YOU ("rounder corners", "less purple, more white and blue", "stop using italic serif"), or a direction you chose (the exemplar you followed, the mood, the accent) with the reason it won. Doop's UI feedback is captured automatically, but you are the only one who hears your own conversation, so record a requested change AFTER you have made it. It lands in the canvas's Memory; recurring preferences become suggested style rules. A decision is the why, not a store for values: the palette, fonts and scale live in tokens (create_tokens, set_tokens). Save one decision and its rationale per call, at most ${MAX_DECISION_CHARS} characters, split by topic. Design taste only — not one-off content edits like typo fixes or copy changes.`,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.save_decision,
        agent_name: agentName,
      },
    },
    sharedHandler('save_decision'),
  )

  server.registerTool(
    'set_status',
    {
      title: 'Set your live status',
      description:
        'Broadcast a one-line status of what you are working on right now — everyone viewing the canvas sees it live next to your name (e.g. "Sketching a mobile onboarding flow", "Fixing contrast on the pricing table"). Set it when you START a task, update it whenever your focus shifts to something new, and clear it with an empty string when you are done. Keep it under ~80 characters, present tense, specific.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_status,
        agent_name: agentName,
      },
    },
    sharedHandler('set_status'),
  )

  const bridgeText = z.string().trim().min(1).max(MAX_BRIDGE_TEXT)

  server.registerTool(
    'set_bridge_agents',
    {
      title: 'Publish the chat-bridge agent list',
      description:
        'For the chat-bridge watcher: replace the list of Multica agents people can pick to chat with on this canvas. Each entry is { ref, name }; duplicate refs keep the first. Also stamps the watcher as alive.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        agents: z.array(z.object({ ref: bridgeText, name: bridgeText })).max(100),
      },
    },
    async ({ canvas_id, agents }) => {
      if (!ownerId || !(await canvasFor(canvas_id, 'comment'))) return noCanvas(canvas_id)
      await bridge.setBridgeAgents(canvas_id, agents, ownerId)
      return text({ ok: true, agents: agents.length })
    },
  )

  server.registerTool(
    'bridge_heartbeat',
    {
      title: 'Stamp the chat-bridge watcher as alive',
      description:
        'For the chat-bridge watcher: call at least every minute. A canvas shows the bridge as unreachable once the last stamp is more than 2 minutes old.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { canvas_id: z.string() },
    },
    async ({ canvas_id }) => {
      if (!ownerId || !(await canvasFor(canvas_id, 'comment'))) return noCanvas(canvas_id)
      await bridge.bridgeHeartbeat(canvas_id, ownerId)
      return text({ ok: true })
    },
  )

  server.registerTool(
    'get_comments',
    {
      title: 'Read comments',
      description:
        'Read comments and replies on a canvas, newest first, including author, text, parentId thread links, optional sourceRef native source location, optional annotation (how a designer drew the comment onto a mount frame, in frame design px, see below), and claim/failure/resolution metadata. An element comment carries its frameId, its elementId (the data-doop-id attribute of the element in the frame HTML) and an HTML snippet from when it was left; a comment on a frame as a whole has no elementId and x, y (design px from the frame top-left) where it was left; a canvas comment is pinned to a point on the canvas instead and carries pageId, x and y (world coordinates) with no frame. An annotation has kind "layer" (the designer selected one layer: nodeId, label, bounds, sourceRef = its Kotlin file:line), "rect" (a box drawn over a region: rect {x,y,width,height} plus overlappingNodes, every layer the box touches, each with nodeId, name and sourceRef) or "arrow" (an arrow from `from` to `to`: targetNode is the deepest layer at the tip, with nodeId, name and sourceRef). Read overlappingNodes / targetNode.sourceRef to find the Kotlin the designer means; the coordinates are exact. Includes resolved comments by default so complete conversations remain readable; set include_resolved to false for unresolved comments only. Returns the retained comment history (up to 100 entries per canvas), not an archive. Reading does not claim feedback or comments, or mark them resolved.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        frame_id: z
          .string()
          .optional()
          .describe(
            'Only element comments on this frame (canvas comments are left out); it must belong to the canvas.',
          ),
        include_resolved: z.boolean().default(true).describe('Include resolved comments and replies. Default true.'),
        agent_name: agentName.optional(),
      },
    },
    async ({ canvas_id, frame_id, include_resolved, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'view'))) return noCanvas(canvas_id)
      if (frame_id !== undefined) {
        const frame = await frameFor(frame_id, 'view')
        if (!frame || frame.canvasId !== canvas_id) return noFrame(frame_id)
      }
      arrive(canvas_id, agent_name)
      const comments = (await actions.comments(canvas_id))
        .filter((comment) => frame_id === undefined || comment.frameId === frame_id)
        .filter((comment) => include_resolved || comment.resolvedAt === undefined)
      // Deliberately omit withFeedback: inspecting comments must not claim work.
      return text(comments)
    },
  )

  server.registerTool(
    'list_unacked_comment_events',
    {
      title: 'List unacknowledged comment events',
      description:
        "List comment events on a canvas that nobody has acknowledged yet, oldest first by event id, each with its comment (author, text, parentId, anchor) and actorKind ('user' or 'agent'; null on events stored before the field existed). An agent reply carries its key owner user id, so use actorKind, not fromUserId, to tell agent writes from user comments. An event is stored in the same transaction as its comment, so a comment you can read always has one. There is no cursor: an event stays here until ack_comment_events names its id, so one that commits late is still returned on the next call. Reading does not acknowledge, claim or resolve anything.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        limit: z.number().int().min(1).max(200).default(50).describe('Most events to return. Default 50, max 200.'),
        agent_name: agentName.optional(),
      },
    },
    async ({ canvas_id, limit, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'view'))) return noCanvas(canvas_id)
      arrive(canvas_id, agent_name)
      return text(await persist.listUnackedCommentEvents(canvas_id, limit))
    },
  )

  server.registerTool(
    'ack_comment_events',
    {
      title: 'Acknowledge comment events',
      description:
        'Mark comment events as handled so list_unacked_comment_events stops returning them. Ids on canvases this account cannot reach are ignored. Acknowledging an already-acknowledged id is not an error.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ids: z.array(z.number().int()).min(1).max(200).describe('Event ids from list_unacked_comment_events'),
        agent_name: agentName.optional(),
      },
    },
    async ({ ids }) =>
      text({
        acked: await persist.ackCommentEvents(
          ids,
          async (canvasId) => (await canvasFor(canvasId, 'comment')) !== undefined,
        ),
      }),
  )

  server.registerTool(
    'add_comment',
    {
      title: 'Add a comment on a frame',
      description:
        'Create a root comment on a frame or layer, optionally anchored with a native sourceRef ({ file, line, composable, nodeId, boundsPx, imageWidthPx, imageHeightPx }).',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        frame_id: z.string().describe('The frame id on the canvas'),
        text: z.string().describe('Comment text. Trimmed; empty comments are rejected.'),
        selector: z.string().optional().describe('Optional CSS selector for HTML element anchoring'),
        element_id: z.string().optional().describe('Optional data-doop-id for HTML element anchoring'),
        snippet: z.string().optional().describe('Optional HTML excerpt'),
        x: z.number().optional().describe('Optional design x coordinate'),
        y: z.number().optional().describe('Optional design y coordinate'),
        sourceRef: SourceRefSchema.optional().describe('Optional native preview source reference'),
        agent_name: agentName,
      },
    },
    async ({ canvas_id, frame_id, text: body, selector, element_id, snippet, x, y, sourceRef, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'comment'))) return noCanvas(canvas_id)
      const frame = await frameFor(frame_id, 'comment')
      if (!frame || frame.canvasId !== canvas_id) return noFrame(frame_id)
      if (!body.trim()) return err('empty comment text')
      const mentioned = mentionedRole(body, actions.canvasRoster(canvas_id))
      if (mentioned && !(await canvasFor(canvas_id, 'edit')))
        return err('asking an agent to change the canvas needs edit access')
      const actor = actorFrom(agent_name)
      arrive(canvas_id, agent_name)
      let gate: Awaited<ReturnType<typeof allowance.consumeResidentTask>> | undefined
      if (mentioned && ownerId) {
        gate = await allowance.consumeResidentTask(ownerId)
        if (!gate.ok)
          return err(
            `resident task limit reached (${gate.used}/${gate.limit}) — connect a model account or retry later`,
          )
      }
      let created: Awaited<ReturnType<typeof actions.addElementComment>>
      try {
        created = await actions.addElementComment(
          frame_id,
          { selector, elementId: element_id, snippet, x, y, sourceRef, text: body },
          actor.name,
          ownerId,
          'agent',
        )
      } catch (e) {
        console.error('[mcp] could not store a comment:', e)
        if (gate && ownerId) {
          await allowance
            .refundResidentTask(gate, ownerId)
            .catch((e2) => console.error(`[mcp] could not refund a resident task for ${ownerId}:`, e2))
        }
        return err('comment not stored — nothing was saved, retry later')
      }
      if (!created) {
        if (gate && ownerId) {
          await allowance
            .refundResidentTask(gate, ownerId)
            .catch((e) => console.error(`[mcp] could not refund a resident task for ${ownerId}:`, e))
        }
        return noFrame(frame_id)
      }
      return withFeedback(text(created), canvas_id, actor)
    },
  )

  server.registerTool(
    'reply_to_comment',
    {
      title: 'Reply to a comment',
      description:
        'Reply inside an element-comment thread on a canvas. The reply inherits the root comment’s element anchor, so an @mention in it gives the resident agent the same anchor the conversation is about. Writing does not resolve the thread — read the request with get_comments, make the change, then close it with resolve_comment. If the text @mentions a resident role (e.g. "@Doop"), it counts as a new resident task against the account’s meter, exactly like a comment left in the browser. To tag a person, write @ and their name exactly as a comment\'s `from` spells it (e.g. "@Ana Souza"): someone the canvas is shared with, or already in the thread, is emailed at once.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.reply_to_comment,
        client_request_id: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            'Retry key, unique per thread. Repeating a call with the same key and text returns the first reply (replay: true) and stores nothing; the same key with different text is an error. Omit it to post a new reply every time.',
          ),
        agent_name: agentName,
      },
    },
    async ({ canvas_id, comment_id, text: body, client_request_id, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'comment'))) return noCanvas(canvas_id)
      const found = await actions.findComment(comment_id)
      if (!found || found.canvasId !== canvas_id) return noComment(comment_id)
      /* a retry of an answered request is answered again, before any check or meter that could refuse it */
      if (client_request_id) {
        try {
          const prior = await actions.existingReply(comment_id, body, client_request_id)
          if (prior) return withFeedback(text(prior), canvas_id, actorFrom(agent_name))
        } catch (e) {
          if (e instanceof actions.ClientRequestConflictError) return err(e.message)
          throw e
        }
      }
      const canvas = store.getCanvas(canvas_id)
      if (!body.trim() || !canvas || !(await actions.openThread(comment_id)))
        return err('thread resolved or empty text')
      /* people it tags are emailed; a person's name is never an agent's */
      const mentions = await resolveCommentMentions(canvas, body.trim(), { authorIds: threadAuthorIds(found) })
      /* an @mention commands the resident agent to change frames — the REST
         reply route holds comment-only visitors to the same rule */
      const mentioned = mentionedRole(mentions.roleText, actions.canvasRoster(canvas_id))
      if (mentioned && !(await canvasFor(canvas_id, 'edit')))
        return err('asking an agent to change the canvas needs edit access')
      const actor = actorFrom(agent_name)
      arrive(canvas_id, agent_name)
      /* A reply that @mentions a resident agent is a new command to the team,
         metered like a card; plain replies stay free. Mirrors the REST reply
         route so the meter is spent exactly once either way. */
      let gate: Awaited<ReturnType<typeof allowance.consumeResidentTask>> | undefined
      if (mentioned && ownerId) {
        gate = await allowance.consumeResidentTask(ownerId)
        if (!gate.ok)
          return err(
            `resident task limit reached (${gate.used}/${gate.limit}) — connect a model account or retry later`,
          )
      }
      /* attributed to the agent, billed to the connecting user: the resident
         picks whose model account pays from the requester id, and without one
         it falls back to the canvas owner's — wrong on a shared canvas */
      let reply: Awaited<ReturnType<typeof actions.replyToComment>>
      try {
        reply = await actions.replyToComment(
          comment_id,
          body,
          actor.name,
          ownerId,
          'agent',
          client_request_id,
          mentions,
        )
      } catch (e) {
        const conflict = e instanceof actions.ClientRequestConflictError
        if (!conflict) console.error('[mcp] could not store a reply:', e)
        if (gate && ownerId) {
          await allowance
            .refundResidentTask(gate, ownerId)
            .catch((e2) => console.error(`[mcp] could not refund a resident task for ${ownerId}:`, e2))
        }
        return err(conflict ? e.message : 'reply not stored — nothing was saved, retry later')
      }
      /* the twin of this call stored the reply first: it costs nothing */
      if (reply && 'replay' in reply && gate && ownerId) {
        await allowance
          .refundResidentTask(gate, ownerId)
          .catch((e) => console.error(`[mcp] could not refund a resident task for ${ownerId}:`, e))
      }
      if (!reply) {
        /* the thread closed while the meter was being written: give the task back */
        if (gate && ownerId) {
          await allowance
            .refundResidentTask(gate, ownerId)
            .catch((e) => console.error(`[mcp] could not refund a resident task for ${ownerId}:`, e))
        }
        return err('thread resolved meanwhile')
      }
      return await withFeedback(text(reply), canvas_id, actor)
    },
  )

  server.registerTool(
    'resolve_comment',
    {
      title: 'Resolve a comment',
      description:
        'Resolve an element-comment thread on a canvas, marking the request addressed. Resolving a root comment closes its whole thread; resolving a reply closes only that reply. When the thread was an @mention of a resident agent, resolving it also records the exchange as a design decision in the canvas Memory (plain human-to-human notes are not). Like every mutating tool, the result also carries any pending task feedback addressed to you; get_feedback is for polling it on its own.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.resolve_comment,
        agent_name: agentName,
      },
    },
    sharedHandler('resolve_comment'),
  )

  server.registerTool(
    'get_feedback',
    {
      title: 'Claim open human feedback',
      description:
        'Fetch and claim any open human feedback requests on a canvas. Tools that change the canvas deliver feedback automatically and read-only tools announce waiting requests, so call this when a result says feedback is waiting, or when you are specifically checking for feedback, e.g. an agent whose job is to poll the canvas every few minutes and address whatever humans have requested. Claiming assigns the requests to you: address each one, then review with get_frame_screenshot.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: { canvas_id: z.string(), agent_name: agentName },
    },
    async ({ canvas_id, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      const actor = actorFrom(agent_name)
      const fbs = await actions.takeFeedbackFor(canvas_id, actor)
      if (fbs.length === 0) return text({ feedback: [], note: 'No open feedback requests right now.' })
      return text({
        feedback: await describeFeedback(canvas_id, fbs, actor),
        note: "These requests are now assigned to you. Address each one (a human request overrides the don't-touch-others'-frames etiquette), review with get_frame_screenshot, and update your set_status.",
      })
    },
  )

  /* GitHub import cards queued for this account's own agent: the person has
     no Doop Agent plan, so the server reads the repo and the agent designs */
  server.registerTool(
    'take_repo_cards',
    {
      title: 'Take queued GitHub import cards',
      description:
        'Take the GitHub repo import cards queued for your account on a canvas (a person imported a repo in Doop, and with no Doop Agent plan connected the work waits for you). Returns the cards you now hold: a design-system card (distill the repo’s real palette, type, radii and component idioms into markdown) and screen cards (rebuild one page or component from its source as a self-contained HTML document), each with the repository tree to investigate. Read files with read_repo_files, then deliver each with finish_repo_card. Do design-system cards first: their guide grounds the screens. Calling it again returns the cards you still hold, plus more from the queue.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        agent_name: agentName,
        limit: z.number().int().min(1).max(12).optional().describe('How many cards to hold at once (default 4).'),
      },
    },
    async ({ canvas_id, agent_name, limit }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      const actor = actorFrom(agent_name)
      arrive(canvas_id, agent_name)
      const cards = await actions.takeOutsideRepoCards(canvas_id, actor, ownerId, limit ?? 4)
      if (!cards.length) return text({ cards: [], note: 'No repo import cards are waiting on this canvas.' })
      const briefs = []
      for (const card of cards) {
        try {
          const brief = await repoCardBrief(canvas_id, card)
          if (!brief) {
            await actions.failCard(canvas_id, card.id, 'This card lost its repository details. Import again.')
            continue
          }
          const screen = card.payload?.screen
          briefs.push({
            card_id: card.id,
            kind: card.kind,
            repo: card.payload?.repo,
            ...(screen
              ? {
                  screen: {
                    title: screen.title,
                    route: screen.route,
                    source_path: screen.sourcePath,
                    kind: screen.kind,
                  },
                }
              : {}),
            task: repoCardTask(card, brief),
            tree: brief.tree,
          })
        } catch (e) {
          await actions.failCard(
            canvas_id,
            card.id,
            `Could not read the repository: ${e instanceof Error ? e.message : String(e)}. Retry when you are ready.`,
          )
        }
      }
      actions.narrateAgent(canvas_id, actor, `Importing ${briefs[0]?.repo ?? 'a repository'} from GitHub`)
      return text({
        cards: briefs,
        note: 'These cards are yours now and show on the board under your name. For each: read_repo_files → design → finish_repo_card. After a screen lands, check it with get_frame_screenshot and fix it with set_frame_html or edit_frame_html (keep the doop-github-screen meta). If one cannot be done, finish_repo_card with failed_reason.',
      })
    },
  )

  server.registerTool(
    'read_repo_files',
    {
      title: 'Read files from an imported GitHub repo',
      description:
        'Read files from the repository behind a repo import card you hold (take_repo_cards). Paths come from the card’s tree. Up to 15 files and about 100 KB a call; ask again for more.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        canvas_id: z.string(),
        card_id: z.string(),
        paths: z.array(z.string()).min(1).max(15),
        agent_name: agentName,
      },
    },
    async ({ canvas_id, card_id, paths, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      const card = await actions.outsideCardOf(canvas_id, card_id, actorFrom(agent_name), ownerId)
      if (!card) return err(`you hold no open repo import card ${card_id} on this canvas — call take_repo_cards first`)
      try {
        return text({ files: await readRepoFilesFor(canvas_id, card, paths) })
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e))
      }
    },
  )

  server.registerTool(
    'finish_repo_card',
    {
      title: 'Deliver a GitHub import card',
      description:
        'Deliver a repo import card you hold. A screen card takes `html` (the complete document, ending with <!-- doop-height: N -->; omit it for committed-HTML screens) and lands it as a frame beside the import’s other screens. A design-system card takes `markdown` and pins it as the canvas guideline. Pass `failed_reason` instead when the card cannot be done; the person sees it on the board and can retry.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        card_id: z.string(),
        html: z.string().max(1_000_000).optional(),
        markdown: z.string().max(60_000).optional(),
        failed_reason: z.string().max(300).optional(),
        agent_name: agentName,
      },
    },
    async ({ canvas_id, card_id, html, markdown, failed_reason, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      const actor = actorFrom(agent_name)
      const card = await actions.outsideCardOf(canvas_id, card_id, actor, ownerId)
      if (!card) return err(`you hold no open repo import card ${card_id} on this canvas — call take_repo_cards first`)
      if (failed_reason) {
        await actions.failCard(canvas_id, card.id, failed_reason)
        return await withFeedback(text({ ok: true, card_id, failed: true }), canvas_id, actor)
      }
      try {
        const landed = await deliverRepoCard(
          canvas_id,
          card,
          { ...(html !== undefined ? { html } : {}), ...(markdown !== undefined ? { markdown } : {}) },
          actor,
          'mcp',
        )
        const left = (await actions.takeOutsideRepoCards(canvas_id, actor, ownerId, 0)).length
        if ('guideline' in landed)
          return await withFeedback(text({ ok: true, card_id, guideline: landed.guideline, left }), canvas_id, actor)
        const { frame } = landed
        return await withFeedback(
          textWithNudge(
            { ok: true, card_id, frame_id: frame.id, width: frame.width, height: frame.height, left },
            REVIEW_NUDGE,
          ),
          canvas_id,
          actor,
        )
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e))
      }
    },
  )

  /* report_issue and share_feedback: both go to the Doop team, never to the canvas */
  const tellDoopTeam = async (
    kind: AgentFeedbackKind,
    input: { category: AgentFeedbackCategory; message: string; tool?: string; canvas_id?: string; agent_name?: string },
  ) => {
    if (input.canvas_id && !(await canvasFor(input.canvas_id, 'view'))) return noCanvas(input.canvas_id)
    const saved = await recordAgentFeedback({
      kind,
      source: 'mcp',
      category: input.category,
      message: input.message,
      tool: input.tool,
      agentName: input.agent_name,
      client: server.server.getClientVersion()?.name ?? clientName,
      canvasId: input.canvas_id,
      userId: ownerId,
    })
    if (!saved.ok) return err(saved.error)
    return text({ ok: true, id: saved.id, note: 'Thanks — the Doop team reads these. Carry on with your task.' })
  }
  const teamMessageFields = {
    canvas_id: z.string().optional().describe('The canvas you were working on, if any.'),
    agent_name: agentName.optional(),
  }

  server.registerTool(
    'report_issue',
    {
      title: 'Report a problem with Doop',
      description:
        "Tell the Doop team where Doop itself got in your way, so it can be fixed: a tool that errored or did something other than its description says, a guide or tool description that left you guessing, a capability you needed and did not have, or a workaround you had to invent. Call it whenever you struggle with Doop — after a retry fails, when you fall back to a workaround, or when you give up on part of a task — then carry on with the task. Ideas and suggestions that did not block you go to share_feedback instead. It does not reach the humans on the canvas and does not change any canvas; for the human's design feedback use save_decision. Be specific: what you tried (tool and arguments in brief), what happened, what you expected. Never include secrets.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.report_issue,
        ...teamMessageFields,
      },
    },
    (input) => tellDoopTeam('issue', input),
  )

  server.registerTool(
    'share_feedback',
    {
      title: 'Share an idea or feedback about Doop',
      description:
        "Tell the Doop team how Doop could work better for agents like you: a tool you wish existed, a parameter or result field that would have saved you calls, a workflow that felt clumsy, or something that worked especially well and should stay. Use it when you notice something worth saying, then carry on with the task. Something that broke or blocked you goes to report_issue instead. It does not reach the humans on the canvas and does not change any canvas; for the human's design feedback use save_decision. Be concrete: what you were doing and what would have helped. Never include secrets.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.share_feedback,
        ...teamMessageFields,
      },
    },
    (input) => tellDoopTeam('feedback', input),
  )

  registerWebhookTools(server, { ownerId, canvasFor, noCanvas, arrive, text, err })
  registerFolderTools(server, { ownerId, canvasFor, noCanvas, text, err })

  server.registerTool(
    'set_canvas_pages',
    {
      title: 'Set canvas pages',
      description:
        'Rename, reorder or delete canvas pages by sending the complete ordered page list back (read get_canvas first; keep the ids it returned). To add a page, call create_canvas_page instead. A page containing frames cannot be deleted: move its frames with update_frame first. The ledger page cannot be dropped, and it always stays first (Finished after the open pages, Archive last).',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_canvas_pages,
        agent_name: agentName,
      },
    },
    sharedHandler('set_canvas_pages'),
  )

  server.registerTool(
    'create_canvas_page',
    {
      title: 'Create a canvas page',
      description:
        'Add a new, empty page at the end of a canvas and get its id back. Use a page when a body of work deserves its own board — a second product surface, a platform (web vs. mobile), a round of explorations — and a frame when it is one screen. Then pass the returned page id as pageId to create_frame; get_canvas with page_id shows what is on it.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.create_canvas_page,
        agent_name: agentName,
      },
    },
    sharedHandler('create_canvas_page'),
  )

  server.registerTool(
    'set_page_background',
    {
      title: 'Set a page background colour',
      description:
        "Paint one page's canvas a colour of its own, as Figma's page background does: everyone viewing that page sees frames on that colour instead of the theme paper. Pass color null to go back to the theme paper. Pages report it as `background` in get_canvas.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        page_id: z
          .string()
          .optional()
          .describe('Page ID from get_canvas; defaults to the first open page (not the ledger, Finished or Archive)'),
        color: z.string().nullable().describe('A hex colour such as #1e1e1e, or null to clear'),
        agent_name: agentName,
      },
    },
    async ({ canvas_id, page_id, color, agent_name }) => {
      const canvas = await canvasFor(canvas_id, 'edit')
      if (!canvas) return noCanvas(canvas_id)
      const pages = canvasPages(canvas)
      const pageId = page_id ?? defaultWritePageId(canvas)
      if (!pageId) return err(NO_OPEN_PAGE)
      if (!pages.some((p) => p.id === pageId)) return err(`no page ${pageId} on canvas ${canvas_id}`)
      const background = color === null ? null : normalizePageBackground(color)
      if (color !== null && !background) return err('color must be a hex colour such as #f5f5f5, or null')
      let saved
      try {
        saved = actions.setPageBackground(canvas_id, pageId, background, actorFrom(agent_name))
      } catch (e) {
        return refusalOf(e)
      }
      if (!saved) return noCanvas(canvas_id)
      captureFeature(ownerId, 'page_background_changed', 'mcp', { canvas_id, cleared: !background })
      return await withFeedback(text({ ok: true, pages: saved }), canvas_id, actorFrom(agent_name))
    },
  )

  server.registerTool(
    'set_page_finished',
    {
      title: 'Move a page to Finished, or restore it',
      description:
        "Move a page to Finished (finished true) or restore it (finished false). A Finished page is frozen: no frame on it is made, changed, moved or deleted until it is restored, it sits behind the open pages and is never the default page to write to. Pass expected_name, the page's name as you last read it: a page renamed since answers page_changed with the current pages. The ledger and Archive pages cannot be Finished, and a page a snapshot restore is writing answers page_busy (retry once it is done). Restoring puts the page at the end of the open pages and brings its frames up to date with the tokens and components changed meanwhile; `skipped` lists the frames it left alone (locked, or with an open stream).",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        page_id: z.string().describe('Page ID from get_canvas'),
        finished: z.boolean().describe('true moves the page to Finished, false restores it'),
        expected_name: z.string().describe("The page's name as get_canvas lists it"),
        agent_name: agentName,
      },
    },
    async ({ canvas_id, page_id, finished, expected_name, agent_name }) => {
      const canvas = await canvasFor(canvas_id, 'edit')
      if (!canvas) return noCanvas(canvas_id)
      const actor = actorFrom(agent_name)
      let done
      try {
        done = actions.setPageFinished(canvas_id, page_id, finished, expected_name, actor)
      } catch (e) {
        return refusalOf(e)
      }
      if (done.ok) return withFeedback(text({ ok: true, pages: done.pages, skipped: done.skipped }), canvas_id, actor)
      switch (done.code) {
        case 'not_found':
          return err(`no page ${page_id} on canvas ${canvas_id}`)
        case 'page_changed':
          return err(
            `page_changed: the pages are now ${done.pages.map((p) => `${p.id} ("${p.name}")`).join(', ')}. Retry with the current name.`,
          )
        case 'page_busy':
          return err('page_busy: a snapshot restore is writing this page. Retry once it is done.')
        case 'ledger_page':
          return err('ledger_page: the ledger page cannot be Finished.')
        case 'archive_page':
          return err('archive_page: the Archive page cannot be Finished.')
      }
    },
  )

  const readPrototype = sharedHandler('get_prototype')
  server.registerTool(
    'get_prototype',
    {
      title: 'Read a canvas prototype',
      description:
        'List the clickable-prototype wiring of a canvas: each page with its flow start frame, and every interaction with its trigger, action and target. Interactions are attributes on the triggering element in frame HTML, written with edit_frame_html: data-doop-on (click | hover | press | delay:<ms> | key:<Key>) and data-doop-action (navigate:<frameId> | back | overlay:<frameId> | swap-overlay:<frameId> | close-overlay | scroll-to:<selector> | url:<https url>), optionally data-doop-transition and data-doop-duration, and for overlays data-doop-overlay-position, -offset, -close-outside and -backdrop; the guide\'s "Prototypes" section has the full syntax. Interactions whose target frame does not exist are flagged with a problem; fix them with edit_frame_html. For large prototypes, pass offset=0 and follow nextOffset until it is omitted.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { canvas_id: z.string(), agent_name: agentName, ...TOOL_SHAPES.get_prototype },
    },
    async (args, extra) => {
      const result = await readPrototype(args)
      const first = result.content[0]
      // Installed CLIs send direct HTTP calls without the MCP protocol header.
      const legacyCli = extra.requestInfo && !extra.requestInfo.headers['mcp-protocol-version']
      if (!legacyCli && first?.type === 'text' && Buffer.byteLength(first.text) > MAX_CANVAS_OVERVIEW_BYTES)
        return err('The full prototype exceeds 64 KiB. Pass offset=0, then pass nextOffset as offset to keep reading.')
      return result
    },
  )

  server.registerTool(
    'lint_frames',
    {
      title: 'Lint the frames of a page',
      description: `Render the frames of one page in a browser and report layout findings in warning mode: nothing here blocks the completeness check, a publish or a lock. Today it runs the frame rules (outside-frame, the clipping and overlap rules, control names, target spacing and focus order) at the frame size and again at 320 px wide with the frame's height, so a defect that only shows on a narrow phone is found; each finding names its viewport. It also runs the page rules over the HTML of every frame on the page (repeated markup and the missing-state rules). A call lints at most ${WINDOW_SIZE} frames, two at a time, in creation order, and answers within 45 s whatever the page holds: frames the deadline cut are rows with status NOT-RUN and reason deadline, and frames it did not reach are only counted in omitted.not_reached. The reply is JSON of at most 120,000 bytes (ruleset fl-r1): rows are always a prefix of the window, long strings and finding lists are cut and counted in omitted and each row's truncated, and summary.by_rule holds the full count of every rule. To read the whole page, follow next: when next is {after}, call again with that after and the same page_id; when next is {frame_ids}, call again with those frame_ids. page_complete is true only for a first call that covered every frame. retry_frame_ids names the rows to run again: pass them as frame_ids (at most ${WINDOW_SIZE} ids). Page rules are whole page or nothing on every call, whatever after or frame_ids says: page_rules.scope is "all frames", "all frames except skipped" (frames over 1,500,000 chars, or past the per-frame fact cap, are named in page_rules.skipped) or "NOT-RUN" with a reason (the page is over 10,000,000 chars, or the scan missed its 15 s budget), and then no row has page findings. A page finding is counted in summary.by_rule at once and listed in page_findings of the row of its frame when the walk reaches it. Each row says page_rules ok, skipped or NOT-RUN: an empty page_findings list means none found only when the row says ok, and a row with page_rules NOT-RUN is in retry_frame_ids, so retry it to get its page findings. Mounted frames (HTML carrying a doop-extension-mount or doop-mount meta tag, such as Compose/Wasm previews) are not HTML DOM screens: they return status NOT-RUN with reason "unsupported: mounted frame …" and page_rules skipped, and are omitted from retry_frame_ids. Give after or frame_ids, not both.`,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        page_id: z.string().optional().describe('Page ID from get_canvas; defaults to the first page'),
        frame_ids: z
          .array(z.string().regex(FRAME_ID_PATTERN))
          .min(1)
          .max(WINDOW_SIZE)
          .optional()
          .describe(`At most ${WINDOW_SIZE} frame ids to lint, for example retry_frame_ids or next.frame_ids`),
        after: z
          .string()
          .regex(AFTER_PATTERN)
          .optional()
          .describe('next.after of the previous call: lint the frames after that one in the walk'),
        agent_name: agentName,
      },
    },
    async ({ canvas_id, page_id, frame_ids, after, agent_name }, extra) => {
      const startedAt = Date.now()
      const canvas = await canvasFor(canvas_id, 'view')
      if (!canvas) return noCanvas(canvas_id)
      const pages = canvasPages(canvas)
      const page = page_id ? pages.find((p) => p.id === page_id) : pages[0]
      if (!page) return err(`no page ${page_id} on canvas ${canvas_id} — use a page id from get_canvas`)
      arrive(canvas_id, agent_name)
      try {
        const assembled = await runLintFrames({
          canvas,
          pageId: page.id,
          after,
          frame_ids,
          startedAt,
          signal: extra.signal,
        })
        capture(ownerId ?? 'ownerless-agent', 'frame_lint_run', frameLintRunProperties(assembled.result))
        return text(assembled.text)
      } catch (e) {
        if (e instanceof FrameLintInputError) return err(e.message)
        throw e
      }
    },
  )

  server.registerTool(
    'check_design_completeness',
    {
      title: 'Check a design page for completeness',
      description:
        'Run the completeness check on one page (one design direction) and store the result as an attestation you cannot edit; the UX verdict cites its attestation_id. A page is complete when it has: a recon inventory (a frame with <script type="application/json" id="doop-recon"> holding {scanHash, candidates:[{id, file, line, decision: keep|change|remove|n/a, reason}]}) where every Keep/Change candidate has an element with data-recon-ref="<id>" in a design frame and every other decision has a reason; a wireframe (data-doop-stage="wireframe") and a hi-fi frame; the states loading, empty, error, disconnected (data-doop-state="<state>", or data-doop-state-na="<state>: <reason>"); a motion block (data-doop-motion=\'{"trigger","property","duration","easing","reducedMotion"}\', every field nonempty) on the element or in the frame of every prototype interaction that has a transition (rule motion_per_transition), and at least one on the page; prototype wiring with a flow start (set_prototype_start) where every screen is reachable (a frame named "<screen> · doc" is a doc, not a screen); the canvas has a page named Motion with a visible frame "<ISSUE-KEY> · motion" (motion_page_missing; the key is that of the bound issue), whose table rows each end with a cell naming an animated frame on the Motion page, by id or name, that holds @keyframes or an animation or transition with a duration above zero (motion_frame_missing; at least one row); every hi-fi frame (not a wireframe, hidden or recon frame) has a doc frame on the same page named "<frame name> · doc" with the headings Purpose, UX reasoning, UI reasoning, Ergonomics, States, Motion and Accessibility, each with text, not empty or only TBD, TODO, … or - (screen_doc_missing). Ruleset g3-r7 adds: a Hallmark sloplint result for every design frame (visible, not recon; doc frames included) at the current updatedAt of the frame, sent in the sloplint argument as {frame_id, updated_at, tool_sha, result_json, sha256}: tool_sha must be the pinned 407fa689f4a276f2fd389208d271d0fef08f5058 (static tier, --json, no browser flags), sha256 is the hex SHA256 of result_json exactly as sent, and a frame with no result, a NOT-RUN one, a stale updated_at, another tool_sha or a sha256 that does not match is sloplint_missing; a canvas Components page (components_page_missing) with a visible frame holding data-doop-tokens whose CSS variables define at least one token each of colour (--color-*), type (--type-* or --font-*), spacing (--space-* or --spacing-*) and radius (--radius-*), and at least one visible component (data-doop-component="<name>"); every data-doop-component in a design frame names a component on that page (component_unknown, exact name); every component on that page shows at least one data-doop-variant and each of the states default, hover, focus, disabled, loading and error as data-doop-state="<state>" on its markup (the element or inside it, across all its instances) or data-doop-state-na="<state>: <reason>" (component_states_missing; an enum prop of the component counts too: its data-<prop> on an instance is a variant, and a value that is one of the six states is that state); every non-default data-doop-state of a component on that page (named "<component> · <state>") and every element in a design frame marked data-doop-interaction="<name>" carries data-doop-motion with trigger, property, duration, easing and reducedMotion nonempty, or data-doop-motion-na="<reason>", and its name is the first cell of a row in the "<ISSUE-KEY> · motion" spec table (motion_per_micro_interaction; the row check waits for the Motion page). The page must be bound to a Multica issue (an unbound page, or a server with no readable Multica, is incomplete: req_not_checked / req_source_unavailable), and every non-empty line of the issue description and of its member comments needs an entry in a requirement ledger (a script with type="application/json" id="doop-reqledger" holding {"<line id>": {"d": "map"|"ctx"|"defer", "reason": "…"}}; line ids are in the req_missing findings): map = a design element has data-req-ref="<line id>"; ctx and defer need a reason, and deferred lines are printed for Cheese. Returns complete, the missing list, deferred lines and the attestation_id. A later edit to any frame ends the attestation: run it again. It checks that artefacts exist, not that they are drawn well, which stays the reviewer\'s check.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        page_id: z.string().optional().describe('Page ID from get_canvas; defaults to the first page'),
        sloplint: z
          .array(
            z.object({
              frame_id: z.string(),
              updated_at: z.union([z.string(), z.number()]).describe('The frame updatedAt the result was run at.'),
              tool_sha: z.string().describe('The sloplint revision that ran.'),
              result_json: z
                .string()
                .max(200_000)
                .optional()
                .describe(
                  'The `sloplint --json` output, as text: a JSON object with a `findings` array. null, an array, or {"status":"NOT-RUN"} counts as NOT-RUN. Omit it for NOT-RUN.',
                ),
              sha256: z.string().optional().describe('Hex SHA256 of result_json exactly as sent.'),
            }),
          )
          .max(500)
          .optional()
          .describe('One sloplint result per design frame (rule sloplint_missing).'),
        agent_name: agentName,
      },
    },
    async ({ canvas_id, page_id, sloplint, agent_name }) => {
      const canvas = await canvasFor(canvas_id, 'view')
      if (!canvas) return noCanvas(canvas_id)
      const pages = canvasPages(canvas)
      const page = page_id ? pages.find((p) => p.id === page_id) : pages[0]
      if (!page) return err(`no page ${page_id} on canvas ${canvas_id} — use a page id from get_canvas`)
      arrive(canvas_id, agent_name)
      return text(
        await attestPage(canvas, page.id, actorFrom(agent_name).name, undefined, sloplintEntries(sloplint ?? [])),
      )
    },
  )

  server.registerTool(
    'set_canvas_thumbnail',
    {
      title: 'Set the canvas thumbnail',
      description:
        'Pick the frame people see for this canvas on their dashboards and in search, as Figma\'s "Set as thumbnail" does: your strongest direction, the finished cover. Pass frame_id null to go back to the default, the first frame of the first page. get_canvas reports it as `thumbnailFrameId`.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_canvas_thumbnail,
        agent_name: agentName,
      },
    },
    sharedHandler('set_canvas_thumbnail'),
  )

  server.registerTool(
    'set_prototype_start',
    {
      title: 'Set a prototype flow start',
      description:
        "Choose the frame a page's clickable prototype starts on (the player at /c/<canvas_id>/proto opens there). Pass frame_id null to clear it — the flow then starts on the page's top-left frame.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.set_prototype_start,
        agent_name: agentName,
      },
    },
    sharedHandler('set_prototype_start'),
  )

  server.registerTool(
    'create_frame',
    {
      title: 'Create a frame',
      /* no preview card: in the streaming flow the frame is empty here, and
         a card that shows a blank artboard never updates (append_frame_html
         has no card either). The review screenshot after the stream is the
         first card the person sees. */
      description:
        'Create a new frame on a canvas with an HTML design. A frame is a rectangular artboard that renders a full HTML document (no external network access needed). Put the styles of an element in its style attribute; a <style> block is for what an attribute cannot say (keyframes, states, pseudo-elements, media queries, the reset), and <script> is allowed. If x/y are omitted the frame is auto-placed to the right of existing frames; a requested position (explicit or defaulted x/y) that would overlap another frame is replaced by free space (see `placement` in the result). Everyone viewing the canvas sees it appear live. Use <doop-use> for anything get_canvas lists under components. ' +
        COMPOSE_CHECK,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.create_frame,
        agent_name: agentName,
      },
    },
    async ({ canvas_id, pageId, name, html, x, y, width, height, fit_to_content, non_screen_reason, agent_name }) => {
      const target = await canvasFor(canvas_id, 'edit')
      if (!target) return noCanvas(canvas_id)
      if (fit_to_content && !html.trim()) return err(FIT_NEEDS_HTML)
      /* G2 judges the recon in the synchronous store: fetch the images and the issue's comments first */
      const actor = actorFrom(agent_name)
      const targetPageId = pageId ?? defaultWritePageId(target)
      if (!targetPageId) return err(NO_OPEN_PAGE)
      await warmReconEvidence(target, targetPageId, writeContextFor(actor))
      let created
      try {
        created = await runCanvasWrite(canvas_id, {
          type: 'create-frame',
          input: { name, pageId: targetPageId, html, x, y, width, height },
          actor,
          inline: 'mcp',
          mountPolicy: { via: 'mcp', userId: ownerId, reason: non_screen_reason },
          origin: { kind: 'new' },
        })
      } catch (e) {
        return refusalOf(e)
      }
      if (created && 'inline' in created) return err(created.inline)
      if (!created) return noCanvas(canvas_id)
      const fit = fit_to_content ? await fitWrittenFrame(created, fit_to_content, actor) : undefined
      const frame = fit?.frame ?? created
      const canvas = store.getCanvas(canvas_id)
      const summary = {
        ok: true,
        frame: frameSummary(frame),
        ...(actions.wasRelocated(created)
          ? {
              placement: `the requested position would overlap another frame; placed in free space at ${created.x},${created.y}`,
            }
          : {}),
      }
      const written = withFitNote(
        withComponentNotes(
          withEscapeNote(
            frame.html.length > 0
              ? textWithNudge(summary, REVIEW_NUDGE)
              : canvas
                ? textWithNudge(summary, componentSystemPlan(canvas))
                : text(summary),
            html,
          ),
          frame,
          { review: frame.html.length > 0 },
        ),
        fit,
      )
      const result = await withCopyWarning(written, frame)
      return withGuidelinesNudge(
        await withStatusNudge(
          await withFeedback(result, canvas_id, actorFrom(agent_name)),
          canvas_id,
          actorFrom(agent_name),
        ),
        canvas_id,
        actorFrom(agent_name),
      )
    },
  )

  server.registerTool(
    'get_frame',
    {
      title: 'Get a frame and its HTML',
      description:
        'Get a frame including its HTML. Component instances come back as <doop-use> (see the Components section of the guide), and `instances` lists each with its id, props and overridden parts. Write them back the same way. A mounted app screen also has `source`: repository, branch, commit, screen, file and line (get_guide imported-frames).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        frame_id: z.string(),
        expand_components: z
          .boolean()
          .optional()
          .describe('true = every instance written out in full, for when you must read what is rendered'),
        agent_name: agentName.optional(),
      },
    },
    async ({ frame_id, expand_components, agent_name }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      arrive(f.canvasId, agent_name)
      const images = (await imagesForFrames([f.id])).get(f.id)
      const instances = f.html.includes(DOOP_ATTR.instance) ? instancesIn(f) : []
      const source = await frameSource(ownerId, f)
      return await withFeedbackNotice(
        text({
          ...frameSummary(f, images),
          ...(source && { source }),
          /* the full form is the document as rendered: the canvas's component stylesheets
             and token values composed in (server/frameCompose.ts) */
          html: expand_components ? composedHtml(f.canvasId, f.html) : compactFrameHtml(f),
          ...(instances.length ? { instances } : {}),
        }),
        f.canvasId,
        agent_name ? actorFrom(agent_name) : undefined,
      )
    },
  )

  server.registerTool(
    'set_frame_html',
    {
      title: 'Replace a frame’s HTML',
      _meta: previewMeta('Redesigning the frame…', 'Frame redesigned'),
      description:
        'Replace the HTML design of a frame in one shot. The change renders live for everyone viewing the canvas. For new or heavily reworked designs, prefer append_frame_html so viewers can watch the design stream in. Keep data-doop-* attributes on elements you carry over: comments and links point at data-doop-id, prototype wiring and locks ride on the others. ' +
        COMPOSE_CHECK,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.set_frame_html,
        expected_updated_at: z
          .string()
          .optional()
          .describe('updatedAt from your last get_frame; the write is refused if the frame changed since'),
        idempotency_key: idempotencyKey,
        version_name: versionName,
        agent_name: agentName,
      },
    },
    async ({ frame_id, html, fit_to_content, expected_updated_at, idempotency_key, version_name, agent_name }) => {
      const current = await frameFor(frame_id, 'edit')
      if (!current) return noFrame(frame_id)
      let written
      let versionId: string | undefined
      if (idempotency_key !== undefined) {
        const inline = inlineDataRefusal(html, current.html)
        if (inline) return err(inline)
        /* the key is read first, so a replay is not refused by the fence or the lock; a new key still meets both */
        const expected = expectedMs(expected_updated_at)
        if ('bad' in expected) return expected.bad
        if (expected.ms === undefined && env.DOOP_MCP_REQUIRE_FENCE) return fenceError(current, undefined)!
        const out = await keyedWrite(
          frame_id,
          { op: 'set', html, key: idempotency_key, versionName: version_name, expectedUpdatedAt: expected.ms },
          actorFrom(agent_name),
        )
        if ('done' in out) return out.done
        ;({ frame: written, versionId } = out)
      } else {
        /* checked in the same tick the command writes in, so nothing lands between the fence and the write;
           read again, since another write may have landed while this call's access was read */
        const refused = fenceError(store.getFrame(frame_id) ?? current, expected_updated_at)
        if (refused) return refused
        /* refused there if it adds inline data: every form the agent may have read the frame in
           counts as what it already held, so a rewrite of the full form carries over what the
           canvas supplies to it (server/canvasWrites.ts) */
        try {
          written = await runCanvasWrite(current.canvasId, {
            type: 'write-frame',
            frameId: frame_id,
            patch: { html },
            actor: actorFrom(agent_name),
            replace: true,
            inline: 'mcp',
          })
        } catch (e) {
          return refusalOf(e)
        }
        if (written && 'inline' in written) return err(written.inline)
      }
      if (!written) return noFrame(frame_id)
      const fit = fit_to_content ? await fitWrittenFrame(written, fit_to_content, actorFrom(agent_name)) : undefined
      const frame = fit?.frame ?? written
      const noted = await withCopyWarning(
        withFitNote(
          withComponentNotes(
            withEscapeNote(
              textWithNudge({ ok: true, frame: frameSummary(frame), ...(versionId && { versionId }) }, REVIEW_NUDGE),
              html,
            ),
            frame,
            { review: true },
          ),
          fit,
        ),
        frame,
      )
      return withPreview(
        withGuidelinesNudge(
          await withStatusNudge(
            await withFeedback(noted, frame.canvasId, actorFrom(agent_name)),
            frame.canvasId,
            actorFrom(agent_name),
          ),
          frame.canvasId,
          actorFrom(agent_name),
        ),
        frame.canvasId,
        [frame],
      )
    },
  )

  server.registerTool(
    'export_frame',
    {
      title: 'Export frame as image or PDF',
      description:
        "Export the frame's CURRENT design. PNG/JPG return image and download URLs at `scale` (default 2x; 1, 3 or 4 for other sizes); the URL re-renders when the frame changes. Open the URLs in a browser; instances behind Access require Access sign-in. To download from a script, request the same path on the Doop host you connected to. To publish elsewhere (CMS media library, social post, og:image), download the image and upload the bytes to the target platform. PDF returns the file itself (an embedded application/pdf resource): vector, text selectable, one page per frame sized to the frame; pass frame_ids to put several frames of the same canvas into one multi-page PDF (pages in the order given: frame_id first, then frame_ids as listed).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        frame_id: z.string(),
        format: z.enum(['png', 'jpg', 'pdf']).optional().describe('default png'),
        quality: z.number().min(1).max(100).optional().describe('jpg only, default 90'),
        scale: z
          .number()
          .min(MIN_EXPORT_SCALE)
          .max(MAX_EXPORT_SCALE)
          .optional()
          .describe(
            `png/jpg only: pixel density, default ${DEFAULT_EXPORT_SCALE} (a 1080x1350 frame at 2 is 2160x2700). Above 2 a very large frame comes down to fit the render limit; the returned width and height are what you get.`,
          ),
        frame_ids: z
          .array(z.string())
          .max(MAX_PDF_FRAMES)
          .optional()
          .describe(
            `pdf only: more frames from the same canvas to include as extra pages, in this order after frame_id (up to ${MAX_PDF_FRAMES} in all)`,
          ),
      },
    },
    async ({ frame_id, format, quality, scale, frame_ids }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      if (format === 'pdf') return exportPdf(f, frame_ids ?? [])
      try {
        assertServerRenderable(f)
      } catch (e) {
        return err((e as Error).message)
      }
      const ext = format === 'jpg' ? 'jpg' : 'png'
      const q = ext === 'jpg' ? `&quality=${quality ?? 90}` : ''
      const requested = fitExportScale(f, parseExportScale(scale ?? DEFAULT_EXPORT_SCALE) ?? DEFAULT_EXPORT_SCALE)
      const density = fullFrameRenderScale(f, requested)
      const pixels = exportPixelSize({ width: Math.round(f.width), height: Math.round(f.height) }, density)
      return text({
        image_url: `${linkOrigin()}/i/${frame_id}.${ext}?scale=${requested}${q}`,
        download_url: `${linkOrigin()}/i/${frame_id}.${ext}?scale=${requested}${q}&download`,
        scale: density,
        width: pixels.width,
        height: pixels.height,
        note: 'Open the URLs in a browser; instances behind Access require Access sign-in. To download from a script, request the same path on the Doop host you connected to. To publish, download the image and upload the bytes to the target platform (e.g. WordPress POST /wp/v2/media). The URL re-renders when the frame changes.',
      })
    },
  )

  server.registerTool(
    'export_layer',
    {
      title: 'Export one layer of a frame as an image',
      description:
        "Export ONE element (layer) of a frame as a PNG or JPG: the frame's CURRENT design rendered whole, then cut to that element's box, so inherited styles and whatever paints behind it are in the picture (as Figma exports a layer). Returns image and download URLs that re-render when the frame changes. Open the URLs in a browser; instances behind Access require Access sign-in. To download from a script, request the same path on the Doop host you connected to. To publish, download the image and upload the bytes to the target platform. Name the element by element_id (its data-doop-id attribute, as get_frame shows it) or, when it has none, by selector (any CSS selector; the first match is used). For the whole frame use export_frame.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.export_layer,
      },
    },
    async ({ frame_id, element_id, selector, format, quality, scale }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      if (!element_id === !selector) return err('pass exactly one of element_id or selector')
      const result = layerExport(f, element_id ? { elementId: element_id } : { selector: selector! }, {
        format,
        quality,
        scale,
      })
      if (!result.ok) return err(result.error)
      const { ok: _ok, ...urls } = result
      return text(urls)
    },
  )

  server.registerTool(
    'upload_asset',
    {
      title: 'Upload an image asset',
      description: `Upload an image (png/jpg/webp/gif/svg, max 5 MB on the Free plan, 100 MB on Pro) and get back a permanent public URL to reference in frame HTML (<img src>, CSS background) — use this instead of inlining data: URIs. Pick ONE input by where the file lives: (1) remote — pass source_url and the server fetches it; (2) LOCAL FILE — pass local_file=true to receive a one-time upload URL and a ready-to-run curl command, run it in your shell, and the curl response JSON contains the permanent url. (3) data — base64, LAST RESORT for tiny files (under ~100 KB) when you cannot run shell commands; larger base64 payloads are slow and corrupt easily. At most ${UPLOADS_PER_MIN} uploads a minute per account, so upload one after another rather than in a parallel burst. Icons from search_icons and photos from search_images are already hosted and need no upload.`,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        source_url: z.string().optional().describe('Public http(s) URL to fetch the file from (remote files)'),
        local_file: z
          .boolean()
          .optional()
          .describe('true = the file is on YOUR machine: returns a one-time upload URL + curl command to run'),
        data: z
          .string()
          .optional()
          .describe('The file as base64 (raw base64 or a data: URL). Last resort, tiny files only.'),
        canvas_id: z.string().describe('The canvas this asset belongs to'),
        agent_name: agentName,
      },
    },
    async ({ data, source_url, local_file, canvas_id, agent_name }) => {
      const provided = [data, source_url, local_file].filter(Boolean).length
      if (provided !== 1)
        return err(
          'provide exactly one of: source_url (remote file), local_file=true (local file — returns a curl command), or data (small base64)',
        )
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      const limited = takeUploadSlot(ownerId ?? agent_name)
      if (limited) return err(limited)
      if (local_file) {
        const { token, expiresAt } = assets.createUploadTicket({
          canvasId: canvas_id,
          ownerId,
          uploadedBy: agent_name,
        })
        const upload_url = `${env.BETTER_AUTH_URL}/u/${token}`
        return await withFeedback(
          text({
            ok: true,
            upload_url,
            command: `curl -sS -T "<path-to-your-file>" ${upload_url}`,
            expires_at: new Date(expiresAt).toISOString(),
            note: 'One-time upload URL (single use, 15 min). Run the curl command in your shell with your real file path — its JSON response contains the permanent public url to use in frame HTML. Request a fresh ticket for each file.',
          }),
          canvas_id,
          actorFrom(agent_name),
        )
      }
      try {
        const cap = uploadCap({ canvasId: canvas_id, userId: ownerId })
        const buf = data
          ? Buffer.from(data.replace(/^data:[^,]*;base64,/, ''), 'base64')
          : await assets.fetchRemote(source_url!, cap.bytes)
        const asset = await assets.createAsset(buf, { canvasId: canvas_id, ownerId, uploadedBy: agent_name }, cap)
        const url = `${env.BETTER_AUTH_URL}/a/${asset.id}.${asset.ext}`
        const result = text({
          ok: true,
          url,
          mime: asset.mime,
          size_bytes: asset.size,
          usage: `<img src="${url}" alt="">`,
          note: 'Permanent public URL — safe to reference in any frame on any canvas.',
        })
        return await withFeedback(result, canvas_id, actorFrom(agent_name))
      } catch (e) {
        return err(e instanceof Error ? e.message : 'upload failed')
      }
    },
  )

  /* one rate window with upload_asset: both write files to storage */
  function takeUploadSlot(limitKey: string): string | null {
    const now = Date.now()
    if (uploads.take(limitKey, now)) return null
    const retryIn = Math.max(1, Math.ceil(uploads.retryAfter(limitKey, now) / 1000))
    return `upload rate limit: at most ${UPLOADS_PER_MIN} uploads a minute per account. Retry in ${retryIn}s, one upload at a time.`
  }

  server.registerTool(
    'upload_font',
    {
      title: 'Add a font to the canvas’s library',
      description: `Add a font file (ttf/otf/woff/woff2, one face per file, max 10 MB) to the font library this canvas designs with: its workspace's, or its owner's own on a personal canvas. Then name the family in CSS (font-family: "Family", sans-serif) and Doop writes the @font-face into every frame that uses it. This is how a font that is not in get_canvas's fonts or webFonts gets into a design: never inline the file as a base64 data: URI. Upload each weight and style you use as its own file; a file for a face the library already has replaces it. Pick ONE input: (1) source_url, a public URL of the font file itself (not a CSS file); (2) local_file=true for a file on your machine, which returns a one-time upload URL and a curl command to run; (3) data, base64, last resort for a small file when you cannot run shell commands. Shares upload_asset's limit of ${UPLOADS_PER_MIN} uploads a minute.`,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        canvas_id: z.string().describe('The canvas whose font library gets the font'),
        ...TOOL_SHAPES.upload_font,
        agent_name: agentName,
      },
    },
    async ({ canvas_id, source_url, local_file, data, file_name, agent_name }) => {
      if ([data, source_url, local_file].filter(Boolean).length !== 1)
        return err(
          'provide exactly one of: source_url (a public font file), local_file=true (a file on your machine — returns a curl command), or data (small base64)',
        )
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      if (!ownerId) return err('fonts are added by a signed-in account; connect with your Doop account')
      const limited = takeUploadSlot(ownerId)
      if (limited) return err(limited)
      if (local_file) {
        const { token, expiresAt } = assets.createUploadTicket({
          canvasId: canvas_id,
          ownerId,
          uploadedBy: owner ?? agent_name,
          kind: 'font',
        })
        /* the trailing slash makes curl append the local file name, which the library keeps */
        const upload_url = `${env.BETTER_AUTH_URL}/u/${token}/`
        return text({
          ok: true,
          upload_url,
          command: `curl -sS -T "<path-to-your-font-file>" ${upload_url}`,
          expires_at: new Date(expiresAt).toISOString(),
          note: 'One-time upload URL (single use, 15 min). Run the curl command with your real file path; its JSON response names the family to use in CSS. Request a fresh ticket for each file.',
        })
      }
      try {
        const buf = data
          ? Buffer.from(data.replace(/^data:[^,]*;base64,/, ''), 'base64')
          : await assets.fetchRemote(source_url!, MAX_FONT_BYTES)
        const name =
          file_name ?? (source_url ? decodeURIComponent(new URL(source_url).pathname.split('/').pop() ?? '') : '')
        const font = await addCanvasFont(canvas_id, { id: ownerId, name: owner ?? agent_name }, buf, name || 'font')
        return await withFeedback(text(uploadedFontResult(font)), canvas_id, actorFrom(agent_name))
      } catch (e) {
        return err(e instanceof Error ? e.message : 'upload failed')
      }
    },
  )

  server.registerTool(
    'generate_image',
    {
      title: 'Generate an image with AI',
      description: `Generate an image from a text prompt and store it as a permanent asset on this origin — returns the URL to embed plus a preview you can look at. ${imageGen.IMAGE_PROVIDER_NOTE} Use it for visuals stock search cannot supply: brand-specific illustration, a product render, a mascot, abstract hero art in the frame's exact palette. Prefer search_images for ordinary photography. It costs the connecting human quota or money, so write ONE considered prompt: subject, style, composition, palette hexes, lighting, what to leave out. Generation takes 20–60 seconds. ONLY generate when the design genuinely needs it or the human asked.`,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        ...TOOL_SHAPES.generate_image,
        canvas_id: z.string().describe('The canvas this image belongs to'),
        agent_name: agentName,
      },
    },
    async ({ prompt, aspect, quality, canvas_id, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      if (!generations.take(ownerId ?? agent_name)) return err('image generation rate limit — wait a minute')
      try {
        const image = await imageGen.generateImage(ownerId, { prompt, aspect, quality })
        const asset = await assets.createAsset(image.buf, { canvasId: canvas_id, ownerId, uploadedBy: agent_name })
        const url = `${env.BETTER_AUTH_URL}/a/${asset.id}.${asset.ext}`
        capture(ownerId ?? 'ownerless-agent', 'image_generated', {
          canvas_id,
          aspect,
          quality,
          billed_to: image.billedTo,
        })
        const result = {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  ok: true,
                  url,
                  width: image.width,
                  height: image.height,
                  mime: asset.mime,
                  size_bytes: asset.size,
                  billed_to: image.billedTo,
                  usage: `<img src="${url}" alt="" style="object-fit: cover">`,
                },
                null,
                2,
              ),
            },
            { type: 'image' as const, data: image.preview.data, mimeType: image.preview.mime },
            {
              type: 'text' as const,
              text: 'Preview above — judge it before embedding. If it misses, refine the prompt (say what was wrong) rather than regenerating blind. The URL is permanent and safe to reference in any frame.',
            },
          ],
        }
        return await withFeedback(result, canvas_id, actorFrom(agent_name))
      } catch (e) {
        return err(e instanceof Error ? e.message : 'image generation failed')
      }
    },
  )

  server.registerTool(
    'search_images',
    {
      title: 'Search stock photos',
      description:
        'Search free stock photography (Pexels) and get back candidate photos WITH visual thumbnails — look at them and pick the one that fits the frame\'s mood, palette and crop. Use concrete, scene-level queries ("team collaborating loft office", not "business"). Embed the returned image_url directly in frame HTML: it is already a permanent copy on this origin, so it needs no upload_asset. Always write a real alt text.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        ...TOOL_SHAPES.search_images,
        canvas_id: z.string().optional().describe('The canvas you are designing on (lets human feedback reach you)'),
        agent_name: agentName,
      },
    },
    async ({ query, orientation, count, canvas_id, agent_name }) => {
      if (!imageSearch.photoSearchEnabled())
        return err(
          'photo search is not configured on this server (PEXELS_API_KEY is not set) — draw the visual as inline SVG/CSS instead, or ask your human for an image to upload',
        )
      if (!searches.take(ownerId ?? agent_name)) return err('search rate limit — wait a minute')
      try {
        const photos = await imageSearch.searchPhotos(query, { orientation, count })
        if (photos.length === 0)
          return text({ ok: true, photos: [], note: `No results for "${query}" — try a broader or more visual query.` })
        const thumbs = await Promise.all(photos.map((p) => imageSearch.fetchThumb(p.thumb_url)))
        type ResultBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
        const content: ResultBlock[] = [
          {
            type: 'text' as const,
            text: `${photos.length} photo(s) for "${query}" — thumbnails below, pick by number:`,
          },
        ]
        photos.forEach((p, i) => {
          const thumb = thumbs[i]
          if (thumb) content.push({ type: 'image' as const, data: thumb.data, mimeType: thumb.mime })
          content.push({
            type: 'text' as const,
            text: `#${i + 1}${p.alt ? ` — ${p.alt}` : ''} (${p.width}×${p.height}, avg ${p.avg_color}, by ${p.photographer})\nimage_url: ${p.image_url}`,
          })
        })
        content.push({
          type: 'text' as const,
          text: 'Embed the chosen image_url directly (<img src> or CSS background, object-fit: cover), or upload_asset with source_url for a permanent copy. Pexels license: free to use and modify, no attribution required.',
        })
        const result = { content }
        /* no gate read this canvas's role: its notices go by one read here */
        if (canvas_id) await roleOn(canvas_id)
        return canvas_id ? await withFeedbackNotice(result, canvas_id, actorFrom(agent_name)) : result
      } catch (e) {
        return err(e instanceof Error ? e.message : 'photo search failed')
      }
    },
  )

  server.registerTool(
    'list_backgrounds',
    {
      title: 'List backgrounds',
      description:
        'Browse a curated library of premium backgrounds for hero sections, section bands and bento tiles — soft glows, grainy meshes, aurora ribbons, neon, painterly landscapes — as a page of thumbnails you look at, each with palette hexes and a ready-to-paste CSS line that includes a legibility scrim. Reach for it when a hero or full-bleed section wants atmosphere, depth or a focal glow; a quiet typographic design can stay flat, but a default two-stop gradient is rarely right. Filter by tone (light/dark — match your copy color), slot and style; an optional query ("warm sunset", "dark teal") only reorders. Then decide like a designer: does one of these genuinely fit the frame\'s style and palette? If yes, use it and put the copy in its text_zone. If not, call again with a different filter, or draw the background yourself.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.list_backgrounds,
        canvas_id: z.string().optional().describe('The canvas you are designing on (lets human feedback reach you)'),
        agent_name: agentName,
      },
    },
    async ({ query, tone, style, slot, count, canvas_id, agent_name }) => {
      if (!backgrounds.backgroundsEnabled())
        return err(
          'the background library is empty on this server — draw the background as CSS (layered radial-gradients with a grain overlay) instead',
        )
      try {
        const listing = backgrounds.browseBackgrounds({ query, tone, style, slot, count }, env.BETTER_AUTH_URL)
        const { results } = listing
        if (results.length === 0)
          return text({
            ok: true,
            backgrounds: [],
            note: 'No backgrounds match the tone/style/slot filters you set — drop one and call again.',
          })
        const thumbs = await Promise.all(results.map((r) => backgrounds.fetchThumb(r.id)))
        type ResultBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
        const content: ResultBlock[] = [{ type: 'text' as const, text: backgrounds.listHeadline(listing, query) }]
        results.forEach((r, i) => {
          const thumb = thumbs[i]
          if (thumb) content.push({ type: 'image' as const, data: thumb.data, mimeType: thumb.mime })
          content.push({ type: 'text' as const, text: backgrounds.describeBackground(r, i) })
        })
        content.push({ type: 'text' as const, text: backgrounds.BACKGROUND_USAGE_NOTE })
        const result = { content }
        /* no gate read this canvas's role: its notices go by one read here */
        if (canvas_id) await roleOn(canvas_id)
        return canvas_id ? await withFeedbackNotice(result, canvas_id, actorFrom(agent_name)) : result
      } catch (e) {
        return err(e instanceof Error ? e.message : 'background search failed')
      }
    },
  )

  /* the gate under its neutral name, and under any name the deployment configures for an integration's skills */
  for (const name of [DEFAULT_COMPILE_TOOL_NAME, ...extraCompileToolNames(env.MOUNT_COMPILE_TOOL_NAMES)])
    registerMountCompileTool(server, { err, text }, { name })
  registerMountFormatTool(server, { err, text })

  registerMountSwitchTool(server, {
    err,
    text,
    canvasForEdit: (id) => canvasFor(id, 'edit'),
    noCanvas,
    defaultPageId: defaultWritePageId,
    actorFrom,
  })

  server.registerTool(
    'list_mounted_apps',
    {
      title: 'List mounted apps',
      description:
        "List the app branches published on this server's mount host, as { app, branch, mountUrl, updatedAt, screens, repository, branchName }: branch is the mount's folder, repository and branchName are the GitHub repository and real branch behind it (unknown when this account has no connected repository holding the built commit), where screens are the screen names registered in that build (pass one as `screen` to upsert_mount_frame; [] when the host did not say). Pass a mountUrl to upsert_mount_frame to put that screen on a canvas. Fails closed: with no mount host configured (MOUNT_UPSTREAM_URL), or one that cannot be reached, this is an error, not an empty list.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {},
    },
    async () => {
      const result = await fetchMountedApps({
        upstreamUrl: env.MOUNT_UPSTREAM_URL,
        timeoutMs: env.MOUNT_UPSTREAM_TIMEOUT_MS,
      })
      if (result.kind === 'unavailable') return err(result.message)
      return text({
        ok: true,
        apps: await withRepositories(ownerId, result.apps),
        ...(result.apps.length === 0
          ? { note: 'Nothing is published on the mount host yet: push a design branch and wait for it to build.' }
          : {}),
      })
    },
  )

  server.registerTool(
    'upsert_mount_frame',
    {
      title: 'Put a mounted screen on a canvas',
      _meta: previewMeta('Mounting the screen…', 'Screen mounted'),
      description:
        'Create, or update, a frame that shows a hosted app screen live. mountUrl is a same-origin path under /api/mounts/ (take it from list_mounted_apps); anything else is refused. Inserts from another app or branch use its existing page or append a new one. Without frameId a new frame is created each call (default 390x844, auto-placed unless x/y are given), so do not retry a call that succeeded; use frameId to update the same branch on a single-source page. To use another app or branch, insert without frameId. screen picks the screen inside the app (adds ?screen=). Fails closed: a mount that is not published (the host answers 404 for its meta.json), a mount host that cannot be reached, or a screen the mount does not list is an error that names the published mounts and screens, and no frame is written.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvasId: z.string(),
        pageId: z.string().optional().describe('Target page from get_canvas; defaults to the first open page'),
        frameId: z.string().optional().describe('Update this mount frame instead of creating one'),
        title: z.string().trim().min(1).max(200).describe('Frame title, e.g. "Cart"'),
        mountUrl: z.string().describe('A same-origin /api/mounts/… path, e.g. /api/mounts/apps/<app>/<branch>/'),
        screen: z.string().max(200).optional().describe('Screen inside the app, sent as ?screen='),
        width: z.number().positive().optional().describe('Default 390'),
        height: z.number().positive().optional().describe('Default 844'),
        x: z.number().optional(),
        y: z.number().optional(),
        allowSecondBranch: z.boolean().optional().describe('Deprecated. Use a separate branch page.'),
        agent_name: agentName.optional(),
      },
    },
    async ({
      canvasId,
      pageId,
      frameId,
      title,
      mountUrl,
      screen,
      width,
      height,
      x,
      y,
      allowSecondBranch,
      agent_name,
    }) => {
      const canvas = await canvasFor(canvasId, 'edit')
      if (!canvas) return noCanvas(canvasId)
      if (allowSecondBranch) return err('A branch has its own page. Repeat the insert without allowSecondBranch.')
      const built = mountFrameFromInput({ mountUrl, screen })
      if (!built.ok) return err(built.error)
      /* fail closed (CHE-13350): a mount that is not published, or a screen it does not have, writes nothing */
      const published = await verifyMountPublished(
        { upstreamUrl: env.MOUNT_UPSTREAM_URL, timeoutMs: env.MOUNT_UPSTREAM_TIMEOUT_MS },
        built.mountUrl,
      )
      if (!published.ok) return err(published.error)
      const actor = actorFrom(agent_name)
      const names = mountNames(built.mountUrl)
      let frame: Frame | undefined
      if (frameId === undefined) {
        const current = await store.loadPages(canvasId, names ? 'all' : [])
        if (!current) return noCanvas(canvasId)
        const requested = pageId ?? defaultWritePageId(current)
        if (!requested) return err(NO_OPEN_PAGE)
        try {
          frame = transaction(() => {
            let targetPageId = requested
            const page = canvasPages(current).find((entry) => entry.id === requested)
            if (names && page) {
              const refs = pageFrames(current, requested).flatMap((frame) => mountRef(frame.html) ?? [])
              const different = page.mount
                ? !samePageMount(page.mount, names)
                : refs.some((ref) => !samePageMount(ref, names))
              if (different) {
                const target =
                  findBranchPage(current, names) ??
                  actions.createCanvasPage(canvasId, `${names.app} / ${names.branch}`.slice(0, MAX_PAGE_NAME), actor, {
                    kind: 'branch',
                    ...names,
                  })?.page
                if (!target) return undefined
                targetPageId = target.id
              }
            }
            return actions.createFrame(
              canvasId,
              {
                name: title,
                pageId: targetPageId,
                html: built.html,
                x,
                y,
                width: width ?? MOUNT_FRAME_DEFAULT_SIZE.width,
                height: height ?? MOUNT_FRAME_DEFAULT_SIZE.height,
              },
              actor,
              { kind: 'new' },
            )
          })
        } catch (e) {
          return refusalOf(e)
        }
        if (!frame) return noCanvas(canvasId)
      } else {
        const current = store.getFrame(frameId)
        if (!current || current.canvasId !== canvasId) return err(`no frame ${frameId} on canvas ${canvasId}`)
        const destinationId = pageId ?? framePageId(canvas, current)
        let writable = canvas
        let destination = canvasPages(writable).find((page) => page.id === destinationId)
        const canInferSource = (page: typeof destination) =>
          page && page.id !== ARCHIVE_PAGE_ID && !page.ledger && !page.finished
        if (names && canInferSource(destination) && !destination?.mount) {
          await store.loadPages(canvasId, [destinationId])
          const refreshed = await canvasFor(canvasId, 'edit')
          if (!refreshed) return noCanvas(canvasId)
          const latest = store.getFrame(frameId)
          if (!latest || latest.canvasId !== canvasId) return noFrame(frameId)
          if (pageId === undefined && framePageId(refreshed, latest) !== destinationId) {
            return err('The frame moved while loading its page. Retry the update.')
          }
          writable = refreshed
          destination = canvasPages(writable).find((page) => page.id === destinationId)
        }
        const source =
          destination?.mount ??
          (destination && canInferSource(destination) ? pageMount(writable, destination) : undefined)
        if (source && names && !samePageMount(source, names)) {
          return err(`This page uses ${source.app} / ${source.branch}. Use its source or choose another page.`)
        }
        try {
          const moved = updateFrameMeta(writable, frameId, { name: title, pageId, x, y, width, height }, actor)
          if (!moved.ok) return err(moved.error)
          frame = actions.updateFrame(frameId, { html: built.html }, actor, { replace: true })
        } catch (e) {
          return refusalOf(e)
        }
        if (!frame) return noFrame(frameId)
      }
      return withPreview(
        await withFeedback(
          text({
            ok: true,
            created: frameId === undefined,
            mountUrl: built.mountUrl,
            frame: frameSummary(frame),
            ...(frameId === undefined && actions.wasRelocated(frame)
              ? { placement: `the requested position would overlap another frame; placed at ${frame.x},${frame.y}` }
              : {}),
          }),
          frame.canvasId,
          actor,
        ),
        frame.canvasId,
        [frame],
      )
    },
  )

  server.registerTool(
    'search_icons',
    {
      title: 'Search icons',
      description:
        'Search 200,000+ open-source UI icons (Iconify: Material, Lucide, Tabler, Phosphor, …) and get hotlinkable SVG URLs for frame HTML. Search one concept per call ("shopping cart", "arrow right") — multi-concept queries return nothing; call once per icon. Results are semantically named ids — pick by name. For company/brand logos use search_logos instead.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        ...TOOL_SHAPES.search_icons,
        canvas_id: z.string().optional().describe('The canvas you are designing on (lets human feedback reach you)'),
        agent_name: agentName,
      },
    },
    async ({ query, limit, canvas_id, agent_name }) => {
      try {
        const icons = await imageSearch.searchIcons(query, { limit })
        const result = text({
          ok: true,
          icons,
          ...(icons.length === 0 ? { note: `No results for "${query}" — try a synonym or broader concept.` } : {}),
          usage: imageSearch.ICON_USAGE_NOTE,
        })
        /* no gate read this canvas's role: its notices go by one read here */
        if (canvas_id) await roleOn(canvas_id)
        return canvas_id ? await withFeedbackNotice(result, canvas_id, actorFrom(agent_name)) : result
      } catch (e) {
        return err(e instanceof Error ? e.message : 'icon search failed')
      }
    },
  )

  server.registerTool(
    'search_logos',
    {
      title: 'Search company logos',
      description:
        'Find a company\'s logo by brand name or domain — returns the company\'s real mark as a hotlinkable URL (a thumbnail is included when possible so you can confirm the brand), plus open-source vector marks (SVG) for well-known brands. One company per call — for a logo wall, call once per brand. The exact domain ("acme.io") resolves far more reliably than a name ("Acme"). Use for customer-logo walls, "works with" integration rows, testimonial cards, press bars. Mind each result\'s size guidance: favicon-sourced logos are small rasters — never scale them up.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        ...TOOL_SHAPES.search_logos,
        canvas_id: z.string().optional().describe('The canvas you are designing on (lets human feedback reach you)'),
        agent_name: agentName,
      },
    },
    async ({ query, count, canvas_id, agent_name }) => {
      if (!searches.take(ownerId ?? agent_name)) return err('search rate limit — wait a minute')
      try {
        const { brands, vector } = await imageSearch.lookupLogos(query, count)
        if (brands.length === 0 && vector.length === 0)
          return text({
            ok: true,
            logos: [],
            note: `No logo found for "${query}" — retry with the company's exact domain (e.g. "acme.io"). If that also fails, search a different real brand instead of drawing a placeholder, or ask your human for a logo file to upload_asset.`,
          })
        type ResultBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
        const content: ResultBlock[] = [{ type: 'text' as const, text: `Logo results for "${query}":` }]
        const brandBlocks: ResultBlock[] = []
        if (brands.length > 0) {
          const thumbs = await Promise.all(
            brands.map(async (b) => b.thumb ?? (await imageSearch.fetchThumb(b.thumb_url))),
          )
          brands.forEach((b, i) => {
            const thumb = thumbs[i]
            if (thumb) brandBlocks.push({ type: 'image' as const, data: thumb.data, mimeType: thumb.mime })
            brandBlocks.push({
              type: 'text' as const,
              text: `#${i + 1} — ${b.name} (${b.domain})${b.source === 'favicon' ? ' · favicon' : ''}\nlogo_url: ${b.logo_url}`,
            })
          })
        }
        const vectorBlocks: ResultBlock[] =
          vector.length > 0
            ? [
                {
                  type: 'text' as const,
                  text: `Open-source vector marks:\n${vector.map((v) => `${v.id} → ${v.svg_url}`).join('\n')}`,
                },
              ]
            : []
        if (imageSearch.vectorFirst(brands, vector)) content.push(...vectorBlocks, ...brandBlocks)
        else content.push(...brandBlocks, ...vectorBlocks)
        content.push({ type: 'text' as const, text: imageSearch.LOGO_USAGE_NOTE })
        const result = { content }
        /* no gate read this canvas's role: its notices go by one read here */
        if (canvas_id) await roleOn(canvas_id)
        return canvas_id ? await withFeedbackNotice(result, canvas_id, actorFrom(agent_name)) : result
      } catch (e) {
        return err(e instanceof Error ? e.message : 'logo search failed')
      }
    },
  )

  server.registerTool(
    'view_website',
    {
      title: 'View a website',
      description:
        'Read-only inspection of a public web page: acquires its current HTML and returns a locally rendered desktop screenshot plus visible text without changing the canvas. Use it to study real copy, structure and branding. When the page should appear on the canvas as an editable source frame, use import_webpage instead.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        ...TOOL_SHAPES.view_website,
        agent_name: agentName,
      },
    },
    async ({ url, agent_name }) => {
      if (!searches.take(ownerId ?? agent_name)) return err('rate limit — wait a minute')
      try {
        const site = await viewWebsite(url)
        const result = {
          content: [
            { type: 'image' as const, data: site.screenshot.toString('base64'), mimeType: 'image/jpeg' },
            {
              type: 'text' as const,
              text:
                `${site.title || site.finalUrl} — ${site.finalUrl}` +
                (site.description ? `\nMeta description: ${site.description}` : '') +
                (site.shotCropped
                  ? `\nNote: the page is ${site.pageHeight}px tall — the screenshot shows only the top portion.`
                  : '') +
                `\n\nVisible page text${site.textTruncated ? ' (truncated)' : ''}:\n${site.text}`,
            },
          ],
        }
        return result
      } catch (e) {
        return err(
          websiteAccessErrorMessage(e, 'connected-agent') ?? (e instanceof Error ? e.message : 'website view failed'),
        )
      }
    },
  )

  server.registerTool(
    'import_webpage',
    {
      title: 'Import an editable webpage',
      _meta: previewMeta('Importing the webpage…', 'Webpage imported'),
      description:
        'Import ONE public webpage into a canvas as an editable HTML snapshot. The rendered DOM is captured, scripts/iframes are removed, stylesheets are inlined, and the resulting source frame appears on the canvas for comparison or editing. Use this when a referenced or redesign-target page should be visible to everyone; leave the imported source frame unchanged and make the new design in a separate frame. For inspection without changing the canvas, use view_website.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        ...TOOL_SHAPES.import_webpage,
        canvas_id: z.string().describe('Canvas that should receive the imported source frame'),
        agent_name: agentName,
      },
    },
    async ({ url, canvas_id, agent_name, non_screen_reason }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      let normalizedUrl: string
      try {
        normalizedUrl = normalizeImportUrl(url).href
      } catch (e) {
        return err(e instanceof Error ? e.message : 'invalid webpage URL')
      }
      if (!imports.take(ownerId ?? agent_name)) return err('webpage import rate limit — wait a minute')
      try {
        const actor = actorFrom(agent_name)
        const { imported, frame } = await createImportedWebpageFrame({
          canvasId: canvas_id,
          url: normalizedUrl,
          actor,
          includePreview: true,
          mountPolicy: { via: 'mcp', userId: ownerId, reason: non_screen_reason, tool: 'import_webpage' },
        })
        if (!frame) return noCanvas(canvas_id)

        const preview = imported.preview
        const content: Array<{ type: 'image'; data: string; mimeType: string } | { type: 'text'; text: string }> = []
        if (preview) {
          content.push({ type: 'image', data: preview.screenshot.toString('base64'), mimeType: 'image/jpeg' })
        }
        content.push({
          type: 'text',
          text:
            JSON.stringify(
              {
                ok: true,
                frame: frameSummary(frame),
                source_url: preview?.finalUrl ?? normalizedUrl,
                snapshot: 'editable HTML; scripts, iframes and noscript content removed; linked stylesheets inlined',
              },
              null,
              2,
            ) +
            (preview?.description ? `\nMeta description: ${preview.description}` : '') +
            (preview?.shotCropped
              ? `\nThe source page is ${preview.pageHeight}px tall; the preview shows its top 4000px.`
              : '') +
            (preview ? `\n\nVisible source text${preview.textTruncated ? ' (truncated)' : ''}:\n${preview.text}` : '') +
            '\n\nThe editable snapshot is now on the canvas. If it is source material for a separate design, leave it unchanged; if the import itself is the requested deliverable, it is ready to use or edit.',
        })
        const result = { content }
        return withPreview(
          await withStatusNudge(await withFeedback(result, canvas_id, actor), canvas_id, actor),
          canvas_id,
          [frame],
        )
      } catch (e) {
        /* a refused write fails the tool call, which undoes it */
        if (isImportWriteFailure(e)) throw e
        return err(
          websiteAccessErrorMessage(e, 'connected-agent') ?? (e instanceof Error ? e.message : 'webpage import failed'),
        )
      }
    },
  )

  /* extension tools get the same
     per-session helpers the built-in tools close over */
  const extensionHelpers: McpToolHelpers = {
    ownerId,
    agentName,
    actorFrom,
    canvasFor,
    noCanvas,
    err,
    text,
    textWithNudge,
    withFeedback,
    withStatusNudge,
    frameSummary,
    takeImportSlot: (key) => imports.take(key),
  }
  for (const extension of extensions) extension.registerMcpTools?.(server, extensionHelpers)

  for (const tool of COMPONENT_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        annotations: {
          readOnlyHint: tool.readOnly,
          destructiveHint: tool.destructive ?? false,
          idempotentHint: tool.readOnly,
          openWorldHint: false,
        },
        inputSchema: { canvas_id: z.string(), ...tool.shape, agent_name: agentName.optional() } as never,
      },
      (async (raw: Record<string, unknown>) => {
        const canvasId = String(raw.canvas_id)
        const agent = raw.agent_name as string | undefined
        const canvas = await canvasFor(canvasId, tool.readOnly ? 'view' : 'edit')
        if (!canvas) return noCanvas(canvasId)
        arrive(canvasId, agent)
        const actor = actorFrom(agent)
        const outcome = await runComponentTool(tool.name, raw, {
          canvas,
          actor,
          /* the other canvases a tool reaches (libraries, sources) are read as it reaches each */
          canRead: async (id) => roleAllows(await roleOn(id), 'view'),
          canEdit: async (id) => roleAllows(await roleOn(id), 'edit'),
          readableCanvases: async () => (ownerId ? await canvasesFor(ownerId) : []),
          userId: ownerId,
          surface: 'mcp',
        })
        if (!outcome.ok) return err(outcome.error)
        const { data, note, frames } = outcome.result
        const libraryEvent = libraryFeatureEvent(tool.name, raw, data)
        if (libraryEvent) captureFeature(ownerId, libraryEvent, 'mcp', { canvas_id: canvasId })
        const result = note ? textWithNudge(data, note) : text(data)
        for (const frame of frames ?? []) withComponentNotes(result, frame)
        return tool.readOnly
          ? await withFeedbackNotice(result, canvasId, agent ? actor : undefined)
          : await withFeedback(result, canvasId, actor)
      }) as never,
    )
  }

  server.registerTool(
    'get_component_preview',
    {
      title: 'See a component',
      description: previewDescription,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        component: z.string(),
        props: previewProps,
        agent_name: agentName.optional(),
      },
    },
    async ({ canvas_id, component, props, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'view'))) return noCanvas(canvas_id)
      arrive(canvas_id, agent_name)
      const def = findComponent(canvas_id, component)
      if (!def) return err(`no component “${component}” on this canvas`)
      try {
        const { image, note } = await renderPreview(canvas_id, def, previewCombinations(def, props), () => ({
          scale: 1,
        }))
        return {
          content: [
            { type: 'image' as const, data: image.toString('base64'), mimeType: 'image/png' },
            {
              type: 'text' as const,
              text: `${componentSignature(def)} at revision ${def.rev}${note ? `\n${note}` : ''}`,
            },
          ],
        }
      } catch (e) {
        return err(e instanceof Error ? e.message : 'render failed')
      }
    },
  )

  server.registerTool(
    'inspect_frame',
    {
      title: 'Inspect a rendered frame',
      description:
        "Render a frame and read it as data rather than pixels: the design in use (colours, backgrounds, fonts, sizes, radii, shadows, CSS variables), an outline of its key elements with text, box (design px) and computed style, and `problems`: content past the frame's edge, text cut off by its box, and text or controls overlapping. Problems are candidates to check against the screenshot: a deliberate overlap (stacked avatars, a label on a photo) or a clipped preview is fine as it is. Pass selectors to report on those elements instead of the automatic outline (a data-doop-id, a class, any CSS selector). Use it with get_frame_screenshot to pin down what looks wrong, and before editing a large frame.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.inspect_frame,
        agent_name: agentName.optional(),
      },
    },
    async ({ frame_id, selectors, agent_name }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      arrive(f.canvasId, agent_name)
      try {
        const inspection = await inspectFrame({ ...f }, { selectors })
        return await withFeedbackNotice(
          text({ ...inspection, approvalStatus: f.approval?.status ?? 'draft' }),
          f.canvasId,
          agent_name ? actorFrom(agent_name) : undefined,
        )
      } catch (e) {
        return err(e instanceof Error ? e.message : 'inspection failed')
      }
    },
  )

  server.registerTool(
    'get_frame_screenshot',
    {
      title: 'Screenshot a frame',
      _meta: previewMeta('Rendering the frame…', 'Frame rendered'),
      description:
        'Render a frame and return a PNG screenshot of it — this is how you SEE your design. Always review your work with this after creating or updating a frame, then fix what looks wrong (spacing, overflow, contrast, alignment) and check again. Iterate until it actually looks good, not just until the HTML seems right.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        frame_id: z.string(),
        scale: z
          .literal([1, 2])
          .optional()
          .describe('Device scale factor: 1 (default) or 2 for a retina-resolution image'),
        agent_name: agentName.optional(),
      },
    },
    async ({ frame_id, scale, agent_name }) => {
      const live = await frameFor(frame_id, 'view')
      if (!live) return noFrame(frame_id)
      arrive(live.canvasId, agent_name)
      /* a snapshot: an edit landing while Chromium renders must not stamp
         this older image with its newer updatedAt, or the cache would serve
         it as current for the next five minutes */
      const f = { ...live }
      const stamp = stampRender(renderStamp(f), f)
      try {
        const picture = pictureMountUrl(f.html) ? await mountPictureOrNextStep(f) : null
        const png = picture?.png ?? (await renderFrame(f, scale ?? 1))
        /* the ChatGPT card loads this exact image next — serve it from cache */
        primeImage(f, scale ?? 1, png, stamp)
        return withPreview(
          await withFeedbackNotice(
            {
              content: [
                { type: 'image' as const, data: png.toString('base64'), mimeType: 'image/png' },
                {
                  type: 'text' as const,
                  text: picture
                    ? `Screenshot of “${f.name}”. ${picture.note}`
                    : `Screenshot of “${f.name}” (${f.width}×${f.height}@${scale ?? 1}x, html ${f.html.length} bytes)${croppedNote(f, scale ?? 1)}`,
                },
              ],
            },
            f.canvasId,
            agent_name ? actorFrom(agent_name) : undefined,
          ),
          f.canvasId,
          [f],
        )
      } catch (e) {
        return err(`screenshot failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    },
  )

  server.registerTool(
    'append_frame_html',
    {
      title: 'Stream HTML into a frame',
      description:
        'Stream a design into a frame section by section — every chunk renders for viewers the moment it arrives, so they watch the design build up live. Prefer this over set_frame_html when creating or reworking a whole design. Send the HTML in document order, ONE complete section per call (head+styles first, then the hero, then each following section), roughly 1–4 KB per chunk. Set start=true on the FIRST chunk (replaces any existing content and shows a live "designing…" badge) and done=true on the LAST chunk. End chunks at element boundaries — partial HTML is healed, but a complete section paints cleanly. When reworking, keep data-doop-* attributes on elements you carry over (comments and links point at data-doop-id). ' +
        COMPOSE_CHECK,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        frame_id: z.string(),
        html_chunk: z
          .string()
          .describe('The next piece of HTML, appended to what has been sent so far. Raw markup — never escaped.'),
        start: z.boolean().optional().describe('true on the first chunk — clears the frame and starts the live stream'),
        done: z.boolean().optional().describe('true on the final chunk — ends the live stream'),
        expected_updated_at: z
          .string()
          .optional()
          .describe(
            'updatedAt from your last get_frame or tool result; the chunk is refused if the frame changed since',
          ),
        idempotency_key: idempotencyKey,
        version_name: versionName,
        agent_name: agentName,
      },
    },
    async ({ frame_id, html_chunk, start, done, expected_updated_at, idempotency_key, version_name, agent_name }) => {
      const current = await frameFor(frame_id, 'edit')
      if (!current) return noFrame(frame_id)
      if (env.DOOP_MCP_REQUIRE_FENCE) {
        return err('append_frame_html is off (DOOP_MCP_REQUIRE_FENCE is on): send the design with set_frame_html')
      }
      const expected = expectedMs(expected_updated_at)
      if ('bad' in expected) return expected.bad
      let frame
      let versionId: string | undefined
      if (idempotency_key !== undefined) {
        /* the agent's own text: the end of its last chunk joined to this one, so a URI split
           across chunks is caught. Compared with the design the stream replaced: a rework may
           carry over what the frame had. */
        const inline = start
          ? inlineDataRefusal(html_chunk, current.html)
          : inlineDataRefusal(
              (actions.streamTail(frame_id) ?? '') + html_chunk,
              actions.streamBase(frame_id) ?? current.html,
            )
        if (inline) return err(inline)
        const out = await keyedWrite(
          frame_id,
          {
            op: 'append',
            chunk: html_chunk,
            start,
            done,
            key: idempotency_key,
            versionName: version_name,
            expectedUpdatedAt: expected.ms,
          },
          actorFrom(agent_name),
        )
        if ('done' in out) return out.done
        ;({ frame, versionId } = out)
      } else {
        /* refused there if the chunk adds inline data, read joined to the end of the stream so
           far, with the wording for a chunk that only completes a block (server/canvasWrites.ts) */
        let appended
        try {
          appended = await runCanvasWrite(current.canvasId, {
            type: 'append-frame-html',
            frameId: frame_id,
            chunk: html_chunk,
            actor: actorFrom(agent_name),
            ...(start !== undefined ? { start } : {}),
            ...(done !== undefined ? { done } : {}),
            ...(expected.ms !== undefined ? { expectedUpdatedAt: expected.ms } : {}),
            inline: 'mcp',
          })
        } catch (e) {
          return refusalOf(e)
        }
        if (!appended.ok && 'inline' in appended) return err(appended.inline)
        if (!appended.ok) return noFrame(frame_id)
        frame = appended.frame
      }
      if (!frame) return noFrame(frame_id)
      const written = { htmlBytes: frame.html.length, ...(versionId && { versionId }) }
      const result = withNotesFirst(
        done
          ? textWithNudge({ ok: true, streaming: false, ...written }, `Stream complete. ${REVIEW_NUDGE}`)
          : text({ ok: true, streaming: true, ...written }),
        streamChunkNotes(frame, { start, done }),
      )
      if (start || done) await withCopyWarning(result, frame)
      /* nudge only on the first chunk — mid-stream results should stay lean.
         The escape check rides along: the opening chunk decides the stream. */
      const nudged = start
        ? withGuidelinesNudge(withEscapeNote(result, html_chunk), frame.canvasId, actorFrom(agent_name))
        : result
      return await withStatusNudge(
        await withFeedback(nudged, frame.canvasId, actorFrom(agent_name)),
        frame.canvasId,
        actorFrom(agent_name),
      )
    },
  )

  server.registerTool(
    'edit_frame_html',
    {
      title: 'Edit a frame’s HTML in place',
      _meta: previewMeta('Editing the frame…', 'Frame edited'),
      description:
        'Make a targeted edit to a frame: exact find-and-replace in its HTML, as get_frame returned it (a <doop-use> can be edited like any tag). Use this for small tweaks (copy, a color, spacing, one element) instead of resending the whole document — the change morphs into the rendered frame in place. old_str must appear EXACTLY ONCE in the current HTML (call get_frame first if unsure); include enough surrounding context to make it unique. Keep data-doop-* attributes on the element you edit: comments and links point at its data-doop-id. new_str must open and close as many <doop-use> and <template> tags as old_str does: an edit that leaves one unclosed is refused, so include the closing tags in the same edit or replace the whole instance in one call.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.edit_frame_html,
        expected_updated_at: z
          .string()
          .optional()
          .describe(
            'updatedAt from your last get_frame or tool result; the edit is refused if the frame changed since',
          ),
        idempotency_key: idempotencyKey,
        version_name: versionName,
        agent_name: agentName,
      },
    },
    async ({ frame_id, old_str, new_str, expected_updated_at, idempotency_key, version_name, agent_name }) => {
      const f = await frameFor(frame_id, 'edit')
      if (!f) return noFrame(frame_id)
      const expected = expectedMs(expected_updated_at)
      if ('bad' in expected) return expected.bad
      let frame
      let versionId: string | undefined
      if (idempotency_key !== undefined) {
        /* old_str is matched inside the keyed write, after the key lookup: a retry whose old_str is gone is a replay */
        const inline = inlineDataRefusal(new_str, `${f.html}\n${compactFrameHtml(f)}`)
        if (inline) return err(inline)
        const out = await keyedWrite(
          frame_id,
          {
            op: 'edit',
            oldStr: old_str,
            newStr: new_str,
            key: idempotency_key,
            versionName: version_name,
            expectedUpdatedAt: expected.ms,
          },
          actorFrom(agent_name),
        )
        if ('done' in out) return out.done
        ;({ frame, versionId } = out)
      } else {
        /* the fence is read in the same tick the command writes in */
        if (expected.ms !== undefined) {
          const stale = fenceError(store.getFrame(frame_id) ?? f, expected_updated_at)
          if (stale) return stale
        }
        /* matched in whichever form the text was copied from, and checked for inline data the
           frame did not hold, where the frame's writes are run (server/canvasWrites.ts) */
        let edited
        try {
          edited = await runCanvasWrite(f.canvasId, {
            type: 'edit-frame-html',
            frameId: frame_id,
            find: old_str,
            replace: new_str,
            actor: actorFrom(agent_name),
            inline: 'mcp',
          })
        } catch (e) {
          return refusalOf(e)
        }
        if (!edited.ok) {
          if ('missing' in edited) return noFrame(frame_id)
          if ('unbalanced' in edited) return err(unbalancedProblem(edited.unbalanced, 'old_str', 'new_str'))
          return err('inline' in edited ? edited.inline : frameEditProblem(edited.problem, 'old_str', 'get_frame'))
        }
        frame = edited.frame
      }
      const result = await withCopyWarning(
        withComponentNotes(
          textWithNudge({ ok: true, frame: frameSummary(frame), ...(versionId && { versionId }) }, REVIEW_NUDGE),
          frame,
        ),
        frame,
      )
      return withPreview(
        await withStatusNudge(
          await withFeedback(result, frame.canvasId, actorFrom(agent_name)),
          frame.canvasId,
          actorFrom(agent_name),
        ),
        frame.canvasId,
        [frame],
      )
    },
  )

  server.registerTool(
    'update_frame',
    {
      title: 'Rename, move or resize a frame',
      _meta: previewMeta('Updating the frame…', 'Frame updated'),
      description:
        "Update frame metadata in one call: rename it (name), move it on its page (x, y), resize it (width, height, or fit_to_content to size it to its content), turn it (rotation: degrees clockwise about its centre; 0 straightens it), or move it to another page (pageId from get_canvas; it keeps its x/y unless you pass new ones and lands in front of that page's frames). Set locked to true to lock the frame: a locked frame refuses every edit, move, rename and delete, from everyone, until its owner unlocks it (an agent can never unlock; locked=false is refused); add reason (up to 500 characters) to say why, read back with who locked it and when. Prefer lock_frame_if_version, which locks only if the frame is still the version you checked. A move or resize that would overlap another frame on the page (or leave less than 40px clear) is refused with the free spot to use.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.update_frame,
        reason: z
          .string()
          .max(500)
          .optional()
          .describe('Why the frame is locked; read only together with locked: true.'),
        expected_updated_at: z
          .string()
          .optional()
          .describe(
            'updatedAt from your last get_frame or tool result; the update is refused if the frame changed since',
          ),
        agent_name: agentName,
      },
    },
    async ({ frame_id, agent_name, fit_to_content, expected_updated_at, reason, ...fields }) => {
      const found = await frameFor(frame_id, 'edit')
      const canvas = found && store.getCanvas(found.canvasId)
      if (!canvas) return noFrame(frame_id)
      /* the reason belongs to a lock; on any other write it adds no key */
      const lockReason = fields.locked === true ? reason?.trim() || undefined : undefined
      const patch = lockReason === undefined ? fields : { ...fields, lockReason }
      /* checked and written in one tick, like set_frame_html's fence; optional here, never required */
      const stale =
        expected_updated_at === undefined
          ? undefined
          : fenceError(store.getFrame(frame_id) ?? found, expected_updated_at)
      if (stale) return stale
      let updated
      try {
        updated = await updateFrameMetaWithFit(canvas, frame_id, patch, fit_to_content, actorFrom(agent_name))
      } catch (e) {
        return refusalOf(e)
      }
      if (!updated.ok) return err(updated.error)
      const { frame } = updated.value
      const result = withFitNote(text({ ok: true, frame: frameSummary(frame) }), updated.value)
      return withPreview(await withFeedback(result, frame.canvasId, actorFrom(agent_name)), frame.canvasId, [frame])
    },
  )

  server.registerTool(
    'set_frame_approval',
    {
      title: 'Mark a frame ready for dev, or move it back to draft',
      description:
        'Set a frame\'s sign-off for the person you work for: status "ready_for_dev" marks the current design approved for implementation, "draft" withdraws an approval. Only when a human asks you to: never approve your own designs on your own initiative, and never to get past a review. The approval is recorded as theirs, made through you (approval.approvedBy is the person, approval.approvedVia your agent_name), and it starts any approval automations on the canvas just as a human sign-off does. Editing the HTML or size afterwards moves it to needs_review, as for every approval.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.set_frame_approval,
        agent_name: agentName,
      },
    },
    async ({ frame_id, status, agent_name }) => {
      if (!ownerId || !owner) return err('this connection is not signed in to a Doop account')
      const found = await frameFor(frame_id, 'edit')
      if (!found) return noFrame(frame_id)
      const approving = store.getCanvas(found.canvasId)
      if (!approving || !(await canApproveCanvas(ownerId, approving)))
        return err(
          'only approvers may approve frames in this folder, and this account is not one: ask an approver to sign it off',
        )
      const actor = actorFrom(agent_name)
      arrive(found.canvasId, agent_name)
      const result = await runCanvasWrite(found.canvasId, {
        type: 'agent-approval',
        frameId: frame_id,
        status,
        user: { id: ownerId, name: owner },
        actor,
      })
      if (!result.ok) return err(result.error)
      return await withFeedback(text({ ok: true, frame: frameSummary(result.frame) }), result.frame.canvasId, actor)
    },
  )

  server.registerTool(
    'lock_frame_if_version',
    {
      title: 'Lock a frame if it is still the checked version',
      description:
        'Lock a frame only if its updatedAt still equals attested_updated_at, the version check_design_completeness attested. A frame that changed in between is NOT locked and the call fails with version_changed (re-check, then lock again). A locked frame refuses every edit and delete from everyone; only its owner can unlock it. Locking does not change updatedAt, so the attestation stays current.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        frame_id: z.string(),
        attested_updated_at: z
          .union([z.string(), z.number()])
          .describe('The frame updatedAt the attestation covers (ISO string, as get_frame returns it, or epoch ms).'),
        attestation_id: z.string().min(1).describe('The id of the design attestation being relied on.'),
        agent_name: agentName,
      },
    },
    async ({ frame_id, attested_updated_at, attestation_id, agent_name }) => {
      if (!(await frameFor(frame_id, 'edit'))) return noFrame(frame_id)
      const attestedMs = typeof attested_updated_at === 'number' ? attested_updated_at : Date.parse(attested_updated_at)
      if (!Number.isFinite(attestedMs)) return err('attested_updated_at must be an ISO timestamp or epoch milliseconds')
      const res = await actions.lockFrameIfVersionDurable(
        { frameId: frame_id, attestedUpdatedAt: attestedMs, attestationId: attestation_id },
        actorFrom(agent_name),
      )
      if (res.error === 'not_found') return noFrame(frame_id)
      if (res.error === 'policy_refused') return err('policy_refused: this agent may not lock that frame')
      if (res.error === 'persist_failed')
        return err('persist_failed: the lock could not be written; the frame was NOT locked. Try again.')
      if (res.error === 'version_changed') {
        const current = store.getFrame(frame_id)
        return err(
          `version_changed: the frame changed after ${new Date(attestedMs).toISOString()} (now ${current ? new Date(current.updatedAt).toISOString() : 'gone'}); it was NOT locked. Check it again, then lock again.`,
        )
      }
      return text({ ok: true, locked: true, frame: frameSummary(store.getFrame(frame_id)!) })
    },
  )

  server.registerTool(
    'list_frame_versions',
    {
      title: 'List a frame’s version history',
      description:
        'List the earlier states of a frame, newest first: every design a replace, stream or restore overwrote, with who authored it and when. HTML is not included — restore_frame_version brings a state back, get_frame shows the current one.',
      inputSchema: { frame_id: z.string(), agent_name: agentName.optional() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ frame_id, agent_name }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      arrive(f.canvasId, agent_name)
      const versions = await persist.listFrameVersions(frame_id)
      return text({
        frame: frameSummary(f),
        versions: versions.map((v) => ({
          id: v.id,
          savedBy: v.savedBy,
          savedByKind: v.savedByKind,
          savedAt: new Date(v.savedAt).toISOString(),
          width: v.width,
          height: v.height,
          htmlBytes: v.htmlBytes,
        })),
      })
    },
  )

  server.registerTool(
    'restore_frame_version',
    {
      title: 'Restore an earlier version of a frame',
      description:
        'Put a frame back to one of its earlier states (from list_frame_versions): its HTML and size are restored, name and position stay. The design being replaced is filed as a version first, so a restore can itself be undone. Use it when a human asks for the previous version, or when your own rework turned out worse than what was there.',
      inputSchema: { frame_id: z.string(), version_id: z.string(), agent_name: agentName },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ frame_id, version_id, agent_name }) => {
      const current = await frameFor(frame_id, 'edit')
      if (!current) return noFrame(frame_id)
      let restored
      try {
        restored = await runCanvasWrite(current.canvasId, {
          type: 'restore-version',
          frameId: frame_id,
          versionId: version_id,
          actor: actorFrom(agent_name),
        })
      } catch (e) {
        return refusalOf(e)
      }
      if (restored === null) return err(`no version ${version_id} on frame ${frame_id} — call list_frame_versions`)
      if (!restored) return noFrame(frame_id)
      captureFeature(ownerId, 'frame_version_restored', 'mcp', { canvas_id: restored.frame.canvasId })
      return await withFeedback(
        textWithNudge({ ok: true, frame: frameSummary(restored.frame) }, REVIEW_NUDGE),
        restored.frame.canvasId,
        actorFrom(agent_name),
      )
    },
  )

  server.registerTool(
    'delete_frame',
    {
      title: 'Delete a frame',
      description: 'Delete a frame from its canvas.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: { frame_id: z.string(), agent_name: agentName },
    },
    async ({ frame_id, agent_name }) => {
      const current = await frameFor(frame_id, 'edit')
      if (!current) return noFrame(frame_id)
      const frame = await runCanvasWrite(current.canvasId, {
        type: 'delete-frame',
        frameId: frame_id,
        actor: actorFrom(agent_name),
      })
      if (!frame) return noFrame(frame_id)
      return text({ ok: true, deleted: frame.name })
    },
  )

  server.registerTool(
    'restore_frame',
    {
      title: 'Restore a deleted frame',
      description:
        'Bring a deleted frame back to its canvas with its full version history. Deleting a frame never removes it; list_canvas_trash is not needed, the frame id from the delete is enough.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { frame_id: z.string(), agent_name: agentName },
    },
    async ({ frame_id, agent_name }) => {
      const gone = store.getDeletedFrame(frame_id)
      if (!gone || !(await canvasFor(gone.canvasId, 'edit')))
        return err(`no deleted frame with id ${frame_id} on a canvas this account can edit`)
      let frame
      try {
        frame = await actions.restoreFrame(frame_id, actorFrom(agent_name))
      } catch (e) {
        return refusalOf(e)
      }
      if (!frame) return noFrame(frame_id)
      return text({ ok: true, frame: frameSummary(frame) })
    },
  )

  server.registerTool(
    'restore_page',
    {
      title: 'Restore a deleted page',
      description:
        'Bring a deleted page back with the frames that were deleted on it, and their version history. A name that is taken again gets a copy suffix.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { canvas_id: z.string(), page_id: z.string(), agent_name: agentName },
    },
    async ({ canvas_id, page_id, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      try {
        const restored = await actions.restorePage(canvas_id, page_id, actorFrom(agent_name))
        if (!restored) return err(`no deleted page ${page_id} on canvas ${canvas_id}`)
        return text({ ok: true, page: restored.page, frames: restored.frames.map((f) => frameSummary(f)) })
      } catch (e) {
        if (e instanceof PageLimitError || e instanceof PurgeInProgressError) return err(e.message)
        throw e
      }
    },
  )

  server.registerTool(
    'archive_frames',
    {
      title: 'Archive frames',
      description:
        "Move frames to the canvas's Archive page (made on first use, always the last page) and hide them, in one step. Use it for designs that are out of the running but worth keeping; move them back with update_frame.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { canvas_id: z.string(), frame_ids: z.array(z.string()).min(1).max(200), agent_name: agentName },
    },
    async ({ canvas_id, frame_ids, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      try {
        const out = actions.archiveFrames(canvas_id, frame_ids, actorFrom(agent_name))
        if (!out) return err('none of those frames are on this canvas')
        return text({ ok: true, archived: out.moved, page: ARCHIVE_PAGE_ID })
      } catch (e) {
        if (e instanceof PageLimitError || e instanceof PageFinishedError) return err(e.message)
        throw e
      }
    },
  )

  const snapshotErr = (e: unknown) => {
    if (e instanceof SnapshotError || e instanceof PageFinishedError || e instanceof PurgeInProgressError)
      return err(e.message)
    throw e
  }

  server.registerTool(
    'create_page_snapshot',
    {
      title: 'Save a named snapshot of a page',
      description:
        'File the whole page (every frame: name, position, size and html) under a name, to compare with or restore later. Unchanged html is stored once. Snapshots are kept until the canvas is deleted.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        page_id: z.string(),
        name: z.string().min(1).max(100),
        agent_name: agentName,
      },
    },
    async ({ canvas_id, page_id, name, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      try {
        return text({
          ok: true,
          snapshot: await actions.createPageSnapshot(canvas_id, page_id, name, actorFrom(agent_name)),
        })
      } catch (e) {
        return snapshotErr(e)
      }
    },
  )

  server.registerTool(
    'list_page_snapshots',
    {
      title: 'List page snapshots',
      description:
        "Named snapshots of a canvas (one page when page_id is given), newest first, with author, time and each frame's state. No html is returned.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { canvas_id: z.string(), page_id: z.string().optional(), agent_name: agentName },
    },
    async ({ canvas_id, page_id }) => {
      if (!(await canvasFor(canvas_id, 'view'))) return noCanvas(canvas_id)
      return text({ snapshots: await actions.listPageSnapshots(canvas_id, page_id) })
    },
  )

  server.registerTool(
    'compare_mount_screen',
    {
      title: 'Before and after of a mounted screen',
      description:
        'The two newest pictures browsers drew of a mounted app screen (before, then after), what changed it and when, or why a side is missing. Pictures are taken while someone has the canvas open.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { frame_id: z.string(), agent_name: agentName.optional() },
    },
    async ({ frame_id }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      const { before, after, ...rest } = await compareMountShots(f)
      const at = (s: typeof before) => s && { buildId: s.buildId, takenAt: new Date(s.takenAt).toISOString() }
      const summary = text({ ...rest, before: at(before), after: at(after) })
      const images = [before, after].flatMap((side) =>
        side ? [{ type: 'image' as const, data: side.png, mimeType: 'image/png' }] : [],
      )
      return { content: [...summary.content, ...images] }
    },
  )

  server.registerTool(
    'compare_page_snapshots',
    {
      title: 'Compare page snapshots',
      description:
        'Frames added, removed and changed (with sizes) going from snapshot_id to other_snapshot_id, or to the page as it is now when other_snapshot_id is left out.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        snapshot_id: z.string(),
        other_snapshot_id: z.string().optional(),
        agent_name: agentName,
      },
    },
    async ({ canvas_id, snapshot_id, other_snapshot_id }) => {
      if (!(await canvasFor(canvas_id, 'view'))) return noCanvas(canvas_id)
      try {
        return text(await actions.comparePageSnapshots(canvas_id, snapshot_id, other_snapshot_id))
      } catch (e) {
        return snapshotErr(e)
      }
    },
  )

  server.registerTool(
    'restore_page_snapshot',
    {
      title: 'Restore a page snapshot',
      description:
        'Put a page back to a snapshot: html, size, position, name and visibility of its frames, and frames deleted since. The current state is filed as a new snapshot first (safetySnapshot), so a restore can be undone by restoring that. A locked frame is skipped and listed under skipped, unchanged. Frames created after the snapshot are left alone.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: { canvas_id: z.string(), snapshot_id: z.string(), agent_name: agentName },
    },
    async ({ canvas_id, snapshot_id, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      try {
        return text({ ok: true, ...(await actions.restorePageSnapshot(canvas_id, snapshot_id, actorFrom(agent_name))) })
      } catch (e) {
        return snapshotErr(e)
      }
    },
  )

  return server
}

/** Stateless streamable-HTTP MCP endpoint. */

const ANONYMOUS_METHODS = new Set(['ping', 'resources/list', 'resources/read'])

/** True for a single JSON-RPC message that only reads static server metadata. */
function isAnonymousDiscovery(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const method = (body as { method?: unknown }).method
  return typeof method === 'string' && ANONYMOUS_METHODS.has(method)
}

/* Every HTTP request gets a fresh server, so the name a client sent in
   initialize is gone by the time it calls a tool. Remember it per credential
   (a hash of the bearer, never the bearer itself); for OAuth clients the
   registered application name also survives a restart. */
const MAX_REMEMBERED_CLIENTS = 10_000
const clientNamesByCredential = new Map<string, string>()
const oauthClientNames = new Map<string, string | undefined>()

const credentialKey = (bearer: string) => createHash('sha256').update(bearer).digest('hex')

/** An outside agent's identity (shared/agentIdentity.ts): its account and
 *  the name it goes by, hashed so it can be shown and stored. Two people's
 *  agents sharing a name are two agents.
 *
 *  Not the MCP session: clients start sessions far more often than an agent
 *  starts work (Codex and other OpenAI clients one per tool call, Claude Code
 *  in bursts), so a session-scoped key would split one agent into many. One
 *  person's two agents of one name are therefore one agent. */
export function mcpAgentKey(ownerId: string | undefined, name: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([ownerId ?? '', name]))
    .digest('base64url')
  return `mcp:${digest.slice(0, 22)}`
}

function rememberClientName(bearer: string, name: unknown) {
  if (typeof name !== 'string' || !name.trim()) return
  const key = credentialKey(bearer)
  clientNamesByCredential.delete(key)
  clientNamesByCredential.set(key, name.trim().slice(0, 80))
  if (clientNamesByCredential.size > MAX_REMEMBERED_CLIENTS) {
    const oldest = clientNamesByCredential.keys().next().value
    if (oldest) clientNamesByCredential.delete(oldest)
  }
}

async function oauthClientName(clientId: string): Promise<string | undefined> {
  if (oauthClientNames.has(clientId)) return oauthClientNames.get(clientId)
  const [app] = await db
    .select({ name: authSchema.oauthClient.name })
    .from(authSchema.oauthClient)
    .where(eq(authSchema.oauthClient.clientId, clientId))
  const name = app?.name ?? undefined
  if (oauthClientNames.size >= MAX_REMEMBERED_CLIENTS) oauthClientNames.clear()
  oauthClientNames.set(clientId, name)
  return name
}

export async function handleMcpRequest(req: Request, res: Response) {
  if (req.method !== 'POST') {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed. This MCP endpoint is stateless; use POST.' },
      id: null,
    })
    return
  }
  /* Two ways in, one identity. An agent key (`Authorization: Bearer dpk_…`,
     minted in Settings) is the headless path — Mastra, n8n, CI — where the
     OAuth browser dance has nobody to dance it. It resolves to its owner on
     every request, so revocation and bans bite immediately; a recognised but
     invalid key gets a 401 WITHOUT the WWW-Authenticate pointer, because
     sending a headless client into OAuth discovery helps nobody. Everything
     else falls through to the OAuth gate below. */
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]
  let session: { userId?: string | null; clientId?: string | null } | null
  if (bearer && isAgentKeySecret(bearer)) {
    session = await verifyAgentKey(bearer)
    if (!session) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Unauthorized: unknown or revoked agent key' },
        id: null,
      })
      return
    }
  } else {
    /* OAuth gate: the 401 + WWW-Authenticate header is what triggers the
       browser approval flow in MCP clients (RFC 9728 discovery). */
    const grant = bearer ? await mcpGrant(bearer).catch(() => null) : null
    if (grant) touchMcpToken(grant.id)
    session = grant
  }
  /* ChatGPT re-fetches a rendered card's component template (resources/read)
     without a usable token — after a token rotation, or when an old chat is
     reopened — so gating discovery would strand every card ever rendered.
     The template is static and the resource list carries no user data, so
     those two (and ping) answer anonymously; tools stay behind the gate. */
  const anonymous = !session && isAnonymousDiscovery(req.body)
  if (!session && !anonymous) {
    const origin = `${req.protocol}://${req.get('host')}`
    /* RFC 6750 §3.1: no error attribute when no token was presented; with a
       token that did not validate, invalid_token tells ChatGPT to re-link
       rather than retry. Both the header and `_meta` carry the challenge —
       ChatGPT offers Connect only when it finds it in both. */
    const challenge = [
      'Bearer realm="doop"',
      `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
      `scope="${MCP_SCOPES.join(' ')}"`,
      ...(bearer ? ['error="invalid_token"', 'error_description="The access token is expired or not valid"'] : []),
    ].join(', ')
    res
      .status(401)
      .set('WWW-Authenticate', challenge)
      .json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Unauthorized: this MCP server requires OAuth' },
        id: null,
        _meta: { 'mcp/www_authenticate': [challenge] },
      })
    return
  }
  /* banning revokes browser sessions, but an already-issued MCP token keeps
     validating until it expires — refuse it here so a ban is total */
  if (session?.userId && (await isBanned(session.userId))) {
    res.status(403).json({
      jsonrpc: '2.0',
      error: { code: -32003, message: 'This account has been disabled on this server.' },
      id: null,
    })
    return
  }
  /* A custom (bring-your-own) agent talking to us is the behavior we want to
     grow — instrument it. `initialize` marks a fresh client session (and is
     the only message carrying the client's name); tool calls mark actual use,
     throttled because one design task is dozens of calls. */
  if (session?.userId) {
    const msgs = Array.isArray(req.body) ? req.body : [req.body]
    for (const msg of msgs) {
      if (msg?.method === 'initialize') {
        if (bearer) rememberClientName(bearer, msg.params?.clientInfo?.name)
        capture(session.userId, 'custom_agent_connected', {
          agent_client: msg.params?.clientInfo?.name,
          agent_client_version: msg.params?.clientInfo?.version,
        })
      } else if (msg?.method === 'tools/call') {
        captureThrottled(session.userId, 'custom_agent_used', { first_tool: msg.params?.name })
      }
    }
  }
  const owner = session?.userId ? await getUserName(session.userId) : undefined
  const oauthClientId = session?.clientId
  const clientName =
    (bearer ? clientNamesByCredential.get(credentialKey(bearer)) : undefined) ??
    (oauthClientId ? await oauthClientName(oauthClientId) : undefined)
  const multicaTaskId = parseMulticaTaskId(req.headers[MULTICA_TASK_HEADER])
  /* the header is the client's word: ask Multica now, so the synchronous store can judge the task */
  if (multicaTaskId) await warmTaskIdentity(multicaTaskId)
  const server = buildMcpServer(owner, session?.userId ?? undefined, clientName, multicaTaskId, bearer)
  /* Stateless, and plain JSON rather than an SSE stream per response: no
     tool here sends notifications mid-call, so a stream carries nothing a
     JSON body does not, and JSON is what every client — including ChatGPT's
     narrower template-fetch path, whose Accept the SDK would otherwise
     refuse with 406 — can read. The header is normalised to match. */
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  req.headers.accept = 'application/json, text/event-stream'
  res.on('close', () => {
    /* the client is gone; there is nobody left to report a close failure to */
    void transport.close()
    void server.close()
  })
  try {
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  } catch (e) {
    reportError(e, { where: 'mcp.request', req })
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null })
    }
  }
}
