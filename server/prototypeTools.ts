import { canvasLink } from './links.ts'
import { MAX_CANVAS_OVERVIEW_BYTES } from './canvasOverview.ts'
import * as actions from './actions.ts'
import { NO_OPEN_PAGE } from './store.ts'
import { PageFinishedError } from './pageState.ts'
import { canvasPages, defaultWritePageId, framePageId } from '../shared/pages.ts'
import {
  actionString,
  flowStartFrame,
  overlayValues,
  prototypeLinks,
  targetsFrame,
  triggerString,
} from '../shared/prototype.ts'
import type { Actor, Canvas, CanvasPageInfo } from '../shared/types.ts'

/**
 * The prototype tools every agent gets, whether it connects over MCP
 * (server/mcp.ts) or runs in the server (server/resident.ts): one reading of
 * the wiring and one way to move a page's flow start, so the two surfaces
 * cannot drift apart. Spec: .context/specs/prototyping.md.
 */

export function prototypeUrl(canvasId: string): string {
  return `${canvasLink(canvasId)}/proto`
}

/** Each page's flow start and every interaction, flagging targets that are not on the canvas. */
export function prototypeReport(canvas: Canvas, offset?: number) {
  const names = new Map(canvas.frames.map((f) => [f.id, f.name]))
  const report = {
    prototype_url: prototypeUrl(canvas.id),
    pages: canvasPages(canvas).map((page) => {
      const start = flowStartFrame(canvas, page.id)
      return {
        id: page.id,
        name: page.name,
        startFrameId: start?.id ?? null,
        startIsExplicit: !!page.startFrameId && page.startFrameId === start?.id,
      }
    }),
    interactions: prototypeLinks(canvas).map((link) => ({
      frameId: link.fromFrameId,
      frameName: names.get(link.fromFrameId),
      element: link.element,
      on: triggerString(link.interaction),
      action: actionString(link.interaction),
      ...(targetsFrame(link.interaction) ? { targetName: names.get(link.interaction.target) ?? null } : {}),
      transition: link.interaction.transition,
      duration: link.interaction.duration,
      /* an overlay's settings that differ from the defaults, as its attributes say them */
      ...(Object.keys(overlayValues(link.interaction)).length ? { overlay: overlayValues(link.interaction) } : {}),
      ...(link.problem ? { problem: link.problem } : {}),
    })),
  }
  if (offset === undefined) return { ok: true as const, data: report }

  const { interactions, ...summary } = report
  const batch: typeof interactions = []
  let bytes = Buffer.byteLength(JSON.stringify({ ...summary, interactions: batch, nextOffset: interactions.length }))
  for (const interaction of interactions.slice(offset)) {
    bytes += Buffer.byteLength(JSON.stringify(interaction)) + 1
    if (bytes > MAX_CANVAS_OVERVIEW_BYTES) break
    batch.push(interaction)
  }
  const nextOffset = offset + batch.length
  const data = JSON.stringify({
    ...summary,
    interactions: batch,
    ...(nextOffset < interactions.length ? { nextOffset } : {}),
  })
  if (Buffer.byteLength(data) > MAX_CANVAS_OVERVIEW_BYTES || (!batch.length && offset < interactions.length))
    return {
      ok: false as const,
      error: 'A prototype batch exceeds 64 KiB. Use get_canvas for page details or get_frame to inspect the wiring.',
    }
  return { ok: true as const, data }
}

export type FlowStartResult = { ok: true; pages: CanvasPageInfo[] } | { ok: false; error: string }

/**
 * Point a page's flow at a frame, or clear it with null. The page defaults to
 * the frame's own page (the first page when clearing); a frame on another
 * page, or one that does not exist, is refused.
 */
export function setPrototypeStart(
  canvas: Canvas,
  pageId: string | undefined,
  frameId: string | null,
  actor: Actor,
): FlowStartResult {
  const frame = frameId ? canvas.frames.find((f) => f.id === frameId) : undefined
  if (frameId && !frame)
    return { ok: false, error: `no frame ${frameId} on canvas ${canvas.id} — use a frame id from the canvas` }
  const pages = canvasPages(canvas)
  const page = pageId ?? (frame ? framePageId(canvas, frame) : defaultWritePageId(canvas))
  if (!page) return { ok: false, error: NO_OPEN_PAGE }
  if (!pages.some((p) => p.id === page)) return { ok: false, error: `no page ${page} on canvas ${canvas.id}` }
  if (frame && framePageId(canvas, frame) !== page)
    return { ok: false, error: 'the start frame must be on the same page' }
  let saved
  try {
    saved = actions.setFlowStart(canvas.id, page, frame?.id ?? null, actor)
  } catch (e) {
    /* a Finished page keeps its flow start */
    if (e instanceof PageFinishedError) return { ok: false, error: e.message }
    throw e
  }
  if (!saved) return { ok: false, error: `canvas ${canvas.id} not found` }
  return { ok: true, pages: saved }
}
