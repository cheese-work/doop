/**
 * Keep-alive for hidden mount frames.
 *
 * Hiding a frame, or switching to another page, must not unmount a live mount's iframe: that destroys the page's state and makes the
 * next Show reload it from scratch (with its loading shimmer). Instead a hidden mount frame stays
 * mounted, hidden by CSS and paused, for as long as it is among the `MOUNT_KEEP_ALIVE_MAX` most
 * recently hidden. Past that cap the oldest is released, and the last snapshot taken when it was
 * hidden stands in for it until its page has loaded again.
 */
import { sendToMount, requestMountSnapshot, setMountPlayback } from './neutralMountBridge'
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

/** The object URL of the last snapshot taken of this frame's current page and revision, or null. */
export function getMountSnapshotUrl(frameId: string): string | null {
  const snap = snapshots.get(frameId)
  return snap && snap.key === mountSnapshotKey(frameId) ? snap.url : null
}

/** Keep a snapshot of `key`'s page. A picture of a page that is no longer the frame's current one is dropped. */
export function setMountSnapshot(frameId: string, png: Blob, key = mountSnapshotKey(frameId)): void {
  if (key !== mountSnapshotKey(frameId)) return
  const old = snapshots.get(frameId)
  if (old) URL.revokeObjectURL(old.url)
  snapshots.set(frameId, { key, url: URL.createObjectURL(png) })
}

/**
 * Real-path harness probe (CHE-13190 S4 item 6B): a live frame shows no keep-alive picture and the cache is
 * module-private, so a page that opted in (`__doopS4Harness`, set by the harness before the app loads) gets a read of
 * one frame's current snapshot URL. An ordinary session never sets the flag, so it carries no probe.
 */
export function installMountSnapshotProbe(target: object): void {
  const t = target as { __doopS4Harness?: boolean; __doopMountSnapshotUrl?: (frameId: string) => string | null }
  if (t.__doopS4Harness === true) t.__doopMountSnapshotUrl = (frameId) => getMountSnapshotUrl(frameId)
}
if (typeof window !== 'undefined') installMountSnapshotProbe(window)

export function clearMountSnapshots(): void {
  for (const snap of snapshots.values()) URL.revokeObjectURL(snap.url)
  snapshots.clear()
}

/**
 * Take a snapshot of a page that has just said `mount:ready`, so a culled or released frame shows a picture, never a
 * shimmer. The answer is kept only for the page and revision it was asked of: a build or Refresh that lands while
 * the capture is in flight makes it late, and it is ignored.
 */
export function captureMountSnapshot(frameId: string): void {
  const key = mountSnapshotKey(frameId)
  void requestMountSnapshot(frameId, 1, undefined, 'whenUncropped').then((png) => {
    if (png) setMountSnapshot(frameId, png, key)
  })
}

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
