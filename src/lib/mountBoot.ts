/**
 * Boot order for mount frames.
 *
 * A mount is a whole page (a Compose build is ~11 MB of Wasm). Booting every mount on a page at once makes
 * them share the connection: the first frame the user is looking at finishes last. So mounts boot through
 * a queue ordered by distance from the middle of the stage: the nearest first and alone, until one is
 * ready (which leaves the shared Wasm in the browser cache), then a few at a time. A selected frame
 * jumps the queue. A frame waiting its turn shows its snapshot, or the loading shimmer.
 */
import { useEffect, useRef, useState } from 'react'
import { useStore } from './store'

/** Concurrent boots until the first mount is ready: that one alone warms the cache for the others. */
export const MOUNT_BOOT_COLD_LIMIT = 1
/** Concurrent boots once any mount has been ready. */
export const MOUNT_BOOT_WARM_LIMIT = 3
/** A boot that has not reported ready by now frees its slot (the loader's own "failed" message is 15 s). */
export const MOUNT_BOOT_TIMEOUT_MS = 15_000

/** `priority` is distance from the stage centre; 0 means "now" (a selected frame) and skips the limit. */
type Priority = () => number

interface Entry {
  priority: Priority
  grant: () => void
  /** granted, waiting for ready */
  inflight: boolean
  timer?: ReturnType<typeof setTimeout>
}

export interface BootScheduler {
  /** Ask to boot `id`; `grant` fires once, when it may. Returns a cancel that also frees a granted slot. */
  request(id: string, priority: Priority, grant: () => void): () => void
  /** `id` finished booting: its slot is free, and the cache is warm. */
  ready(id: string): void
}

export function createBootScheduler(): BootScheduler {
  const entries = new Map<string, Entry>()
  let warm = false
  let pumpTimer: ReturnType<typeof setTimeout> | undefined

  function release(id: string) {
    const e = entries.get(id)
    if (!e) return
    if (e.timer) clearTimeout(e.timer)
    entries.delete(id)
  }
  function schedulePump() {
    if (pumpTimer !== undefined) return
    /* a macrotask, so every frame rendered together has asked before the first is picked */
    pumpTimer = setTimeout(() => {
      pumpTimer = undefined
      pump()
    }, 0)
  }
  function grant(id: string, e: Entry) {
    e.inflight = true
    e.timer = setTimeout(() => {
      /* stuck: free the slot; the iframe it was granted stays */
      e.timer = undefined
      entries.delete(id)
      schedulePump()
    }, MOUNT_BOOT_TIMEOUT_MS)
    e.grant()
  }
  function pump() {
    let inflight = 0
    const waiting: { id: string; e: Entry; p: number }[] = []
    for (const [id, e] of entries) {
      if (e.inflight) inflight++
      else waiting.push({ id, e, p: e.priority() })
    }
    waiting.sort((a, b) => a.p - b.p)
    const limit = warm ? MOUNT_BOOT_WARM_LIMIT : MOUNT_BOOT_COLD_LIMIT
    for (const w of waiting) {
      if (w.p > 0 && inflight >= limit) break
      grant(w.id, w.e)
      inflight++
    }
  }

  return {
    request(id, priority, grantFn) {
      release(id)
      const e: Entry = { priority, grant: grantFn, inflight: false }
      entries.set(id, e)
      schedulePump()
      return () => {
        if (entries.get(id) === e) {
          release(id)
          schedulePump()
        }
      }
    },
    ready(id) {
      warm = true
      release(id)
      schedulePump()
    },
  }
}

export const mountBoot = createBootScheduler()

/* ---- priority ---- */

let stageSize = { width: 0, height: 0 }
/** The stage's size, reported by the culling hook that already measures it. */
export function setMountStageSize(size: { width: number; height: number }) {
  stageSize = size
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** 0 for a selected frame, else 1 + distance from the stage centre to the frame centre, in screen px. */
export function mountBootPriority(
  frame: Box,
  viewport: { x: number; y: number; zoom: number },
  stage: { width: number; height: number },
  selected: boolean,
): number {
  if (selected) return 0
  const cx = (frame.x + frame.width / 2) * viewport.zoom + viewport.x
  const cy = (frame.y + frame.height / 2) * viewport.zoom + viewport.y
  return 1 + Math.hypot(cx - stage.width / 2, cy - stage.height / 2)
}

/**
 * Whether this mount frame may boot its iframe yet. `wants` is false for a frame that should hold no
 * iframe (culled), which also drops its place in the queue. Once granted, a frame stays granted while
 * `wants` holds.
 */
export function useMountBootSlot(frameId: string, wants: boolean, getBox: () => Box): boolean {
  const [granted, setGranted] = useState(false)
  const box = useRef(getBox)
  useEffect(() => {
    box.current = getBox
  })
  useEffect(() => {
    if (!wants) return
    const cancel = mountBoot.request(
      frameId,
      () => {
        const s = useStore.getState()
        return mountBootPriority(box.current(), s.viewport, stageSize, s.selectedIds.includes(frameId))
      },
      () => setGranted(true),
    )
    return () => {
      cancel()
      setGranted(false)
    }
  }, [frameId, wants])
  const ready = useStore((s) => s.mountFrames[frameId]?.ready ?? false)
  useEffect(() => {
    if (ready && granted) mountBoot.ready(frameId)
  }, [ready, granted, frameId])
  return granted
}
