import { useEffect, useSyncExternalStore } from 'react'
import type { Frame } from '../../shared/types'
import {
  HIDDEN_DISTANCE,
  finishMountBoot,
  forgetMountBoot,
  hasMountBootSlot,
  mountBootVersion,
  requestMountBoot,
  setMountBootHidden,
  subscribeMountBoot,
} from './mountBootQueue'
import { useStore } from './store'

/** How far a frame's centre is from the stage's centre, in screen px; 0 for the selection (it boots first). */
function distanceFromCentre(frame: Frame, selected: boolean): number {
  if (selected) return 0
  const { x, y, zoom } = useStore.getState().viewport
  const dx = (frame.x + frame.width / 2) * zoom + x - window.innerWidth / 2
  const dy = (frame.y + frame.height / 2) * zoom + y - window.innerHeight / 2
  return 1 + dx * dx + dy * dy
}

/**
 * Whether this mount frame may render its iframe yet (see mountBootQueue). `want` is false for a frame
 * that holds no iframe (culled, hidden past the pool): it gives its place back. The slot is freed once
 * the page says `mount:ready`. A `hidden` frame (hidden, or on another page) never holds one up: it gives
 * a slot it has back and waits for no slot until it is shown again, so a page switch boots the page in view.
 */
export function useMountBootSlot(frame: Frame, want: boolean, selected: boolean, hidden: boolean): boolean {
  useSyncExternalStore(subscribeMountBoot, mountBootVersion)
  const ready = useStore((s) => s.mountFrames[frame.id]?.ready ?? false)
  useEffect(() => {
    if (!want) return
    requestMountBoot(frame.id, hidden ? HIDDEN_DISTANCE : distanceFromCentre(frame, selected))
    return () => forgetMountBoot(frame.id)
    // the frame's box only orders the queue: a move must not re-queue a booted frame
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame.id, want])
  useEffect(() => {
    if (!want) return
    setMountBootHidden(frame.id, hidden, distanceFromCentre(frame, selected))
    // only a change of visibility re-orders the queue, as with the box above
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame.id, want, hidden])
  useEffect(() => {
    if (ready) finishMountBoot(frame.id, true)
  }, [ready, frame.id])
  return want ? hasMountBootSlot(frame.id) : false
}
