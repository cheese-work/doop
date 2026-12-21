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
import { useStore } from './store'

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
 * keyed by it, so a new build or a Refresh can never show the old build's picture.
 */
export function mountRevOf(frameId: string): string {
  const st = useStore.getState().mountFrames[frameId]
  return st && (st.buildId || st.reloadNonce) ? `${st.buildId ?? ''}.${st.reloadNonce ?? 0}` : ''
}

/** What a snapshot is a picture of: the page's URL and its build revision. Equal keys mean the same page. */
export function mountSnapshotKey(frameId: string): string {
  return `${useStore.getState().mountFrames[frameId]?.url ?? ''}|${mountRevOf(frameId)}`
}

const snapshots = new Map<string, { key: string; url: string }>()
/** frames whose page could not give a picture, with why, keyed like a snapshot so a new build tries again (RC-290) */
const missing = new Map<string, { key: string; why: MountMissing }>()
export type MountMissing = 'unpublished' | 'timeout' | 'nopicture'
const snapshotListeners = new Set<() => void>()
let snapshotVersion = 0

function snapshotsChanged(): void {
  snapshotVersion++
  for (const fn of snapshotListeners) fn()
}

/** Called whenever a frame gains or loses its picture, or is found missing (useSyncExternalStore). */
export function subscribeMountSnapshots(listener: () => void): () => void {
  snapshotListeners.add(listener)
  return () => snapshotListeners.delete(listener)
}

export const mountSnapshotsVersion = (): number => snapshotVersion

/** Why this frame's current page and revision could not give a picture, or null. */
export function mountMissing(frameId: string): MountMissing | null {
  const m = missing.get(frameId)
  return m && m.key === mountSnapshotKey(frameId) ? m.why : null
}

/** The frame's page has no build (`unpublished`), never said ready (`timeout`) or gave no picture (`nopicture`): it
 *  shows that, and boots no picture. */
export function markMountMissing(frameId: string, why: MountMissing): void {
  const key = mountSnapshotKey(frameId)
  if (missing.get(frameId)?.key === key && missing.get(frameId)?.why === why) return
  missing.set(frameId, { key, why })
  snapshotsChanged()
}

/** The object URL of the last snapshot taken of this frame's current page and revision, or null. */
export function getMountSnapshotUrl(frameId: string): string | null {
  const snap = snapshots.get(frameId)
  return snap && snap.key === mountSnapshotKey(frameId) ? snap.url : null
}

/** Keep a snapshot of `key`'s page. A picture of a page that is no longer the frame's current one is dropped. */
export function setMountSnapshot(frameId: string, png: Blob | string, key = mountSnapshotKey(frameId)): void {
  if (key !== mountSnapshotKey(frameId)) return
  const old = snapshots.get(frameId)
  if (old?.url.startsWith('blob:')) URL.revokeObjectURL(old.url)
  snapshots.set(frameId, { key, url: typeof png === 'string' ? png : URL.createObjectURL(png) })
  missing.delete(frameId)
  snapshotsChanged()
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
  void requestMountSnapshot(frameId, 1, undefined, 'whenUncropped')
    .catch(() => null)
    .then((png) => {
      if (png) {
        setMountSnapshot(frameId, png, key)
        return
      }
      /* RC-290: only a failure of this revision's page while it is still up and ready counts: one culled or rebuilt
         meanwhile is asked again when it is next ready */
      if (!answering(frameId, key) || getMountSnapshotUrl(frameId)) return
      /* a page that answers with no picture must not hold its picture slot: a few tries per revision, then it is
         marked, which frees the slot for the next frame; a new build tries again */
      if (retry >= SNAPSHOT_RETRIES) markMountMissing(frameId, 'nopicture')
      else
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
  resumeOnShow.clear()
  clearMountSnapshots()
}
