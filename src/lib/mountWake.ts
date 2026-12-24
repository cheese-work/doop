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
