import { useSyncExternalStore, type RefObject } from 'react'
import type { Frame } from '../../shared/types'
import { isOnStage } from '../lib/frameCulling'
import { subscribeWokenMounts, wokenMounts } from '../lib/mountWake'
import { useStore } from '../lib/store'

/** Where a woken mount that is off the stage sits meanwhile, in canvas coordinates: centred on the stage, to be drawn
 *  unseen. An isolated page off the stage is drawn no frame, so it would never get ready for its export (RC-549). */
export function useWakeSpot(frame: Frame, node: RefObject<HTMLElement | null>): { left: number; top: number } | null {
  const woken = useSyncExternalStore(subscribeWokenMounts, () => wokenMounts().has(frame.id))
  const spot = useStore((s) => {
    const stage = woken ? node.current?.closest('.stage') : null
    if (!stage) return null
    const size = { width: stage.clientWidth, height: stage.clientHeight }
    if (isOnStage(frame, s.viewport, size)) return null
    const { x, y, zoom } = s.viewport
    return `${(size.width / 2 - x) / zoom - frame.width / 2} ${(size.height / 2 - y) / zoom - frame.height / 2}`
  })
  if (!spot) return null
  const [left = 0, top = 0] = spot.split(' ').map(Number)
  return { left, top }
}
