import type { ElementComment } from '../../shared/types'
import { MOUNT_WIDTH_PRESETS } from './mountPresets'
import { sameMountViewportCrop } from './mountViewportCrop'
import {
  findMountNode,
  MOUNT_PATH_SEPARATOR,
  parseMountNodeId,
  type MountBounds,
  type MountNode,
  type MountViewportCrop,
} from './neutralMountBridge'

/**
 * The live preview of a mounted screen in the prototype player: one build at a time on screen, a newer build loaded
 * out of sight and swapped in only once it is ready, and the last good build kept when a new one fails.
 */

/** One iframe's worth of build: `id` is what `meta.json` reported (null when it could not be read), `key` the iframe. */
export interface PreviewBuild {
  id: string | null
  key: number
}

export type PreviewLiveStatus = 'loading' | 'ready' | 'error'

export interface PreviewState {
  /** null until the first `meta.json` answer (or its failure) says which build to load */
  live: PreviewBuild | null
  liveStatus: PreviewLiveStatus
  liveError: string | null
  /** a newer build loading out of sight */
  staged: PreviewBuild | null
  /** the newer build that did not come up; the live one stays on screen */
  failed: { id: string | null; reason: string } | null
  nextKey: number
}

export type PreviewEvent =
  /** `meta.json` reported this build (null: it could not be read) */
  | { type: 'build'; id: string | null }
  /** the iframe `key` posted `mount:ready`; `unavailable` when the page said it cannot draw */
  | { type: 'ready'; key: number; unavailable?: string }
  /** the iframe `key` never posted `mount:ready` in time */
  | { type: 'timeout'; key: number; reason: string }
  /** Retry: load the failed build again, or `id` when `meta.json` now names another one */
  | { type: 'retry'; id?: string | null }

export const initialPreviewState: PreviewState = {
  live: null,
  liveStatus: 'loading',
  liveError: null,
  staged: null,
  failed: null,
  nextKey: 1,
}

export function previewReducer(s: PreviewState, ev: PreviewEvent): PreviewState {
  switch (ev.type) {
    case 'build': {
      if (!s.live) return { ...s, live: { id: ev.id, key: s.nextKey }, nextKey: s.nextKey + 1 }
      /* an unreadable meta.json says nothing about a new build */
      if (ev.id === null || ev.id === s.live.id || ev.id === s.staged?.id || ev.id === s.failed?.id) return s
      /* nothing good on screen to keep: load the new build in place */
      if (s.liveStatus === 'error')
        return {
          ...s,
          live: { id: ev.id, key: s.nextKey },
          liveStatus: 'loading',
          liveError: null,
          nextKey: s.nextKey + 1,
        }
      return { ...s, staged: { id: ev.id, key: s.nextKey }, nextKey: s.nextKey + 1 }
    }
    case 'ready': {
      if (ev.key === s.live?.key)
        return ev.unavailable
          ? { ...s, liveStatus: 'error', liveError: ev.unavailable }
          : { ...s, liveStatus: 'ready', liveError: null }
      if (ev.key === s.staged?.key) {
        if (ev.unavailable) return { ...s, staged: null, failed: { id: s.staged.id, reason: ev.unavailable } }
        return { ...s, live: s.staged, liveStatus: 'ready', liveError: null, staged: null, failed: null }
      }
      return s
    }
    case 'timeout': {
      if (ev.key === s.live?.key && s.liveStatus === 'loading')
        return { ...s, liveStatus: 'error', liveError: ev.reason }
      if (ev.key === s.staged?.key) return { ...s, staged: null, failed: { id: s.staged.id, reason: ev.reason } }
      return s
    }
    case 'retry': {
      if (!s.live) return s
      if (s.liveStatus === 'error') {
        const id = ev.id === undefined || ev.id === null ? s.live.id : ev.id
        return {
          ...s,
          live: { id, key: s.nextKey },
          liveStatus: 'loading',
          liveError: null,
          failed: null,
          nextKey: s.nextKey + 1,
        }
      }
      if (s.failed) {
        const id = ev.id === undefined || ev.id === null ? s.failed.id : ev.id
        if (id === s.live.id) return { ...s, failed: null }
        return { ...s, staged: { id, key: s.nextKey }, failed: null, nextKey: s.nextKey + 1 }
      }
      return s
    }
  }
}

/** What the preview's status line says, and whether it may take input. */
export interface PreviewStatus {
  state: PreviewLiveStatus
  /** a newer build is loading out of sight */
  updating: boolean
  /** the screen on show is an older build than the newest one, which failed */
  oldBuild: boolean
}

export function previewStatus(s: PreviewState): PreviewStatus {
  return { state: s.live ? s.liveStatus : 'loading', updating: s.staged !== null, oldBuild: s.failed !== null }
}

/** Whether two sessions are the same state: equal JSON objects whatever their key order, else equal text. */
export function sameSession(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b
  if (a === b) return true
  try {
    return canonical(JSON.parse(a)) === canonical(JSON.parse(b))
  } catch {
    return false
  }
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  return JSON.stringify(v)
}

/** A short form of a build id for the status line (the full id goes in its title). */
export function shortBuildId(id: string | null): string {
  if (!id) return '—'
  return id.length > 20 ? `${id.slice(0, 19)}…` : id
}

/* ---- form factors: a different size makes the screen lay itself out again, unlike zoom ---- */

/** The editor's width presets (Compact, Phone, Foldable, Tablet), so the preview and the frame toolbar agree. */
export const FORM_FACTORS = MOUNT_WIDTH_PRESETS

/** The size the screen is laid out at: the frame's own, or a preset's width at the frame's height. */
export function formFactorSize(
  frame: { width: number; height: number },
  id: string | null,
): { width: number; height: number } {
  const picked = MOUNT_WIDTH_PRESETS.find((f) => f.id === id)
  return { width: picked?.width ?? frame.width, height: frame.height }
}

/* ---- comment pins over the live screen ---- */

/** The layer a mount comment is about: its `sourceRef`, then its annotation, then the last id of its selector path. */
export function commentNodeId(c: ElementComment): string | null {
  if (c.sourceRef?.nodeId) return c.sourceRef.nodeId
  const a = c.annotation
  if (a?.kind === 'layer') return a.nodeId
  const path = parseMountNodeId(c.sourceRef?.selector)
  if (!path) return null
  return path.split(MOUNT_PATH_SEPARATOR).at(-1)?.trim() || null
}

export interface PreviewPin {
  commentId: string
  nodeId: string | null
  /** screen px inside the scaled screen box */
  left: number
  top: number
  replies: number
}

export const PIN_SIZE = 18

/**
 * One pin per open thread on the frame. A pin sits just outside its layer's top-right corner, so it never covers the
 * control it is about; kept inside the screen box. A thread whose layer the tree no longer has falls back to its point.
 * No pins before the screen has reported its tree.
 */
export function previewPins(
  comments: readonly ElementComment[],
  frameId: string,
  nodes: readonly MountNode[],
  scale: number,
  box: { width: number; height: number },
): PreviewPin[] {
  const pins: PreviewPin[] = []
  /* until the screen has said where its layers are, a pin could only guess (and land on a control) */
  if (nodes.length === 0) return pins
  for (const c of comments) {
    if (c.frameId !== frameId || c.parentId || c.resolvedAt) continue
    const nodeId = commentNodeId(c)
    const bounds: MountBounds | null = findMountNode(nodes, nodeId)?.bounds ?? null
    let left: number
    let top: number
    if (bounds) {
      left = (bounds.x + bounds.width) * scale + 2
      top = bounds.y * scale - PIN_SIZE - 2
    } else if (typeof c.x === 'number' && typeof c.y === 'number') {
      left = c.x * scale
      top = c.y * scale - PIN_SIZE
    } else continue
    left = Math.min(Math.max(0, left), Math.max(0, box.width - PIN_SIZE))
    top = Math.min(Math.max(0, top), Math.max(0, box.height - PIN_SIZE))
    const replies = comments.filter((r) => r.parentId === c.id).length
    pins.push({ commentId: c.id, nodeId: bounds ? nodeId : null, left, top, replies })
  }
  return pins
}

/** The lines of a source file around `line` (1-based), for the Inspect panel's excerpt. */
export function sourceExcerpt(
  content: string,
  line: number | null,
  around = 6,
): { number: number; text: string; hit: boolean }[] {
  const lines = content.split('\n')
  const at = line && line >= 1 && line <= lines.length ? line : 1
  const from = Math.max(1, at - around)
  const to = Math.min(lines.length, at + around)
  const out: { number: number; text: string; hit: boolean }[] = []
  for (let n = from; n <= to; n++) out.push({ number: n, text: lines[n - 1] ?? '', hit: line !== null && n === line })
  return out
}

/* ---- native viewportCrop slicing for Compose/Wasm mounts in Present (RC-194) ---- */

export const PREVIEW_MAX_BACKING_PX = 4096
const BOX_FLOOR_SLACK = 1e-6

export type PreviewRect = { left: number; top: number; right: number; bottom: number }
export type PreviewSlice = {
  left: number
  top: number
  width: number
  height: number
  crop: MountViewportCrop | null
  softScale: number
}

/** Floor scaled screen box dimensions with float slack so Compose content never leaves a 1 px uncovered edge seam. */
export const previewBoxSize = (layoutSize: { width: number; height: number }, scale: number) => ({
  width: Math.max(1, Math.floor(layoutSize.width * scale + BOX_FLOOR_SLACK)),
  height: Math.max(1, Math.floor(layoutSize.height * scale + BOX_FLOOR_SLACK)),
})

function sliceAxis(vis0: number, vis1: number, total: number, cap: number): [number, number] {
  const v0 = Math.max(0, Math.min(total, Math.floor(vis0)))
  const v1 = Math.max(v0 + 1, Math.min(total, Math.ceil(vis1)))
  const span = Math.min(total, Math.max(1, v1 - v0))
  const wanted = Math.ceil(span * 1.7)
  if (total <= cap && total <= wanted) return [0, total]
  const size = Math.max(span, Math.min(total, cap, wanted))
  const start = Math.max(0, Math.min(total - size, v0 - Math.floor((size - span) / 2)))
  return [start, Math.max(1, Math.min(total - start, size))]
}

/** Integer-aligned CSS slice and `host:setViewportCrop` keeping WebGL mounts at 1:1 physical pixels without CSS zoom. */
export function computePreviewSlice({
  layoutSize,
  box,
  scale,
  visibleInBox,
  dpr = 1,
  maxBackingPx = PREVIEW_MAX_BACKING_PX,
}: {
  layoutSize: { width: number; height: number }
  box: { width: number; height: number }
  scale: number
  visibleInBox: PreviewRect | null
  dpr?: number
  maxBackingPx?: number
}): PreviewSlice {
  const safeDpr = Math.max(1, Number.isFinite(dpr) ? dpr : 1)
  const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, v))
  const vis: PreviewRect =
    visibleInBox && visibleInBox.right > visibleInBox.left && visibleInBox.bottom > visibleInBox.top
      ? {
          left: clamp(visibleInBox.left, box.width),
          top: clamp(visibleInBox.top, box.height),
          right: clamp(visibleInBox.right, box.width),
          bottom: clamp(visibleInBox.bottom, box.height),
        }
      : { left: 0, top: 0, right: box.width, bottom: box.height }
  const visW = Math.max(1, Math.ceil(vis.right) - Math.floor(vis.left))
  const visH = Math.max(1, Math.ceil(vis.bottom) - Math.floor(vis.top))
  const capPx = Math.min(8192, Math.max(maxBackingPx, Math.ceil(Math.max(visW, visH) * safeDpr)))
  const maxCssSide = Math.max(1, Math.floor(capPx / safeDpr))
  if (Math.abs(scale - 1) < BOX_FLOOR_SLACK && box.width <= maxCssSide && box.height <= maxCssSide)
    return { left: 0, top: 0, width: box.width, height: box.height, crop: null, softScale: 1 }
  const softScale = Math.max(visW, visH) > maxCssSide ? Math.max(visW, visH) / maxCssSide : 1
  const axisCap = softScale > 1 ? Math.max(visW, visH) : maxCssSide
  const [left, boxW] = sliceAxis(vis.left, vis.right, box.width, axisCap)
  const [top, boxH] = sliceAxis(vis.top, vis.bottom, box.height, axisCap)
  const width = softScale > 1 ? Math.max(1, Math.round(boxW / softScale)) : boxW
  const height = softScale > 1 ? Math.max(1, Math.round(boxH / softScale)) : boxH
  return {
    left,
    top,
    width,
    height,
    softScale,
    crop: {
      x: left / scale,
      y: top / scale,
      width: boxW / scale,
      height: boxH / scale,
      baseWidth: layoutSize.width,
      baseHeight: layoutSize.height,
      scale: scale / softScale,
    },
  }
}

/** True when `slice` still covers `vis` with guard margin on every non-border edge. */
export function previewSliceCovers(slice: PreviewSlice, vis: PreviewRect, box: { width: number; height: number }) {
  const right = slice.left + slice.width * slice.softScale
  const bottom = slice.top + slice.height * slice.softScale
  const gx = Math.min(120, Math.round(Math.max(1, vis.right - vis.left) * 0.15))
  const gy = Math.min(120, Math.round(Math.max(1, vis.bottom - vis.top) * 0.15))
  return (
    (slice.left <= 0 ? vis.left >= -1 : vis.left >= slice.left + gx) &&
    (slice.top <= 0 ? vis.top >= -1 : vis.top >= slice.top + gy) &&
    (right >= box.width ? vis.right <= box.width + 1 : vis.right <= right - gx) &&
    (bottom >= box.height ? vis.bottom <= box.height + 1 : vis.bottom <= bottom - gy)
  )
}

export const samePreviewSlice = (a: PreviewSlice, b: PreviewSlice) =>
  a.left === b.left &&
  a.top === b.top &&
  a.width === b.width &&
  a.height === b.height &&
  a.softScale === b.softScale &&
  sameMountViewportCrop(a.crop, b.crop)
