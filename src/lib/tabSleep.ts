/* RC-607: a tab hidden for a while goes to sleep. It leaves the room, so nothing arrives to render, and lets its live
   mount pages go; on return it joins again, which brings the current state. */
import { useSyncExternalStore } from 'react'
import { isFrameExporting } from './frameExport'
import type { MountNode } from './neutralMountBridge'
import { useStore } from './store'
import { wokenMounts } from './mountWake'

export const SLEEP_AFTER_MS = 30_000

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

const hasStackSteps = (nodes: readonly MountNode[]): boolean =>
  nodes.some((node) => !!node.stackUndo || hasStackSteps(node.children ?? []))

/** True while the frame's live page holds something a new page would not have: it then stays alive through sleep. */
export function mountPageHoldsWork(frameId: string): boolean {
  if (isFrameExporting(frameId) || wokenMounts().has(frameId)) return true
  const mount = useStore.getState().mountFrames[frameId]
  if (!mount) return false
  return (
    mount.liveEdited ||
    mount.sourceLive !== null ||
    mount.sourceStatus === 'applying' ||
    mount.inlineEdit !== null ||
    hasStackSteps(mount.nodes)
  )
}
