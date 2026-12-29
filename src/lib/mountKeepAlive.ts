/**
 * Keep-alive for hidden mount frames.
 *
 * Hiding a frame, or switching to another page, must not unmount a live mount's iframe: that destroys the page's state and makes the
 * next Show reload it from scratch (with its loading shimmer). Instead a hidden mount frame stays
 * mounted, hidden by CSS and paused, for as long as it is among the `MOUNT_KEEP_ALIVE_MAX` most
 * recently hidden. Past that cap the oldest is released, and the last snapshot taken when it was
 * hidden stands in for it until its page has loaded again.
 */
import { hasMountWindow, sendToMount, requestMountSnapshot, setMountPlayback } from './neutralMountBridge'
import { useStore, canEditOpenCanvas } from './store'
import { mountMetaUrl } from './mountBuild'
import { mountBuildsRead, mountPageBuild } from './mountPagePool'

/** The most hidden mount frames that keep a live iframe at once. */
export const MOUNT_KEEP_ALIVE_MAX = 12

export interface KeepAlivePool {
  /** mount frames that have been on screen this session, so there is a live page to keep */
  seen: readonly string[]
  /** hidden mount frames still holding their iframe, most recently hidden first */
  alive: readonly string[]
}

export const EMPTY_KEEP_ALIVE: KeepAlivePool = { seen: [], alive: [] }

export interface KeepAliveFrame {
  id: string
  hidden: boolean
  /** the frame declares a mount */
  mount: boolean
}

/**
 * The pool after this render's frames. Pure; returns `pool` itself when nothing changed, so it can drive
 * a set-state-during-render without looping.
 */
export function reduceKeepAlive(
  pool: KeepAlivePool,
  frames: readonly KeepAliveFrame[],
  max = MOUNT_KEEP_ALIVE_MAX,
): KeepAlivePool {
  const seen = new Set(pool.seen)
  let alive = [...pool.alive]
  const mountIds = new Set<string>()
  for (const f of frames) {
    if (!f.mount) continue
    mountIds.add(f.id)
    if (!f.hidden) {
      seen.add(f.id)
      alive = alive.filter((id) => id !== f.id)
    } else if (seen.has(f.id) && !alive.includes(f.id)) {
      alive.unshift(f.id)
    }
  }
  /* a frame that is gone, or no longer a mount, has nothing to keep */
  for (const id of [...seen]) if (!mountIds.has(id)) seen.delete(id)
  alive = alive.filter((id) => mountIds.has(id))
  /* past the cap the oldest is released; showing it again loads it fresh */
  for (const id of alive.splice(max)) seen.delete(id)
  const same =
    seen.size === pool.seen.length &&
    pool.seen.every((id) => seen.has(id)) &&
    alive.length === pool.alive.length &&
    alive.every((id, i) => id === pool.alive[i])
  return same ? pool : { seen: [...seen], alive }
}

/* ---- snapshots: what stands in for a released frame ---- */

/**
 * The build revision of a mount frame: its `buildId` and how many times Refresh was pressed. Empty until either
 * moves, so the first load keeps its plain URLs. Every cached picture of the page (backdrop, snapshot, tile) is
 * keyed by it; the canvas alone keeps an older picture marked stale until its replacement arrives.
 */
export function mountRevOf(frameId: string): string {
  const st = useStore.getState().mountFrames[frameId]
  return st && (st.buildId || st.reloadNonce) ? `${st.buildId ?? ''}.${st.reloadNonce ?? 0}` : ''
}

/** What a snapshot is a picture of: the page's URL and its build revision. Equal keys mean the same page. */
export function mountSnapshotKey(frameId: string): string {
  const frame = useStore.getState().canvas?.frames.find((f) => f.id === frameId)
  return `${useStore.getState().mountFrames[frameId]?.url ?? ''}|${mountRevOf(frameId)}|${frame?.width ?? ''}x${frame?.height ?? ''}`
}

/** `dpr` is the ratio the page was drawing at; unset for server pictures, retaken only when stale.
 *  `decoded` holds a captured picture's decode for as long as it is the frame's picture. */
const snapshots = new Map<
  string,
  { key: string; url: string; dpr?: number; decoded?: HTMLImageElement; stale?: boolean; retryStopped?: string }
>()
/** frames whose page could not give a picture, with why, keyed like a snapshot so a new build tries again (RC-290) */
const missing = new Map<string, { key: string; why: MountMissing }>()
export type MountMissing = 'unpublished' | 'signin' | 'timeout' | 'nopicture'
const snapshotListeners = new Set<() => void>()

function snapshotsChanged(): void {
  for (const fn of snapshotListeners) fn()
}

/** Called whenever a frame gains or loses its picture, or is found missing (useSyncExternalStore). */
export function subscribeMountSnapshots(listener: () => void): () => void {
  snapshotListeners.add(listener)
  return () => snapshotListeners.delete(listener)
}

const pictureFetches = new Map<string, number>()
const pictureFetchListeners = new Set<() => void>()

export function trackMountPictureFetch(frameId: string): () => void {
  pictureFetches.set(frameId, (pictureFetches.get(frameId) ?? 0) + 1)
  for (const fn of pictureFetchListeners) fn()
  let pending = true
  return () => {
    if (!pending) return
    pending = false
    const count = pictureFetches.get(frameId)!
    if (count === 1) pictureFetches.delete(frameId)
    else pictureFetches.set(frameId, count - 1)
    for (const fn of pictureFetchListeners) fn()
  }
}

export function mountPictureFetching(frameId: string): boolean {
  return pictureFetches.has(frameId)
}

export function subscribeMountPictureProgress(listener: () => void): () => void {
  const offSnapshots = subscribeMountSnapshots(listener)
  pictureFetchListeners.add(listener)
  return () => {
    offSnapshots()
    pictureFetchListeners.delete(listener)
  }
}

/** Why this frame's current page and revision could not give a picture, or null. */
export function mountMissing(frameId: string): MountMissing | null {
  const m = missing.get(frameId)
  return m && m.key === mountSnapshotKey(frameId) ? m.why : null
}

/** The page has no build, never said ready or gave no picture: the frame shows that and boots no picture. */
export function markMountMissing(frameId: string, why: MountMissing): void {
  const key = mountSnapshotKey(frameId)
  if (missing.get(frameId)?.key === key && missing.get(frameId)?.why === why) return
  missing.set(frameId, { key, why })
  snapshotsChanged()
}

/** Leaving the canvas, as a guest does to sign in: what was refused is asked again (RC-445). */
export function forgetSignInMarks(): void {
  for (const [frameId, m] of missing) if (m.why === 'signin') missing.delete(frameId)
}

/** The last picture for this URL; currentOnly excludes old build, revision or size pictures from exports. */
export function getMountSnapshotUrl(frameId: string, currentOnly = false): string | null {
  const snap = snapshots.get(frameId)
  if (currentOnly && mountPictureOutdated(frameId)) return null
  return snap && snap.key.split('|')[0] === mountSnapshotKey(frameId).split('|')[0] ? snap.url : null
}

export function mountPictureOutdated(frameId: string): boolean {
  const snap = snapshots.get(frameId)
  return !!snap && (snap.stale === true || snap.key !== mountSnapshotKey(frameId))
}

/** The picture was taken at a lower ratio than the screen's now, so it is blurry: still shown, and due a retake. */
export function mountPictureStale(frameId: string): boolean {
  const snap = snapshots.get(frameId)
  if (snap?.retryStopped === mountSnapshotKey(frameId)) return false
  if (mountPictureOutdated(frameId)) return true
  const dpr = snap?.dpr
  return dpr !== undefined && dpr < window.devicePixelRatio - 0.01
}

/** A retake that gave no picture: the old one is kept as it is, and no page is booted for it again. */
function keepMountPicture(frameId: string): void {
  const snap = snapshots.get(frameId)
  if (!snap) return
  snapshots.set(frameId, { ...snap, dpr: undefined, retryStopped: mountSnapshotKey(frameId) })
  snapshotsChanged()
}

/** Keep a snapshot of `key`'s page. A picture of a page that is no longer the frame's current one is dropped. */
export function setMountSnapshot(
  frameId: string,
  png: Blob | string,
  key = mountSnapshotKey(frameId),
  dpr = typeof png === 'string' ? undefined : window.devicePixelRatio,
  decoded?: HTMLImageElement,
  stale = false,
): void {
  if (key !== mountSnapshotKey(frameId)) return
  const old = snapshots.get(frameId)
  if (old?.url.startsWith('blob:')) URL.revokeObjectURL(old.url)
  snapshots.set(frameId, { key, url: typeof png === 'string' ? png : URL.createObjectURL(png), dpr, decoded, stale })
  missing.delete(frameId)
  snapshotsChanged()
}

/**
 * RC-720: decode a captured picture before it is published. Culling takes the live page away as soon as the frame has a
 * picture, and an `img` draws nothing until a `src` the browser has not decoded is ready: a blank frame in between.
 */
async function setDecodedSnapshot(frameId: string, png: Blob, key: string, dpr: number): Promise<void> {
  if (key !== mountSnapshotKey(frameId)) return
  const url = URL.createObjectURL(png)
  const image = new Image()
  image.src = url
  /* a picture that cannot be decoded is published as before */
  await image.decode().catch(() => {})
  if (key === mountSnapshotKey(frameId)) setMountSnapshot(frameId, url, key, dpr, image)
  else URL.revokeObjectURL(url)
}

export function clearMountSnapshots(): void {
  for (const snap of snapshots.values()) if (snap.url.startsWith('blob:')) URL.revokeObjectURL(snap.url)
  snapshots.clear()
  missing.clear()
  snapshotsChanged()
}

/**
 * Take a snapshot of a page that has just said `mount:ready`, so a culled or released frame shows a picture, never a
 * shimmer. The answer is kept only for the page and revision it was asked of: a build or Refresh that lands while
 * the capture is in flight makes it late, and it is ignored.
 */
export function captureMountSnapshot(frameId: string, retry = 0): void {
  const key = mountSnapshotKey(frameId)
  const dpr = window.devicePixelRatio
  const page = document.querySelector<HTMLIFrameElement>(`iframe[data-mount-frame="${CSS.escape(frameId)}"]`)
  const build = page ? mountPageBuild(page) : null
  void requestMountSnapshot(frameId, 1, undefined, 'whenUncropped')
    .catch(() => null)
    .then((png): Promise<void> | void => {
      if (png) {
        if (build) void build.then((id) => persistBrowserPicture(frameId, png, key, id))
        return setDecodedSnapshot(frameId, png, key, dpr)
      }
      /* RC-290: a page culled or rebuilt meanwhile is asked again when next ready; one that is up and gives no
         picture is retried, then marked so it frees its picture slot (a new build tries again) */
      const stale = mountPictureStale(frameId)
      if (!answering(frameId, key) || (getMountSnapshotUrl(frameId) && !stale)) return
      if (retry >= SNAPSHOT_RETRIES) {
        if (stale) keepMountPicture(frameId)
        else markMountMissing(frameId, 'nopicture')
      } else
        setTimeout(() => {
          if (answering(frameId, key)) captureMountSnapshot(frameId, retry + 1)
        }, SNAPSHOT_RETRY_MS)
    })
}

const SNAPSHOT_RETRIES = 1
const SNAPSHOT_RETRY_MS = 1_000
const answering = (frameId: string, key: string) =>
  key === mountSnapshotKey(frameId) && hasMountWindow(frameId) && !!useStore.getState().mountFrames[frameId]?.ready

/* ---- hide / show ---- */

/** frames that were playing when hidden, so Show resumes exactly those */
const resumeOnShow = new Set<string>()

/** The frame was hidden: pause its page so it costs nothing, and keep a snapshot in case it is released. */
export function suspendMountFrame(frameId: string): void {
  const st = useStore.getState().mountFrames[frameId]
  if (!st) return
  if (!st.playback.paused) resumeOnShow.add(frameId)
  if (st.capabilities.includes('playback')) setMountPlayback(frameId, { paused: true })
  else sendToMount(frameId, { type: 'host:setPlayback', paused: true })
  captureMountSnapshot(frameId)
}

/** The frame is shown again: resume what was playing. Nothing reloads. */
export function resumeMountFrame(frameId: string): void {
  if (!resumeOnShow.delete(frameId)) return
  const st = useStore.getState().mountFrames[frameId]
  if (st?.capabilities.includes('playback')) setMountPlayback(frameId, { paused: false })
  else sendToMount(frameId, { type: 'host:setPlayback', paused: false })
}

/** Test seam. */
export function resetMountKeepAliveForTests(): void {
  pendingPictures.clear()
  uploadedPictures.clear()
  resumeOnShow.clear()
  clearMountSnapshots()
}

/** A page says ready before it sends its tree, and there is nothing to pick until the tree is here (RC-631). */
export function mountLayersReady(st: { ready: boolean; revision: number } | undefined): boolean {
  return !!st?.ready && st.revision >= 0
}
const uploadedPictures = new Set<string>()
const pendingPictures = new Map<string, Blob>()
function persistBrowserPicture(frameId: string, png: Blob, key: string, buildId: string): void {
  if (!canEditOpenCanvas(useStore.getState()) || png.size > 2 * 1024 * 1024) return
  const identity = `${useStore.getState().canvas?.id}|${frameId}|${key}|${buildId}`
  if (uploadedPictures.has(identity) || pendingPictures.has(identity)) return
  const canvasId = useStore.getState().canvas?.id
  pendingPictures.set(identity, png)
  const drop = () => pendingPictures.delete(identity)
  const current = () => {
    const now = useStore.getState()
    return (
      pendingPictures.get(identity) === png &&
      now.canvas?.id === canvasId &&
      key === mountSnapshotKey(frameId) &&
      canEditOpenCanvas(now) &&
      (mountBuildsRead.get(mountMetaUrl(now.mountFrames[frameId]?.url ?? '') ?? '') ?? buildId) === buildId
    )
  }
  let viewport = useStore.getState().viewport
  const upload = () => {
    if (!current()) return drop()
    const now = useStore.getState()
    const quiet = now.viewport === viewport && now.tool !== 'hand'
    viewport = now.viewport
    if (!quiet) {
      window.setTimeout(upload, 1000)
      return
    }
    void png
      .arrayBuffer()
      .then(async (bytes) => {
        if (!current()) return drop()
        let binary = ''
        for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
        const response = await fetch(`/api/frames/${encodeURIComponent(frameId)}/mount-picture`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ buildId, png: btoa(binary) }),
        })
        if (response.status >= 500) window.setTimeout(upload, 1000)
        else {
          if (response.ok) uploadedPictures.add(identity)
          drop()
        }
      })
      .catch(() => window.setTimeout(upload, 1000))
  }
  window.setTimeout(upload, 1000)
}
