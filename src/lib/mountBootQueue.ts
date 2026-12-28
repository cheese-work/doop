/**
 * Staggered boot for mount frames.
 *
 * A page with eight Compose Wasm mounts used to start eight iframes at once, each pulling the same
 * 11 MB engine: every one finished late. Here a frame asks for a boot slot first. One slot opens
 * until some mount has said `mount:ready` (so the first frame gets the whole connection, and the
 * rest then find the engine in the HTTP cache), and `MOUNT_BOOT_CONCURRENCY` after that. The nearest
 * frame to the centre of the stage boots first, the selection before it. A slot is also freed after
 * `MOUNT_BOOT_TIMEOUT_MS`, so a mount that never says ready cannot hold the others back.
 */

import { MAX_LIVE_MOUNTS } from './frameCulling'

/** How many mounts boot at once after the first one is ready: never more than may be live, or one booting page would
 *  take the live slot of another that is not ready yet (RC-301). */
export const MOUNT_BOOT_CONCURRENCY = MAX_LIVE_MOUNTS
/** The longest a booting mount holds its slot without saying ready. */
export const MOUNT_BOOT_TIMEOUT_MS = 8_000

/** a hidden frame's distance: it is never granted a slot until it is shown again */
export const HIDDEN_DISTANCE = Number.POSITIVE_INFINITY

/** frames waiting for a slot, with their distance from the stage centre (0 = the selection) */
const waiting = new Map<string, number>()
/** frames holding a slot: they may render their iframe, and keep it until they stop wanting it */
const granted = new Set<string>()
/** the subset of `granted` that has not said ready yet, with its timeout */
const booting = new Map<string, ReturnType<typeof setTimeout>>()
let anyReady = false
let version = 0
const listeners = new Set<() => void>()

function notify() {
  version++
  for (const l of [...listeners]) l()
}

function pump() {
  const limit = anyReady ? MOUNT_BOOT_CONCURRENCY : 1
  let moved = false
  while (booting.size < limit && waiting.size) {
    let best: string | null = null
    for (const [id, dist] of waiting) {
      if (dist === HIDDEN_DISTANCE) continue
      if (best === null || dist < waiting.get(best)!) best = id
    }
    if (best === null) break
    waiting.delete(best)
    granted.add(best)
    const id = best
    booting.set(
      id,
      setTimeout(() => finishMountBoot(id), MOUNT_BOOT_TIMEOUT_MS),
    )
    moved = true
  }
  if (moved) notify()
}

/** Ask for a slot (or update how near the frame is). Idempotent. */
export function requestMountBoot(frameId: string, distance: number): void {
  if (granted.has(frameId)) return
  waiting.set(frameId, distance)
  pumpSoon()
}

/**
 * A frame left the visible page (page switch, or hidden). It keeps any iframe it already has, but it must
 * not starve the page now in view: a booting frame gives its slot back at once, and a waiting one is
 * never granted a slot while hidden, even when it is the only one waiting. Shown again, a waiting
 * frame returns to its own `distance`.
 */
export function setMountBootHidden(frameId: string, hidden: boolean, distance = 0): void {
  if (hidden) {
    if (waiting.has(frameId)) waiting.set(frameId, HIDDEN_DISTANCE)
    else if (booting.has(frameId)) finishMountBoot(frameId, false, false)
    pumpSoon()
    return
  }
  if (waiting.has(frameId)) waiting.set(frameId, distance)
  pumpSoon()
}

/*
 * Slots are only ever granted in a microtask. A page switch updates both pages in one commit, and the
 * effects of its frames run one after another, in creation order across the two pages: a grant made
 * between two of them would go to an outgoing frame not yet marked hidden, or to an incoming frame
 * ahead of one still to be shown. After the microtask every request and every hide has been applied.
 */
let pumpQueued = false
function pumpSoon() {
  if (pumpQueued) return
  pumpQueued = true
  queueMicrotask(() => {
    pumpQueued = false
    pump()
  })
}

/** The frame booted (or gave up): its slot goes to the next in line. It keeps its right to render. */
export function finishMountBoot(frameId: string, ready = false, thenPump = true): void {
  const timer = booting.get(frameId)
  if (timer === undefined && !ready) return
  if (timer !== undefined) clearTimeout(timer)
  booting.delete(frameId)
  if (ready) anyReady = true
  if (thenPump) pumpSoon()
}

/** The frame no longer wants an iframe (culled, evicted, deleted): forget it entirely. */
export function forgetMountBoot(frameId: string): void {
  const had = waiting.delete(frameId) || granted.delete(frameId)
  const timer = booting.get(frameId)
  if (timer !== undefined) clearTimeout(timer)
  booting.delete(frameId)
  pumpSoon()
  if (had) notify()
}

/** Whether the granted frame is still holding a boot slot. */
export function isMountBooting(frameId: string): boolean {
  return booting.has(frameId)
}

export function hasMountBootSlot(frameId: string): boolean {
  return granted.has(frameId)
}

export function subscribeMountBoot(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function mountBootVersion(): number {
  return version
}

/** Test seam. */
export function resetMountBootForTests(): void {
  for (const t of booting.values()) clearTimeout(t)
  waiting.clear()
  granted.clear()
  booting.clear()
  anyReady = false
  notify()
}
