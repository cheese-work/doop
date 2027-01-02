/** Mount frames exports are waiting on, with how many wait on each: culling keeps them live until the last release. */
const woken = new Map<string, number>()
const listeners = new Set<() => void>()

function notify() {
  for (const fn of listeners) fn()
}

export function wakeMount(frameId: string): () => void {
  woken.set(frameId, (woken.get(frameId) ?? 0) + 1)
  notify()
  let held = true
  return () => {
    if (!held) return
    held = false
    const left = woken.get(frameId)! - 1
    if (left) woken.set(frameId, left)
    else woken.delete(frameId)
    notify()
  }
}

export function wokenMounts(): ReadonlyMap<string, number> {
  return woken
}

export function subscribeWokenMounts(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** How long the pointer rests on a mount before its page is booted, so its layers are there to pick (RC-631). */
const HOVER_WAKE_MS = 200

/* one hover wake for the whole canvas: at most one page beyond the live cap */
let hover: { frameId: string; release: () => void } | undefined
let resting: ReturnType<typeof setTimeout> | undefined

export function cancelHoverRest(): void {
  clearTimeout(resting)
}

/** The pointer is on this mount: wake it if it stays, in place of the one woken before. */
export function restOnMount(frameId: string, stillThere: () => boolean): void {
  cancelHoverRest()
  resting = setTimeout(() => {
    if (hover?.frameId === frameId || !stillThere()) return
    hover?.release()
    hover = { frameId, release: wakeMount(frameId) }
  }, HOVER_WAKE_MS)
}

export function dropHoverWake(frameId: string): void {
  cancelHoverRest()
  if (hover?.frameId !== frameId) return
  hover.release()
  hover = undefined
}
