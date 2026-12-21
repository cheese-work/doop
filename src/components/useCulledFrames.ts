import { useEffect, useState, type RefObject } from 'react'
import { useStore } from '../lib/store'
import { currentPageCanvas } from '../lib/pages'
import { framesToMount } from '../lib/frameCulling'
import { detectMountUrl } from '../lib/neutralMountBridge'
import { getMountSnapshotUrl, mountMissing, subscribeMountSnapshots } from '../lib/mountKeepAlive'

/** A camera change this soon after the last one is the same gesture still going (RC-290). */
const CAMERA_SETTLE_MS = 150

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((id) => b.has(id))

/** Ids of the frames that go without an iframe (see frameCulling). Recomputed on a
 *  camera move, a frame change or a selection change, but it only re-renders
 *  when a frame crosses the margin. It lists the culled, not the mounted: a frame
 *  that just appeared has an iframe from its first render instead of one render
 *  later, which a drag started right after drawing depends on. */
export function useCulledFrames(stage: RefObject<HTMLElement | null>): ReadonlySet<string> {
  const [culled, setCulled] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    function update() {
      const el = stage.current
      const s = useStore.getState()
      const frames = currentPageCanvas()?.frames
      if (!el || !frames) return
      /* RC-290: mounts have their own live cap, and one with no picture yet boots to have it taken */
      const mounts = new Set(frames.filter((f) => detectMountUrl(f.html)).map((f) => f.id))
      const needPicture = new Set(
        frames
          .filter((f) => mounts.has(f.id) && !f.hidden && !getMountSnapshotUrl(f.id) && !mountMissing(f.id))
          .map((f) => f.id),
      )
      /* every selected HTML frame keeps its iframe, but of the mounts only the focused one: a select-all must not
         boot every Compose page past the cap */
      const keep = new Set(s.selectedIds.filter((id) => !mounts.has(id) || id === s.selectedId))
      const next = framesToMount(frames, s.viewport, { width: el.clientWidth, height: el.clientHeight }, keep, {
        mounts,
        needPicture,
      })
      const far = new Set(frames.filter((f) => !next.has(f.id)).map((f) => f.id))
      setCulled((prev) => (sameSet(prev, far) ? prev : far))
    }
    update()
    /* RC-290: while the camera keeps moving (a pan, a wheel zoom) the set stays as it is and is worked out once the
       camera rests, so a pan never boots and drops live pages frame by frame; frames it reveals show their pictures */
    let lastMove = 0
    let settle = 0
    const unsub = useStore.subscribe((s, prev) => {
      /* the store also churns on cursors and presence: only these fields matter */
      const other =
        s.canvas !== prev.canvas ||
        s.activePageId !== prev.activePageId ||
        s.selectedIds !== prev.selectedIds ||
        s.selectedId !== prev.selectedId
      if (!other && s.viewport === prev.viewport) return
      const now = performance.now()
      const moving = !other && now - lastMove < CAMERA_SETTLE_MS
      if (s.viewport !== prev.viewport) lastMove = now
      window.clearTimeout(settle)
      if (moving) settle = window.setTimeout(update, CAMERA_SETTLE_MS)
      else update()
    })
    /* a new picture or a missing build changes which mounts boot for one: also not while the camera moves */
    const unsubSnapshots = subscribeMountSnapshots(() => {
      window.clearTimeout(settle)
      if (performance.now() - lastMove < CAMERA_SETTLE_MS) settle = window.setTimeout(update, CAMERA_SETTLE_MS)
      else update()
    })
    window.addEventListener('resize', update)
    return () => {
      window.clearTimeout(settle)
      unsub()
      unsubSnapshots()
      window.removeEventListener('resize', update)
    }
  }, [stage])
  return culled
}
