import { subscribeWokenMounts, wokenMounts } from '../lib/mountWake'
import { useEffect, useState, type RefObject } from 'react'
import { useStore } from '../lib/store'
import { currentPageCanvas } from '../lib/pages'
import { framesToMount, mountPictureOrder } from '../lib/frameCulling'
import { detectMountUrl } from '../lib/neutralMountBridge'
import { onDevicePixelRatioChange } from '../lib/devicePixelRatio'
import {
  getMountSnapshotUrl,
  mountMissing,
  mountPictureStale,
  mountPictureOutdated,
  subscribeMountSnapshots,
  setMountSnapshot,
  mountRevOf,
} from '../lib/mountKeepAlive'
import { dropParkedMountPages } from '../lib/mountPagePool'
import { loadMountServerSnapshot, staticBackdropUrlFor } from './NeutralMountFrame'
import { parseStaticMountTarget } from '../../shared/mountApps'
import { mountMetaUrl } from '../lib/mountBuild'

/** A camera change this soon after the last one is the same gesture still going (RC-290). */
const CAMERA_SETTLE_MS = 150
const PICTURE_LOOKUPS = 4
const PREVIEW_LOOKUPS = 16
const PICTURE_LOOKUP_MS = 5000

function timedLookupSignal(parent: AbortSignal, timeoutMs: number) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timeout = window.setTimeout(abort, timeoutMs)
  parent.addEventListener('abort', abort, { once: true })
  if (parent.aborted) abort()

  return {
    signal: controller.signal,
    dispose: () => {
      window.clearTimeout(timeout)
      parent.removeEventListener('abort', abort)
    },
  }
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((id) => b.has(id))

/** Ids of the frames that go without an iframe (see frameCulling). Recomputed on a
 *  camera move, a frame change or a selection change, but it only re-renders
 *  when a frame crosses the margin. It lists the culled, not the mounted: a frame
 *  that just appeared has an iframe from its first render instead of one render
 *  later, which a drag started right after drawing depends on. */
export function useCulledFrames(stage: RefObject<HTMLElement | null>) {
  const [picturesPending, setPicturesPending] = useState(true)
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
    const pictureKey = (f: { id: string; width: number; height: number }, url: string) =>
      `${f.id}|${url}|${mountRevOf(f.id)}|${f.width}x${f.height}`
    const checked = new Set<string>()
    const checking = new Set<string>()
    const durable = new Set<string>()
    const lifetime = new AbortController()
    const manifests = new Map<string, Record<string, unknown> | null>()
    const reading = new Set<string>()

    function readManifest(url: string, key: string) {
      reading.add(key)
      const { signal, dispose } = timedLookupSignal(lifetime.signal, PICTURE_LOOKUP_MS)
      void fetch(url, { cache: 'no-store', signal })
        .then(async (response) => {
          if (!response.ok) return null
          const { snapshotPreviews } = await response.json()
          return snapshotPreviews && typeof snapshotPreviews === 'object' ? snapshotPreviews : null
        })
        .catch(() => null)
        .finally(dispose)
        .then((manifest) => {
          if (lifetime.signal.aborted) return
          manifests.set(key, manifest)
          reading.delete(key)
          updateAfterCamera()
        })
    }
    let cursor: { x: number; y: number } | undefined
    let warm: string | null = null
    let held: ReadonlySet<string> = new Set()
    let lastMove = -Infinity
    let settle = 0

    async function lookUp(
      id: string,
      url: string,
      key: string,
      preview: { url: string; fullUrl: string } | null,
    ): Promise<void> {
      const { signal, dispose } = timedLookupSignal(lifetime.signal, PICTURE_LOOKUP_MS)
      const current = () => {
        const frame = useStore.getState().canvas?.frames.find((f) => f.id === id)
        const registered = useStore.getState().mountFrames[id]?.url
        return (
          !signal.aborted &&
          frame &&
          (!registered || registered === url) &&
          detectMountUrl(frame.html) === url &&
          pictureKey(frame, url) === key
        )
      }
      const stored = async () => {
        const response = await fetch(`/api/frames/${encodeURIComponent(id)}/mount-picture`, { signal })
        if (!response.ok || !current()) return
        const blob = await response.blob()
        const image = new Image()
        const objectUrl = URL.createObjectURL(blob)
        try {
          image.src = objectUrl
          await image.decode()
          if (!current() || (getMountSnapshotUrl(id) && !mountPictureOutdated(id))) return
          const stale = response.headers.get('X-Doop-Picture-Stale') === '1'
          if (!stale) durable.add(key)
          setMountSnapshot(id, blob, undefined, undefined, undefined, stale)
        } finally {
          URL.revokeObjectURL(objectUrl)
        }
      }
      const small = async () => {
        if (!preview || getMountSnapshotUrl(id, true)) return false
        const { signal: previewSignal, dispose: disposePreview } = timedLookupSignal(signal, 2500)
        let objectUrl: string | undefined
        try {
          const response = await fetch(preview.url, { signal: previewSignal })
          if (!response.ok || !current()) return false
          objectUrl = URL.createObjectURL(await response.blob())
          const image = new Image()
          image.src = objectUrl
          await image.decode()
          if (!current() || getMountSnapshotUrl(id, true)) return false
          setMountSnapshot(id, objectUrl, undefined, undefined, image, false, preview.fullUrl)
          objectUrl = undefined
          return true
        } finally {
          if (objectUrl) URL.revokeObjectURL(objectUrl)
          disposePreview()
        }
      }
      const published = async () => {
        if (getMountSnapshotUrl(id, true)) return
        const picture = await loadMountServerSnapshot(url, mountRevOf(id), signal)
        if (picture && current() && !getMountSnapshotUrl(id, true)) setMountSnapshot(id, picture)
      }
      try {
        if (!(await small().catch(() => false)) && current()) await Promise.allSettled([stored(), published()])
      } finally {
        dispose()
      }
      checking.delete(key)
      if (lifetime.signal.aborted) return
      checked.add(key)
      setInitialized((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))
      updateAfterCamera()
    }

    function update(dropOnly = false) {
      const el = stage.current
      const s = useStore.getState()
      const frames = currentPageCanvas()?.frames
      if (!el || !frames) return
      const size = { width: el.clientWidth, height: el.clientHeight }
      if (size.width <= 0 || size.height <= 0) return
      const bounds = cursor ? el.getBoundingClientRect() : null
      const pivot = cursor && bounds ? { x: cursor.x - bounds.left, y: cursor.y - bounds.top } : undefined
      const mountFrames = frames.flatMap((f) => {
        const url = detectMountUrl(f.html)
        return url ? [{ ...f, url }] : []
      })
      const mounts = new Set(mountFrames.map((f) => f.id))
      /* of the selected mounts only the focused one is kept: a select-all must not boot every page past the cap */
      const keep = new Set(s.selectedIds.filter((id) => !mounts.has(id) || id === s.selectedId))
      for (const id of wokenMounts().keys()) keep.add(id)
      const pendingPictures = new Set<string>()
      const pictures = new Set<string>()
      const needPicture = new Set<string>()
      let hasUncheckedPictures = false
      const ordered = mountPictureOrder(mountFrames, s.viewport, size, pivot)
      // Keep the viewport and pivot order within each priority group.
      ordered.sort((a, b) => Number(keep.has(b.id)) - Number(keep.has(a.id)))
      for (const frame of ordered) {
        const { id, url } = frame
        // A page variant can only use pictures drawn by its own live mount.
        const registered = s.mountFrames[id]?.url
        if (registered && registered !== url) {
          if (!getMountSnapshotUrl(id) && !mountMissing(id)) needPicture.add(id)
          continue
        }
        const key = pictureKey(frame, url)
        if (!checked.has(key)) {
          hasUncheckedPictures = true
          const target = parseStaticMountTarget(url)
          const metaUrl = target ? mountMetaUrl(url) : null
          const rev = mountRevOf(id)
          const metaKey = metaUrl ? `${metaUrl}|${rev}` : ''
          const waiting = Boolean(metaUrl && !manifests.has(metaKey))
          if (metaUrl && waiting && !dropOnly && !reading.has(metaKey)) readManifest(metaUrl, metaKey)
          const hash = target && manifests.get(metaKey)?.[target.key]
          const fullUrl = staticBackdropUrlFor(url, rev)
          const preview =
            metaUrl && fullUrl && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)
              ? { url: `${metaUrl.slice(0, -'meta.json'.length)}snapshots/${hash}.webp`, fullUrl }
              : null
          if (
            !waiting &&
            !dropOnly &&
            checking.size < (preview ? PREVIEW_LOOKUPS : PICTURE_LOOKUPS) &&
            !checking.has(key)
          ) {
            checking.add(key)
            void lookUp(id, url, key, preview)
          }
          pictures.add(id)
          if (!held.has(id) && !getMountSnapshotUrl(id) && !mountMissing(id)) pendingPictures.add(id)
          if (!held.has(id)) continue
        }
        if (durable.has(key)) pictures.add(id)
        if ((!getMountSnapshotUrl(id) || mountPictureStale(id)) && !mountMissing(id)) needPicture.add(id)
      }
      setPicturesPending(hasUncheckedPictures)
      const next = framesToMount(frames, s.viewport, size, keep, {
        mounts,
        pictures,
        needPicture,
        pendingPictures,
        pivot,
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
    function updateAfterCamera() {
      window.clearTimeout(settle)
      if (performance.now() - lastMove < CAMERA_SETTLE_MS) settle = window.setTimeout(update, CAMERA_SETTLE_MS)
      else update()
    }
    const rememberCursor = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') cursor = { x: event.clientX, y: event.clientY }
    }
    const clearCursor = () => (cursor = undefined)
    const el = stage.current
    el?.addEventListener('pointermove', rememberCursor, true)
    el?.addEventListener('pointerleave', clearCursor)
    update()
    /* RC-290: while the camera keeps moving (a pan, a wheel zoom) the set stays as it is and is worked out once the
       camera rests, so a pan never boots and drops live pages frame by frame; frames it reveals show their pictures */
    const unsub = useStore.subscribe((s, prev) => {
      /* the store also churns on cursors and presence: only these fields matter */
      const other =
        s.canvas !== prev.canvas ||
        s.activePageId !== prev.activePageId ||
        s.selectedIds !== prev.selectedIds ||
        s.selectedId !== prev.selectedId ||
        s.following !== prev.following
      if (s.selectedId !== prev.selectedId) warm = s.selectedId ? prev.selectedId : null
      const pictureChanged =
        s.mountFrames !== prev.mountFrames &&
        Object.keys(s.mountFrames).some((id) => {
          const a = s.mountFrames[id],
            b = prev.mountFrames[id]
          return a?.url !== b?.url || a?.buildId !== b?.buildId || a?.reloadNonce !== b?.reloadNonce
        })
      const cameraMoved = s.viewport !== prev.viewport
      if (!other && !pictureChanged && !cameraMoved) return
      if (cameraMoved) lastMove = performance.now()
      if (other) {
        window.clearTimeout(settle)
        return update()
      }
      updateAfterCamera()
      /* a zoom out still lets go at once of pages it shrinks out of reading size, as before RC-290 */
      if (s.viewport.zoom < prev.viewport.zoom) update(true)
    })
    /* a new picture or a missing build changes which mounts boot for one: also not while the camera moves */
    const unsubSnapshots = subscribeMountSnapshots(updateAfterCamera)
    const unsubWoken = subscribeWokenMounts(() => update())
    const resize = () => update()
    window.addEventListener('resize', resize)
    const offDpr = onDevicePixelRatioChange(() => (dropParkedMountPages(), update()))
    return () => {
      lifetime.abort()
      el?.removeEventListener('pointermove', rememberCursor, true)
      el?.removeEventListener('pointerleave', clearCursor)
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
  const { mountFrames } = useStore.getState()
  for (const f of currentPageCanvas()?.frames ?? []) {
    const url = detectMountUrl(f.html)
    const registered = mountFrames[f.id]?.url
    if (url && (!registered || registered === url) && !initialized.has(f.id)) result.add(f.id)
  }
  return { culledFrames: result, picturesPending }
}
