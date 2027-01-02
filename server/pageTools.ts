import { normalizeRotation } from '../shared/frameRotation.ts'
import * as actions from './actions.ts'
import { PageLimitError } from './store.ts'
import {
  canvasPages,
  changesFinished,
  dropsLedger,
  finishedKept,
  framePageId,
  LEDGER_KEPT,
  pageFrames,
  samePages,
} from '../shared/pages.ts'
import { conflicts, freeSpot, visibleBox, FRAME_GAP } from './frameLayout.ts'
import type { Actor, Canvas, CanvasPageInfo, Frame } from '../shared/types.ts'

/**
 * The page tools every agent gets, whether it connects over MCP
 * (server/mcp.ts) or runs in the server (server/resident.ts): one set of
 * checks for adding a page, saving the page list and moving a frame, so the
 * two surfaces cannot drift apart.
 */

export type PageToolResult<T> = { ok: true; value: T } | { ok: false; error: string }

export type FrameMetaPatch = Partial<
  Pick<Frame, 'name' | 'pageId' | 'x' | 'y' | 'width' | 'height' | 'locked' | 'lockReason' | 'rotation'>
>

/** The canvas's pages as a tool reports them: id and name, in order. */
export function pageList(canvas: Canvas): CanvasPageInfo[] {
  return canvasPages(canvas).map(({ id, name }) => ({ id, name }))
}

function pageListText(canvas: Canvas): string {
  return pageList(canvas)
    .map((page) => `${page.id} ("${page.name}")`)
    .join(', ')
}

/** Add an empty page at the end of the canvas. */
export function addPage(
  canvasId: string,
  name: string,
  actor: Actor,
): PageToolResult<{ page: CanvasPageInfo; pages: CanvasPageInfo[] }> {
  try {
    const created = actions.createCanvasPage(canvasId, name, actor)
    return created ? { ok: true, value: created } : { ok: false, error: 'canvas not found' }
  } catch (e) {
    if (e instanceof PageLimitError) return { ok: false, error: e.message }
    throw e
  }
}

/** Rename, reorder or delete pages by saving the whole ordered list. Refused when
 *  `expected` is not the list as it stands (a collaborator changed it since it
 *  was read) or when a dropped page still holds frames. */
export function savePages(
  canvas: Canvas,
  expected: unknown,
  pages: CanvasPageInfo[],
  actor: Actor,
): PageToolResult<CanvasPageInfo[]> {
  if (!samePages(expected, canvasPages(canvas)))
    return { ok: false, error: `Pages changed. The pages are now: ${pageListText(canvas)}. Retry with that list.` }
  if (new Set(pages.map((p) => p.id)).size !== pages.length) return { ok: false, error: 'Page IDs must be unique' }
  if (dropsLedger(canvasPages(canvas), pages)) return { ok: false, error: LEDGER_KEPT }
  const finished = changesFinished(canvasPages(canvas), pages)
  if (finished) return { ok: false, error: `page_finished: ${finishedKept(finished)}` }
  const stranded = canvas.frames.find((f) => !pages.some((p) => p.id === framePageId(canvas, f)))
  if (stranded)
    return {
      ok: false,
      error: `Move frames before deleting their page: "${stranded.name}" (${stranded.id}) is still on it — move it with update_frame's pageId`,
    }
  return { ok: true, value: actions.setCanvasPages(canvas.id, pages, actor) }
}

/** CHE-6119: why a move or resize that puts the frame on another frame is refused (undefined = fine). */
function overlapRefusal(canvas: Canvas, frame: Frame, patch: FrameMetaPatch): string | undefined {
  /* rotation counts: `normalizeRotation` leaves the key present but undefined for a straightened frame */
  if (!(['x', 'y', 'width', 'height', 'pageId', 'rotation'] as const).some((k) => k in patch)) return undefined
  const pageId = patch.pageId ?? framePageId(canvas, frame)
  const box = {
    x: patch.x ?? frame.x,
    y: patch.y ?? frame.y,
    width: patch.width ?? frame.width,
    height: patch.height ?? frame.height,
  }
  const shown = visibleBox({ ...box, rotation: 'rotation' in patch ? patch.rotation : frame.rotation })
  const others = pageFrames(canvas, pageId)
  const hit = conflicts(shown, others, frame.id)
  if (!hit.length) return undefined
  const spot = freeSpot(others.filter((f) => f.id !== frame.id))
  return `frames may not overlap or sit closer than ${FRAME_GAP}px: this ${Math.round(shown.width)}x${Math.round(shown.height)} box at ${Math.round(shown.x)},${Math.round(shown.y)} hits ${hit.map((f) => `${f.id} “${f.name}”`).join(', ')}. Free space: x ${spot.x}, y ${spot.y}.`
}

/** A frame metadata patch as the store takes it: unset fields dropped, the
 *  page checked against the canvas and the rotation normalised. Empty is
 *  refused unless `allowEmpty` (a fit adds the height afterwards). */
export function checkFrameMeta(
  canvas: Canvas,
  patch: FrameMetaPatch,
  { allowEmpty = false } = {},
): PageToolResult<FrameMetaPatch> {
  const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as FrameMetaPatch
  if (!allowEmpty && !Object.keys(clean).length) return { ok: false, error: 'nothing to update' }
  if (clean.pageId !== undefined && !canvasPages(canvas).some((p) => p.id === clean.pageId))
    return { ok: false, error: frameMetaError({ unknownPage: clean.pageId }, canvas) }
  if (clean.rotation !== undefined) {
    if (!Number.isFinite(clean.rotation)) return { ok: false, error: 'rotation must be a finite number of degrees' }
    clean.rotation = normalizeRotation(clean.rotation)
  }
  return { ok: true, value: clean }
}

/** Rename, move, resize or (un)lock a frame, or move it to another page. Agents may not leave it on another frame. */
export function updateFrameMeta(
  canvas: Canvas,
  frameId: string,
  patch: FrameMetaPatch,
  actor: Actor,
  replacementHtml?: string,
): PageToolResult<Frame> {
  const checked = checkFrameMeta(canvas, patch)
  if (!checked.ok) return checked
  const current = actor.kind === 'agent' && canvas.frames.find((f) => f.id === frameId)
  const blocked = current && overlapRefusal(canvas, current, checked.value)
  if (blocked) return { ok: false, error: blocked }
  const frame =
    replacementHtml === undefined
      ? actions.updateFrame(frameId, checked.value, actor)
      : actions.updateFrame(frameId, { ...checked.value, html: replacementHtml }, actor, { replace: true })
  return frame ? { ok: true, value: frame } : { ok: false, error: `frame ${frameId} not found` }
}

/** A refused metadata patch in the words the tools answer it with. */
export function frameMetaError(refusal: { unknownPage: string }, canvas: Canvas): string {
  return `no page ${refusal.unknownPage} on this canvas — the pages are: ${pageListText(canvas)}`
}
