/** Mount frames an export is waiting on: culling keeps them live until released. */
const woken = new Set<string>()
const listeners = new Set<() => void>()

function notify() {
  for (const fn of listeners) fn()
}

export function wakeMount(frameId: string): () => void {
  woken.add(frameId)
  notify()
  return () => {
    woken.delete(frameId)
    notify()
  }
}

export function wokenMounts(): ReadonlySet<string> {
  return woken
}

export function subscribeWokenMounts(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
