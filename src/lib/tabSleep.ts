/* RC-607: a tab hidden for a while goes to sleep. It leaves the room, so nothing arrives to render, and lets its live
   mount pages go; on return it joins again, which brings the current state. */
import { useSyncExternalStore } from 'react'

const SLEEP_AFTER_MS = 30_000

let asleep = false
const listeners = new Set<() => void>()

export const isTabAsleep = (): boolean => asleep

export function subscribeTabSleep(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useTabAsleep = (): boolean => useSyncExternalStore(subscribeTabSleep, isTabAsleep)

function setAsleep(next: boolean): void {
  if (asleep === next) return
  asleep = next
  for (const listener of listeners) listener()
}

/** Sleep after the tab has been hidden for `SLEEP_AFTER_MS`, wake as soon as it shows. While `busy` holds the tab
 *  stays awake and is asked again. Returns the function that stops watching, which wakes the tab. */
export function watchTabSleep(busy: () => boolean): () => void {
  let timer = 0
  const arm = () => {
    timer = window.setTimeout(() => (busy() ? arm() : setAsleep(true)), SLEEP_AFTER_MS)
  }
  const sync = () => {
    window.clearTimeout(timer)
    if (document.visibilityState !== 'hidden') setAsleep(false)
    else if (!asleep) arm()
  }
  document.addEventListener('visibilitychange', sync)
  sync()
  return () => {
    document.removeEventListener('visibilitychange', sync)
    window.clearTimeout(timer)
    setAsleep(false)
  }
}
