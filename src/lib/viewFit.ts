/* Fitting world boxes into the part of the stage nothing covers. The stage
   spans the whole window, but the top bar and the floating panels sit over
   its edges; a fit measured against the full stage centres the selection
   under them. The insets say how far in from each edge the open canvas
   begins. */

export interface StageInsets {
  top: number
  right: number
  bottom: number
  left: number
}

export const NO_INSETS: StageInsets = { top: 0, right: 0, bottom: 0, left: 0 }

export interface WorldBox {
  x: number
  y: number
  width: number
  height: number
}

/** the room the fitted box keeps from the visible area's edges, in screen px */
export const FIT_PAD = 80

/** the room left between two insets along one axis: where it starts and how
 *  long it is. A window too narrow for the panels falls back to the whole
 *  axis rather than fitting into nothing. */
function span(size: number, start: number, end: number): { from: number; length: number } {
  const length = size - start - end
  return length > FIT_PAD * 2 ? { from: start, length } : { from: 0, length: size }
}

/** the camera that fits `box` into the stage's uncovered area, centred there,
 *  with its zoom clamped to `limits` */
export function fitBox(
  box: WorldBox,
  stage: { width: number; height: number },
  insets: StageInsets,
  limits: { min: number; max: number },
): { x: number; y: number; zoom: number } {
  const across = span(stage.width, insets.left, insets.right)
  const down = span(stage.height, insets.top, insets.bottom)
  const fits = Math.min(
    (across.length - FIT_PAD * 2) / Math.max(1, box.width),
    (down.length - FIT_PAD * 2) / Math.max(1, box.height),
  )
  const zoom = Math.min(limits.max, Math.max(limits.min, fits))
  return {
    x: across.from + (across.length - box.width * zoom) / 2 - box.x * zoom,
    y: down.from + (down.length - box.height * zoom) / 2 - box.y * zoom,
    zoom,
  }
}

/** the share of the open height a focused frame fills (Option A) */
export const FOCUS_HEIGHT_RATIO = 0.78

/** the deepest zoom a focus goes in to, so a tiny frame is not blown up past reading */
export const FOCUS_MAX_ZOOM = 4

/** the camera that focuses a frame: it fills FOCUS_HEIGHT_RATIO of the open height, never overflows the open
 *  width, and sits centred in the area the panels leave open */
export function focusBox(
  box: WorldBox,
  stage: { width: number; height: number },
  insets: StageInsets,
  limits: { min: number; max: number },
): { x: number; y: number; zoom: number } {
  const across = span(stage.width, insets.left, insets.right)
  const down = span(stage.height, insets.top, insets.bottom)
  const wanted = Math.min(
    (down.length * FOCUS_HEIGHT_RATIO) / Math.max(1, box.height),
    (across.length - FIT_PAD * 2) / Math.max(1, box.width),
  )
  const zoom = Math.min(limits.max, FOCUS_MAX_ZOOM, Math.max(limits.min, wanted))
  return {
    x: across.from + (across.length - box.width * zoom) / 2 - box.x * zoom,
    y: down.from + (down.length - box.height * zoom) / 2 - box.y * zoom,
    zoom,
  }
}

/** a critically damped spring's settle, 0 to 1 with no overshoot, rescaled so t = 1 lands exactly on 1 */
export function springEase(t: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  const w = 9
  const raw = (x: number) => 1 - (1 + w * x) * Math.exp(-w * x)
  return raw(t) / raw(1)
}

/** For a long column, fit the width and show the start instead of shrinking
 * the whole page into an overview. Compact pages still use the normal fit. */
export function fitColumnStart(
  box: WorldBox,
  stage: { width: number; height: number },
  insets: StageInsets,
  limits: { min: number; max: number },
) {
  const across = span(stage.width, insets.left, insets.right)
  const down = span(stage.height, insets.top, insets.bottom)
  const zoom = Math.min(limits.max, Math.max(limits.min, (across.length - FIT_PAD * 2) / Math.max(1, box.width)))
  if (box.height * zoom <= down.length * 2) return null
  return {
    x: across.from + (across.length - box.width * zoom) / 2 - box.x * zoom,
    y: down.from + Math.min(FIT_PAD, down.length / 4) - box.y * zoom,
    zoom,
  }
}
