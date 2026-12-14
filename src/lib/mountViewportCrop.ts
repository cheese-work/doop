/* Deep-zoom tiling for a mounted frame (doop-mount/v1 `host:setViewportCrop`).
   Past 400% the mount cannot back the whole frame at the camera's scale, so
   it is asked to draw only the part on screen, plus some overhang for panning,
   at that scale. The numbers here are the host's side of that contract: the
   rect is in the frame's own design px, whole numbers, inside the frame. */

import type { MountViewportCrop } from './neutralMountBridge'

/** Up to this zoom a full-frame `host:setRenderScale` is sharp enough, and no crop is sent. */
export const CROP_FROM_ZOOM = 4
export const CROP_MAX_SCALE = 16
/** Pan overhang on every side, as a share of the visible part. */
const OVERHANG = 0.15
/** A crop this large a share of the frame buys nothing over drawing the frame. */
const MAX_AREA_SHARE = 0.85

export interface MountCropInput {
  /** the frame's box in canvas design px */
  frameRect: { x: number; y: number; width: number; height: number }
  /** the camera: screen = canvas * zoom + (x, y) */
  viewport: { x: number; y: number; zoom: number }
  /** the visible stage, in screen px from its own top-left */
  stage: { width: number; height: number }
}

const finite = (...values: number[]) => values.every((v) => Number.isFinite(v))

/** The crop for a settled camera, or null when the frame should be drawn whole. */
export function computeMountViewportCrop({ frameRect, viewport, stage }: MountCropInput): MountViewportCrop | null {
  const { x: fx, y: fy, width: fw, height: fh } = frameRect
  const { x: vx, y: vy, zoom } = viewport
  if (!finite(fx, fy, fw, fh, vx, vy, zoom, stage.width, stage.height)) return null
  if (zoom <= CROP_FROM_ZOOM || fw <= 0 || fh <= 0 || stage.width <= 0 || stage.height <= 0) return null

  /* the frame's top-left on screen, and the part of the stage it covers, in frame px */
  const left = (0 - (fx * zoom + vx)) / zoom
  const top = (0 - (fy * zoom + vy)) / zoom
  const right = (stage.width - (fx * zoom + vx)) / zoom
  const bottom = (stage.height - (fy * zoom + vy)) / zoom
  const visX0 = Math.max(0, left)
  const visY0 = Math.max(0, top)
  const visX1 = Math.min(fw, right)
  const visY1 = Math.min(fh, bottom)
  if (visX1 <= visX0 || visY1 <= visY0) return null

  const padX = (visX1 - visX0) * OVERHANG
  const padY = (visY1 - visY0) * OVERHANG
  const x0 = Math.max(0, Math.floor(visX0 - padX))
  const y0 = Math.max(0, Math.floor(visY0 - padY))
  const x1 = Math.min(fw, Math.ceil(visX1 + padX))
  const y1 = Math.min(fh, Math.ceil(visY1 + padY))
  const width = x1 - x0
  const height = y1 - y0
  if (width <= 0 || height <= 0) return null
  if ((width * height) / (fw * fh) >= MAX_AREA_SHARE) return null

  /* a tenth of a percent of zoom is float noise, not a new scale to draw at */
  const scale = Math.min(CROP_MAX_SCALE, Math.max(CROP_FROM_ZOOM, Math.round(zoom * 1000) / 1000))
  return { x: x0, y: y0, width, height, scale }
}

export function sameMountViewportCrop(a: MountViewportCrop | null, b: MountViewportCrop | null): boolean {
  if (!a || !b) return a === b
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.scale === b.scale
}
