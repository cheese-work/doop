import type { ElementComment } from '../../shared/types'
import {
  findMountNode,
  MOUNT_PATH_SEPARATOR,
  parseMountNodeId,
  type MountBounds,
  type MountNode,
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

export interface FormFactor {
  id: string
  width: number
  height: number
}

export const FORM_FACTORS: readonly FormFactor[] = [
  { id: 'phone-small', width: 360, height: 640 },
  { id: 'phone-large', width: 412, height: 915 },
  { id: 'tablet', width: 800, height: 1280 },
]

/** The size the screen is laid out at: the frame's own unless a form factor was picked. */
export function formFactorSize(
  frame: { width: number; height: number },
  id: string | null,
): { width: number; height: number } {
  const picked = FORM_FACTORS.find((f) => f.id === id)
  return picked ? { width: picked.width, height: picked.height } : { width: frame.width, height: frame.height }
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
