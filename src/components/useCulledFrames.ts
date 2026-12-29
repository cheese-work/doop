import { subscribeWokenMounts, wokenMounts } from '../lib/mountWake'
import { useEffect, useState, type RefObject } from 'react'
import { useStore } from '../lib/store'
import { currentPageCanvas } from '../lib/pages'
import { framesToMount } from '../lib/frameCulling'
import { detectMountUrl } from '../lib/neutralMountBridge'
import { onDevicePixelRatioChange } from '../lib/devicePixelRatio'
import {
  getMountSnapshotUrl,
  mountMissing,
  mountPictureStale,
  mountPictureOutdated,
  subscribeMountSnapshots,
  setMountSnapshot,
  mountSnapshotKey,
  trackMountPictureFetch,
} from '../lib/mountKeepAlive'
import { dropParkedMountPages } from '../lib/mountPagePool'

/** A camera change this soon after the last one is the same gesture still going (RC-290). */
const CAMERA_SETTLE_MS = 150

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((id) => b.has(id))

/** Ids of the frames that go without an iframe (see frameCulling). Recomputed on a
 *  camera move, a frame change or a selection change, but it only re-renders
 *  when a frame crosses the margin. It lists the culled, not the mounted: a frame
 *  that just appeared has an iframe from its first render instead of one render
 *  later, which a drag started right after drawing depends on. */
export function useCulledFrames(stage: RefObject<HTMLElement | null>): ReadonlySet<string> {
  const [initialized, setInitialized] = useState<ReadonlySet<string>>(() => new Set())
  const [culled, setCulled] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        currentPageCanvas()
          ?.frames.filter((f) => detectMountUrl(f.html))
          .map((f) => f.id),
      ),
  )
  useEffect(() => {
    /* RC-301: the frame focused before this one keeps its page while there is room: its last state gets captured, and
       going back to it is instant */
    const pictureKey = (id: string) =>
      `${id}|${mountSnapshotKey(id)}|${useStore.getState().canvas?.frames.find((f) => f.id === id)?.html ?? ''}`
    const checked = new Set<string>()
    const checking = new Set<string>()
    const durable = new Set<string>()
    const requests = new AbortController()
    let disposed = false
    let warm: string | null = null
    let held: ReadonlySet<string> = new Set()
    function update(dropOnly = false) {
      const el = stage.current
      const s = useStore.getState()
      const frames = currentPageCanvas()?.frames
      if (!el || !frames) return
      /* RC-301: mounts share one live budget, and one with no picture yet boots to have it taken */
      const mounts = new Set(frames.filter((f) => detectMountUrl(f.html)).map((f) => f.id))
      /* Resolve durable browser pictures before allowing cold boots, including the first render. */
      for (const f of frames) {
        const key = pictureKey(f.id)
        if (!mounts.has(f.id) || checked.has(key) || checking.has(key)) continue
        checking.add(key)
        const done = trackMountPictureFetch(f.id)
        void fetch(`/api/frames/${encodeURIComponent(f.id)}/mount-picture`, { signal: requests.signal })
          .then(async (response) => {
            if (!response.ok) return
            const blob = await response.blob()
            if (!disposed && key === pictureKey(f.id)) {
              const image = new Image()
              const url = URL.createObjectURL(blob)
              try {
                image.src = url
                await image.decode()
                if (!disposed && key === pictureKey(f.id)) {
                  const stale = response.headers.get('X-Doop-Picture-Stale') === '1'
                  if (!getMountSnapshotUrl(f.id) || mountPictureOutdated(f.id)) {
                    if (!stale) durable.add(key)
                    setMountSnapshot(f.id, blob, undefined, undefined, undefined, stale)
                  }
                }
              } finally {
                URL.revokeObjectURL(url)
              }
            }
          })
          .catch(() => {})
          .finally(() => {
            checking.delete(key)
            checked.add(key)
            if (!disposed) {
              setInitialized((prev) => new Set(prev).add(f.id))
              update()
            }
            done()
          })
      }
      const needPicture = new Set(
        frames
          .filter((f) => mounts.has(f.id) && checked.has(pictureKey(f.id)) && !f.hidden && !mountMissing(f.id))
          .filter((f) => !getMountSnapshotUrl(f.id) || mountPictureStale(f.id))
          .map((f) => f.id),
      )
      /* of the selected mounts only the focused one is kept: a select-all must not boot every page past the cap */
      const keep = new Set(s.selectedIds.filter((id) => !mounts.has(id) || id === s.selectedId))
      for (const id of wokenMounts().keys()) keep.add(id)
      const pictures = new Set(
        frames
          .filter((f) => mounts.has(f.id) && (!checked.has(pictureKey(f.id)) || durable.has(pictureKey(f.id))))
          .map((f) => f.id),
      )
      const next = framesToMount(frames, s.viewport, { width: el.clientWidth, height: el.clientHeight }, keep, {
        mounts,
        pictures,
        needPicture,
        warm,
        live: s.viewport.zoom > 1 || s.following !== null,
        held,
      })
      held = new Set([...next].filter((id) => mounts.has(id) && (!dropOnly || held.has(id))))
      setCulled((prev) => {
        const far = new Set(frames.filter((f) => !next.has(f.id) || (dropOnly && prev.has(f.id))).map((f) => f.id))
        return sameSet(prev, far) ? prev : far
      })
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
        s.selectedId !== prev.selectedId ||
        s.following !== prev.following
      if (s.selectedId !== prev.selectedId && prev.selectedId) warm = prev.selectedId
      const pictureChanged =
        s.mountFrames !== prev.mountFrames &&
        Object.keys(s.mountFrames).some((id) => {
          const a = s.mountFrames[id],
            b = prev.mountFrames[id]
          return a?.url !== b?.url || a?.buildId !== b?.buildId || a?.reloadNonce !== b?.reloadNonce
        })
      if (!other && !pictureChanged && s.viewport === prev.viewport) return
      const now = performance.now()
      const moving = !other && now - lastMove < CAMERA_SETTLE_MS
      if (s.viewport !== prev.viewport) lastMove = now
      window.clearTimeout(settle)
      if (!moving) return update()
      settle = window.setTimeout(update, CAMERA_SETTLE_MS)
      /* a zoom out still lets go at once of pages it shrinks out of reading size, as before RC-290 */
      if (s.viewport.zoom < prev.viewport.zoom) update(true)
    })
    /* a new picture or a missing build changes which mounts boot for one: also not while the camera moves */
    const unsubSnapshots = subscribeMountSnapshots(() => {
      window.clearTimeout(settle)
      if (performance.now() - lastMove < CAMERA_SETTLE_MS) settle = window.setTimeout(update, CAMERA_SETTLE_MS)
      else update()
    })
    const unsubWoken = subscribeWokenMounts(() => update())
    const resize = () => update()
    window.addEventListener('resize', resize)
    const offDpr = onDevicePixelRatioChange(() => (dropParkedMountPages(), update()))
    return () => {
      disposed = true
      requests.abort()
      window.clearTimeout(settle)
      unsub()
      unsubSnapshots()
      unsubWoken()
      window.removeEventListener('resize', resize)
      offDpr()
      dropParkedMountPages()
    }
  }, [stage])
  const result = new Set(culled)
  for (const f of currentPageCanvas()?.frames ?? [])
    if (detectMountUrl(f.html) && !initialized.has(f.id)) result.add(f.id)
  return result
}
