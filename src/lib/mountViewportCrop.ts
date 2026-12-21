/* Live client crop of a mounted frame (doop-mount/v1 `host:setViewportCrop`).
   Above 100% the mount is asked to draw only the part of the frame on screen, plus some overhang for panning,
   at a scale that is never below the camera's zoom (up to 16), so the picture stays sharp and keeps playing.
   The numbers here are the host's side of that contract: the rect is in the frame's own design px on a 4 dp
   grid, inside the frame, and `baseWidth`/`baseHeight` say which frame size the rect refers to. */

import type { MountViewportCrop } from './neutralMountBridge'

/** At or below this zoom the frame is drawn whole and no crop is sent. */
export const CROP_FROM_ZOOM = 1.001
export const CROP_MAX_SCALE = 16
/** Pan overhang on every side, as a share of the visible part: below 4x, and from 4x. */
const OVERHANG_LOW = 0.12
const OVERHANG_HIGH = 0.08
const OVERHANG_HIGH_FROM_ZOOM = 4
/** The scale steps in 1/20, so a pinch does not ask the mount for a new size at every pixel. */
const SCALE_STEPS_PER_UNIT = 20
/** Per-axis backing-store cap in device px: follows the stage size, within these bounds. */
const CAP_MIN_PX = 3840
const CAP_MAX_PX = 8192
const CAP_STAGE_FACTOR = 1.3
/** Float noise guard for the grid and the scale step. */
const NOISE = 1e-9
/** Crop edges sit on multiples of this many design px (dp), rounded outward. */
const EDGE_GRID_DP = 4
/** The soft scale is cut to this precision, never rounded up. */
const SCALE_PRECISION = 1e4

export interface MountCropInput {
  /** the frame's box in canvas design px */
  frameRect: { x: number; y: number; width: number; height: number }
  /** the camera: screen = canvas * zoom + (x, y) */
  viewport: { x: number; y: number; zoom: number }
  /** the visible stage, in CSS px from its own top-left */
  stage: { width: number; height: number }
  /** device pixels per CSS px (default 1) */
  dpr?: number
}

/** A crop to send, plus whether its scale had to drop below the zoom to fit the cap. */
export type MountCropResult = MountViewportCrop & {
  baseWidth: number
  baseHeight: number
  /** true when the scale is below the camera zoom because the visible part alone exceeds the cap */
  soft: boolean
}

const finite = (...values: number[]) => values.every((v) => Number.isFinite(v))
const floorGrid = (v: number) => Math.floor(v / EDGE_GRID_DP + NOISE) * EDGE_GRID_DP
const ceilGrid = (v: number) => Math.ceil(v / EDGE_GRID_DP - NOISE) * EDGE_GRID_DP

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** The per-axis cap in device px for a stage. */
export function mountCropCapPx(stage: { width: number; height: number }, dpr: number): number {
  const wanted = Math.ceil(Math.max(stage.width, stage.height) * dpr * CAP_STAGE_FACTOR)
  return Math.min(CAP_MAX_PX, Math.max(CAP_MIN_PX, wanted))
}

/**
 * The mount's window (iframe) size in CSS px for as long as a crop is live on this stage (RC-249). A Compose mount
 * rebuilds its GPU context on every canvas resize (each shader compiled again: about a second in software GL, all on
 * the page's main thread), and its canvas follows its window, so a window sized to each crop stalled every zoom step
 * and every pan crop clipped by the frame's edge. Every crop `computeMountViewportCrop` can ask for on this stage fits
 * in this size: the visible part is at most the stage over the zoom, the overhang adds 2 x 12% of it, the grid up to
 * 2 x 4 dp, and the scale is at most one step (1/20) above the zoom, up to 16. The mount draws the crop at the window's
 * top left, and the wrapper clips the rest.
 */
export function mountCropWindowSize(
  stage: { width: number; height: number },
  dpr = 1,
): { width: number; height: number } {
  const capCss = mountCropCapPx(stage, dpr) / dpr
  const reach = (1 + 2 * OVERHANG_LOW) * (1 + 1 / (SCALE_STEPS_PER_UNIT * CROP_FROM_ZOOM))
  const axis = (side: number) =>
    Math.min(Math.ceil(capCss), Math.ceil(side * reach + 2 * EDGE_GRID_DP * CROP_MAX_SCALE))
  return { width: axis(stage.width), height: axis(stage.height) }
}

/**
 * The crop a clear goes out from (RC-249 review): the whole frame at 1x, so the mount's canvas takes the frame's size
 * (one resize) while it still draws a crop, which lands in place on any canvas. A mount may draw the clear on its old
 * canvas before resizing it (RC-52 P1), and a clear drawn on a canvas of any other size is stretched over it.
 */
export function mountReleaseCrop(base: { width: number; height: number }): MountViewportCrop {
  return {
    x: 0,
    y: 0,
    width: base.width,
    height: base.height,
    scale: 1,
    baseWidth: base.width,
    baseHeight: base.height,
  }
}

export function isMountReleaseCrop(crop: MountViewportCrop | null): boolean {
  return Boolean(
    crop &&
    crop.x === 0 &&
    crop.y === 0 &&
    crop.scale === 1 &&
    crop.baseWidth !== undefined &&
    crop.width === crop.baseWidth &&
    crop.height === crop.baseHeight,
  )
}

/** The part of the stage the frame covers, in frame px; null when the frame is not zoomed, off stage or unreadable. */
export function mountVisiblePart({ frameRect, viewport, stage, dpr = 1 }: MountCropInput): Rect | null {
  const { x: fx, y: fy, width: fw, height: fh } = frameRect
  const { x: vx, y: vy, zoom } = viewport
  if (!finite(fx, fy, fw, fh, vx, vy, zoom, stage.width, stage.height, dpr)) return null
  if (zoom <= CROP_FROM_ZOOM || fw <= 0 || fh <= 0 || stage.width <= 0 || stage.height <= 0 || dpr <= 0) return null
  const x0 = Math.max(0, (0 - (fx * zoom + vx)) / zoom)
  const y0 = Math.max(0, (0 - (fy * zoom + vy)) / zoom)
  const x1 = Math.min(fw, (stage.width - (fx * zoom + vx)) / zoom)
  const y1 = Math.min(fh, (stage.height - (fy * zoom + vy)) / zoom)
  if (x1 <= x0 || y1 <= y0) return null
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

/** A re-send happens when the visible part comes within this share of the overhang from a crop edge (RC-52: 25%→40%)... */
const RESEND_EDGE_SHARE = 0.4
/** ...or when the scale moves by this share or more, or the zoom rises past the scale in force. */
const RESEND_SCALE_SHARE = 0.06

/**
 * Whether the crop last asked for (`prev`) no longer fits the camera, so `next` should be sent: the frame size
 * changed, the scale moved 6% or more, or the visible part is within 40% of the overhang from an edge of `prev`
 * (an edge on the frame's own border needs nothing more drawn, so it never counts).
 */
export function mountCropNeedsResend(
  prev: MountViewportCrop,
  next: MountViewportCrop,
  visible: { x: number; y: number; width: number; height: number },
  zoom: number,
): boolean {
  if (prev.baseWidth !== next.baseWidth || prev.baseHeight !== next.baseHeight) return true
  if (Math.abs(next.scale - prev.scale) / prev.scale >= RESEND_SCALE_SHARE) return true
  /* a crop drawn below the camera's zoom is soft: ask again as soon as a new one would be sharper */
  if (prev.scale < zoom - NOISE && next.scale > prev.scale) return true
  const overhang = zoom < OVERHANG_HIGH_FROM_ZOOM ? OVERHANG_LOW : OVERHANG_HIGH
  const reserveX = visible.width * overhang * RESEND_EDGE_SHARE
  const reserveY = visible.height * overhang * RESEND_EDGE_SHARE
  const baseW = prev.baseWidth ?? Infinity
  const baseH = prev.baseHeight ?? Infinity
  const left = visible.x - prev.x
  const top = visible.y - prev.y
  const right = prev.x + prev.width - (visible.x + visible.width)
  const bottom = prev.y + prev.height - (visible.y + visible.height)
  return (
    (prev.x > 0 && left < reserveX) ||
    (prev.y > 0 && top < reserveY) ||
    (prev.x + prev.width < baseW && right < reserveX) ||
    (prev.y + prev.height < baseH && bottom < reserveY) ||
    left < 0 ||
    top < 0 ||
    right < 0 ||
    bottom < 0
  )
}

/** The crop for a settled camera, or null when the frame should be drawn whole. */
export function computeMountViewportCrop({
  frameRect,
  viewport,
  stage,
  dpr = 1,
}: MountCropInput): MountCropResult | null {
  const { x: fx, y: fy, width: fw, height: fh } = frameRect
  const { x: vx, y: vy, zoom } = viewport
  if (!finite(fx, fy, fw, fh, vx, vy, zoom, stage.width, stage.height, dpr)) return null
  if (zoom <= CROP_FROM_ZOOM || fw <= 0 || fh <= 0 || stage.width <= 0 || stage.height <= 0 || dpr <= 0) return null

  const part = mountVisiblePart({ frameRect, viewport, stage, dpr })
  if (!part) return null
  const visX0 = part.x
  const visY0 = part.y
  const visX1 = part.x + part.width
  const visY1 = part.y + part.height

  const scale = Math.min(CROP_MAX_SCALE, Math.ceil(zoom * SCALE_STEPS_PER_UNIT - NOISE) / SCALE_STEPS_PER_UNIT)
  const capPx = mountCropCapPx(stage, dpr)
  const overhang = zoom < OVERHANG_HIGH_FROM_ZOOM ? OVERHANG_LOW : OVERHANG_HIGH

  /* the visible part plus `share` of the overhang, on the grid and inside the frame */
  const rectFor = (share: number): Rect => {
    const padX = (visX1 - visX0) * overhang * share
    const padY = (visY1 - visY0) * overhang * share
    const x0 = Math.max(0, floorGrid(visX0 - padX))
    const y0 = Math.max(0, floorGrid(visY0 - padY))
    const x1 = Math.min(fw, ceilGrid(visX1 + padX))
    const y1 = Math.min(fh, ceilGrid(visY1 + padY))
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
  }
  const px = (r: Rect, s: number) => Math.max(r.width, r.height) * s * dpr
  const result = (r: Rect, s: number, soft: boolean): MountCropResult | null =>
    r.width > 0 && r.height > 0 ? { ...r, scale: s, baseWidth: fw, baseHeight: fh, soft } : null

  const full = rectFor(1)
  if (px(full, scale) <= capPx) return result(full, scale, false)

  /* over the cap: the overhang shrinks first (down to none) */
  const bare = rectFor(0)
  if (px(bare, scale) <= capPx) {
    let lo = 0
    let hi = 1
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2
      if (px(rectFor(mid), scale) <= capPx) lo = mid
      else hi = mid
    }
    return result(rectFor(lo), scale, false)
  }

  /* the visible part alone is over the cap: draw it softer, never below 1x */
  const soft = Math.floor((capPx / (Math.max(bare.width, bare.height) * dpr)) * SCALE_PRECISION) / SCALE_PRECISION
  if (soft < 1) return null
  return result(bare, Math.min(soft, scale), true)
}

export function sameMountViewportCrop(a: MountViewportCrop | null, b: MountViewportCrop | null): boolean {
  if (!a || !b) return a === b
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.scale === b.scale &&
    a.baseWidth === b.baseWidth &&
    a.baseHeight === b.baseHeight
  )
}
