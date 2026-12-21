/* Where a zoom pivots. Zoom by the pill's menu, a preset, a typed level or
   ⌘+ / ⌘− pivots on the centre of the selection (the view centre with nothing
   selected), so the frame being worked on stays in view at 400%+ instead of
   sliding off the stage. ⌃-wheel and pinch pivot on the pointer. Points here
   are stage px (the stage's top-left is 0, 0). */

import type { Camera, ZoomLimits } from './zoomTool'
import type { WorldBox } from './viewFit'

/** the stage px the menu zoom pivots on: the selection's centre where it now
 *  sits, or the view centre with nothing selected. The centre is kept even when
 *  it is off the stage: a selection only partly in view stays partly in view,
 *  where a fall-back to the view centre could push all of it out. */
export function menuZoomPivot(
  vp: Camera,
  selection: WorldBox | null,
  stage: { width: number; height: number },
): { x: number; y: number } {
  if (!selection) return { x: stage.width / 2, y: stage.height / 2 }
  return {
    x: vp.x + (selection.x + selection.width / 2) * vp.zoom,
    y: vp.y + (selection.y + selection.height / 2) * vp.zoom,
  }
}

/** the camera at the absolute `zoom` (clamped), the world point under `pivot` staying put */
export function zoomOnPivot(vp: Camera, pivot: { x: number; y: number }, zoom: number, limits: ZoomLimits): Camera {
  const next = Math.min(limits.max, Math.max(limits.min, zoom))
  const scale = next / vp.zoom
  return { x: pivot.x - (pivot.x - vp.x) * scale, y: pivot.y - (pivot.y - vp.y) * scale, zoom: next }
}

/** the camera after a wheel / pinch `delta` (the summed deltaY), the world
 *  point under the pointer staying put. exp(-delta / 100) is the browser's own
 *  pinch↔wheel mapping, so the zoom tracks the finger spread 1:1. */
export function wheelZoom(vp: Camera, pointer: { x: number; y: number }, delta: number, limits: ZoomLimits): Camera {
  return zoomOnPivot(vp, pointer, vp.zoom * Math.exp(-delta * 0.01), limits)
}
