import { subscribeWokenMounts, wokenMounts } from '../lib/mountWake'
import {
  useCallback,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from 'react'
import { useStore } from '../lib/store'
import { useWiring } from '../lib/mountLibrary'
import {
  canSwitchMountScreen,
  cancelMountInlineTextEdit,
  commitMountInlineTextEdit,
  computeCanvasScaleCompensation,
  detectMountUrl,
  emptyMountState,
  findMountNode,
  installMountBridge,
  mountPageBackground,
  registerMountCanvasSync,
  registerMountWindow,
  requestMountSnapshot,
  resetMountForReload,
  sendToMount,
  setMountOffStage,
  setMountViewportCrop,
  switchMountScreen,
  updateMountInlineTextEdit,
  type MountBounds,
  type MountInlineEdit,
  type MountNode,
  type MountViewportCrop,
} from '../lib/neutralMountBridge'
import { MOUNT_PAGE_PROTOCOL } from '../../shared/mountPage'
import { isExternalMountUrl, mountSandboxFlags, useMountOrigin } from '../lib/useMountOrigin'
import { installMountFollow } from '../lib/mountFollow'
import { computeMountViewportCrop, mountCropNeedsResend, mountVisiblePart } from '../lib/mountViewportCrop'
import { FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY, counterZoom, isConstrainedWebKit } from '../lib/layoutZoom'
import { describeMount, fetchBuildId, mountMetaUrl, probePreview, withBuildId } from '../lib/mountBuild'
import {
  dropParkedMountPages,
  mountBuildsRead,
  recordMountPageBuild,
  makeRoomForMountPage,
  parkMountPage,
  takeMountPage,
} from '../lib/mountPagePool'
import {
  getMountSnapshotUrl,
  markMountMissing,
  mountMissing,
  subscribeMountSnapshots,
  mountRevOf,
  setMountSnapshot,
  type MountMissing,
} from '../lib/mountKeepAlive'
import { MAX_LIVE_MOUNTS } from '../lib/frameCulling'
import { isMountBooting } from '../lib/mountBootQueue'
import { mountPageHoldsWork } from '../lib/mountPageWork'
import { isTabAsleep, useTabAsleep } from '../lib/tabSleep'
import { cn } from '@/lib/utils'
import { useT } from '../lib/i18n'
import { authClient } from '../lib/auth'
import { MOUNT_LOADING, mountLoadPhase, type MountLoadPhase } from '../lib/mountLoading'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { useMountDprReload } from './useMountDprReload'

/* the canvas's selection blue, shared with the frame's own hover and selection outlines */
const SELECT_BLUE = '#3c82f6'

/**
 * Derive a pre-rendered server 2x PNG backdrop URL for same-origin `/api/mounts/<app>/?screen=X` or `?preview=X`
 * mounts so initial overview paint is instant (<100ms), Safari (macOS + iOS) renders all Compose frames cleanly
 * without requiring WasmGC/WebGL on load, and async composeResources icons are guaranteed 100% loaded.
 */
const staticBackdropProbe = new Map<string, 'ok' | 'missing'>()

export function parseStaticMountTarget(mountUrl: string): { dir: string; key: string } | null {
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
    const u = new URL(mountUrl, base)
    if (!u.pathname.startsWith('/api/mounts/')) return null
    /* Standalone component pop-outs (?component=...) render a single isolated composable, never the full
       screen snapshot, so they must bypass static screen backdrops completely. */
    if (u.searchParams.get('component')) return null
    const isHtml = u.pathname.endsWith('.html')
    const dir = isHtml
      ? u.pathname.slice(0, u.pathname.lastIndexOf('/') + 1)
      : u.pathname.endsWith('/')
        ? u.pathname
        : `${u.pathname}/`
    const key =
      u.searchParams.get('screen') ||
      u.searchParams.get('preview') ||
      (isHtml ? u.pathname.slice(u.pathname.lastIndexOf('/') + 1, -5) : '')
    if (!key || !/^[a-zA-Z0-9._-]+$/.test(key)) return null
    return { dir, key }
  } catch {
    return null
  }
}

function backdropKeyFor(frameId: string, mountUrl: string, rev: string): string {
  return `${frameId}|${mountUrl}|${rev}`
}

export function getMountBackdropUrl(frameId: string, mountUrl: string): string | null {
  const rev = mountRevOf(frameId)
  const cached = backdropCache.get(backdropKeyFor(frameId, mountUrl, rev))
  if (cached) return cached
  const staticUrl = staticBackdropUrlFor(mountUrl, rev)
  return staticUrl && staticBackdropProbe.get(staticUrl) === 'ok' ? staticUrl : null
}

/** The server's picture of the frame's screen (`<mount dir>/snapshots/<Screen>.png`), asked once per url and revision
 *  while the frame has none: it becomes the frame's snapshot, so it shows without booting (CHE-13184, RC-290). */
export function useMountServerSnapshot(frameId: string, mountUrl: string | null): void {
  const buildId = useStore((s) => s.mountFrames[frameId]?.buildId ?? null)
  const reloadNonce = useStore((s) => s.mountFrames[frameId]?.reloadNonce ?? 0)
  const rev = buildId || reloadNonce ? `${buildId ?? ''}.${reloadNonce}` : ''
  const staticUrl = mountUrl ? staticBackdropUrlFor(mountUrl, rev) : null
  useEffect(() => {
    if (!staticUrl || staticBackdropProbe.get(staticUrl) === 'missing') return
    const take = () => {
      if (!getMountSnapshotUrl(frameId)) setMountSnapshot(frameId, staticUrl)
    }
    if (staticBackdropProbe.get(staticUrl) === 'ok') return take()
    let alive = true
    const img = new Image()
    img.onload = () => {
      staticBackdropProbe.set(staticUrl, 'ok')
      if (alive) take()
    }
    img.onerror = () => staticBackdropProbe.set(staticUrl, 'missing')
    img.src = staticUrl
    return () => {
      alive = false
    }
  }, [frameId, staticUrl])
}

function staticBackdropUrlFor(mountUrl: string, rev = ''): string | null {
  const target = parseStaticMountTarget(mountUrl)
  if (!target) return null
  return `${target.dir}snapshots/${encodeURIComponent(target.key)}.png${rev ? `?rev=${encodeURIComponent(rev)}` : ''}`
}

/**
 * Serialize cold Wasm/WebGL iframe boots so initial page load never spawns 8 concurrent ~150 MB Wasm runtimes
 * at once (which triggers an instant iOS Safari Jetsam OOM crash). Constrained WebKit boots 1 cold iframe at a time;
 * desktop caps at 2 while backdrops are captured.
 */
const activeColdMounts = new Set<string>()
const coldMountWaiters: Array<{ key: string; grant: () => void }> = []

function coldMountLimit(): number {
  return isConstrainedWebKit() ? 1 : 2
}

function pumpColdMountQueue() {
  const limit = coldMountLimit()
  while (activeColdMounts.size < limit && coldMountWaiters.length > 0) {
    const next = coldMountWaiters.shift()!
    if (activeColdMounts.has(next.key)) continue
    activeColdMounts.add(next.key)
    next.grant()
  }
}

function requestColdMountSlot(key: string, grant: () => void): () => void {
  if (activeColdMounts.has(key)) {
    grant()
    return () => releaseColdMountSlot(key)
  }
  if (activeColdMounts.size < coldMountLimit()) {
    activeColdMounts.add(key)
    grant()
    return () => releaseColdMountSlot(key)
  }
  const waiter = { key, grant }
  coldMountWaiters.push(waiter)
  return () => {
    const idx = coldMountWaiters.indexOf(waiter)
    if (idx !== -1) coldMountWaiters.splice(idx, 1)
    releaseColdMountSlot(key)
  }
}

function releaseColdMountSlot(key: string) {
  if (!activeColdMounts.delete(key)) return
  /* Give iOS WebKit a brief GC window to reclaim Wasm linear memory & WebGL backing textures before booting the next frame. */
  const delay = isConstrainedWebKit() ? 180 : 40
  window.setTimeout(pumpColdMountQueue, delay)
}

function applyStyle(el: HTMLElement, was: CSSProperties, now: CSSProperties) {
  const [before, after] = [was, now] as Record<string, unknown>[]
  for (const key of Object.keys({ ...was, ...now })) {
    const v = after![key]
    if (v !== before![key])
      Object.assign(el.style, { [key]: typeof v === 'number' && key !== 'zoom' ? `${v}px` : (v ?? '') })
  }
}

/** Ends the page on unmount so WebKit reclaims its memory at once: the page's bridge drops the WebGL contexts on `pagehide`. */
function releaseMountIframe(el: HTMLIFrameElement | null) {
  if (!el) return
  try {
    el.src = 'about:blank'
  } catch {
    /* ignore detached iframe errors */
  }
}

/** Full-frame PNG backdrop cache per (frameId|url) so deep-zoom pan never clips white and inactive frames avoid WebGL compositing jank. */
const backdropCache = new Map<string, string>()
const backdropQueue: Array<{ frameId: string; key: string; onReady: (url: string) => void }> = []
let backdropBusy = false

function pumpBackdropQueue() {
  if (backdropBusy) return
  const next = backdropQueue.shift()
  if (!next) return
  const cached = backdropCache.get(next.key)
  if (cached) {
    next.onReady(cached)
    pumpBackdropQueue()
    return
  }
  backdropBusy = true
  const captureScale = isConstrainedWebKit() ? 1.5 : 2
  void requestMountSnapshot(next.frameId, captureScale, undefined, 'skipIfCropped')
    .then((blob) => {
      if (!blob) return
      const prev = backdropCache.get(next.key)
      const url = URL.createObjectURL(blob)
      backdropCache.set(next.key, url)
      if (prev) URL.revokeObjectURL(prev)
      next.onReady(url)
    })
    .finally(() => {
      backdropBusy = false
      window.setTimeout(pumpBackdropQueue, 80)
    })
}

function enqueueBackdropCapture(frameId: string, key: string, onReady: (url: string) => void, force = false) {
  if (!force) {
    const cached = backdropCache.get(key)
    if (cached) {
      onReady(cached)
      return
    }
  }
  if (backdropQueue.some((item) => item.key === key)) return
  backdropQueue.push({ frameId, key, onReady })
  pumpBackdropQueue()
}

function isSurfaceOnStage(surface: HTMLElement): boolean {
  const frameEl = surface.parentElement
  if (!frameEl) return true
  const rect = frameEl.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  const stage = frameEl.closest('.stage')?.getBoundingClientRect()
  const { left, top, right, bottom } = stage ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
  return rect.right > left - 80 && rect.left < right + 80 && rect.bottom > top - 80 && rect.top < bottom + 80
}

/** The frame's loading line: loading, then still loading, then (only past a long ceiling) failed with Retry. The clock
    starts when the page starts loading (`running`) and restarts with every new load (`loadKey`). */
function MountLoadingMessage({
  running,
  external,
  onRetry,
}: {
  running: boolean
  external: boolean
  onRetry: () => void
}) {
  const t = useT()
  const [phase, setPhase] = useState<MountLoadPhase>('loading')
  useEffect(() => {
    if (!running) return
    const started = Date.now()
    const tick = () => setPhase(mountLoadPhase(Date.now() - started))
    const timers = [MOUNT_LOADING.slowMs, MOUNT_LOADING.failMs].map((ms) => window.setTimeout(tick, ms))
    return () => {
      for (const id of timers) window.clearTimeout(id)
    }
  }, [running])
  if (!running || phase === 'loading') return <span>{t('preview.frameLoading')}</span>
  if (phase === 'slow') return <span data-mount-loading-slow="">{t('preview.frameSlow')}</span>
  return (
    <span className="flex flex-col items-center gap-2 text-center" data-mount-loading-failed="">
      <span>{t('preview.frameFailed')}</span>
      <span className="text-ink-faint">
        {t('preview.frameFailedHint', { seconds: Math.round(MOUNT_LOADING.failMs / 1000) })}
        {external && ' ' + t('preview.finalUrlHint')}
      </span>
      <Button
        size="sm"
        data-testid="mount-loading-retry"
        className="pointer-events-auto"
        /* a press on Retry is not a press on the frame: it neither selects nor starts a drag */
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onRetry()
        }}
      >
        {t('preview.frameRetry')}
      </Button>
    </span>
  )
}

function MountLoading({
  ready,
  running,
  loadKey,
  external,
  onRetry,
}: {
  ready: boolean
  running: boolean
  loadKey: string
  external: boolean
  onRetry: () => void
}) {
  return (
    <div
      data-testid="mount-loading"
      role="status"
      aria-hidden={ready}
      className={cn(
        /* above the frame's pointer shield, so Retry can be pressed; the rest of it lets the pointer through */
        'pointer-events-none absolute inset-0 z-[3] flex items-center justify-center bg-sub px-4 text-caption text-ink-soft transition-[opacity,visibility] duration-150 motion-reduce:transition-none',
        ready ? 'invisible opacity-0' : 'opacity-100',
      )}
    >
      {!ready && <MountLoadingMessage key={loadKey} running={running} external={external} onRetry={onRetry} />}
    </div>
  )
}

/** A refused preview (RC-445): a guest gets the sign-in form, a lapsed session a reload that asks for it. */
export function MountSignIn() {
  const t = useT()
  return (
    <Button
      size="sm"
      className="pointer-events-auto mt-1"
      /* a press on Sign in is not a press on the frame: it neither selects nor starts a drag */
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        void authClient.getSession().then(({ data }) => {
          if (data) location.reload()
          else useStore.getState().setSignInRequired(true)
        })
      }}
    >
      {t('auth.signIn')}
    </Button>
  )
}

type PreviewError = Extract<MountMissing, 'unpublished' | 'signin' | 'timeout'>

/** Shown in place of the iframe when the preview is an error, so the canvas never shows raw `{"error":"not_found"}`. */
function MountPreviewError({ url, why }: { url: string; why: PreviewError }) {
  const t = useT()
  const target = describeMount(url)
  return (
    <div
      data-testid="mount-not-published"
      role="alert"
      className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-sub p-4 text-center text-caption text-ink-soft"
    >
      <p className="font-medium text-ink">
        {why === 'signin'
          ? t('preview.signInToSee')
          : why === 'unpublished'
            ? t('preview.notPublished', { target })
            : t('preview.notLoaded', { target })}
      </p>
      {why === 'signin' ? <MountSignIn /> : <p>{t('preview.notPublishedHint')}</p>}
    </div>
  )
}

/**
 * Whether the preview itself is an error (CHE-13350): its url is asked once per frame url and build revision (a 401/403,
 * a 404/410 of any type, or a JSON/plain-text body), and the iframe's load reports a JSON/plain-text document too
 * (`latch`; it has no status, so it reads "did not load" until the probe says why). The latch is keyed by url and
 * revision, so a manual refresh or a new build tries the frame again; while it holds the preview is asked every poll
 * interval and the latch clears once it answers a page. `meta.json` plays no part: a legacy HTML-only mount has none and
 * still works. An unreachable host never latches.
 */
function usePreviewError(url: string, rev: string, buildId: string | null, enabled: boolean) {
  const key = `${url}|${rev}`
  const [latched, setLatched] = useState<{ key: string; why: PreviewError } | null>(null)
  const why = latched?.key === key ? latched.why : null
  const failed = why !== null
  useEffect(() => {
    if (!enabled) return
    const ctl = new AbortController()
    const ask = () =>
      void probePreview(withBuildId(url, buildId), fetch, ctl.signal).then((state) => {
        if (ctl.signal.aborted || state === 'unknown') return
        if (state === 'serves') return setLatched((cur) => (cur?.key === key ? null : cur))
        const next = state === 'auth' ? 'signin' : 'unpublished'
        setLatched((cur) => (cur?.key === key && cur.why === next ? cur : { key, why: next }))
      })
    ask()
    const timer = failed ? window.setInterval(ask, MOUNT_BUILD_POLL_MS) : 0
    return () => {
      ctl.abort()
      window.clearInterval(timer)
    }
  }, [enabled, key, url, buildId, failed])
  return { why, latch: () => setLatched((cur) => (cur?.key === key ? cur : { key, why: 'timeout' })) }
}

/** Keep the store's mount entry in step with the frame's HTML: created synchronously in layout so fast cached iframes never drop mount:ready/mount:tree on canvas switch. */
export function useMountDetection(frameId: string, html: string): string | null {
  const url = detectMountUrl(html)
  useLayoutEffect(() => {
    installMountBridge()
    installMountFollow()
    const store = useStore.getState()
    const current = store.mountFrames[frameId]
    if (!url) {
      if (current) store.setMountFrame(frameId, null)
      return
    }
    if (current?.url !== url) store.setMountFrame(frameId, emptyMountState(url))
  }, [frameId, url])
  return url
}

/** The same budget culling gives out, so hidden frames and other pages' kept pages count against it too (RC-301) */
export const MAX_DESKTOP_LIVE_MOUNTS = MAX_LIVE_MOUNTS
const desktopLiveSlots = new Map<string, number>()
const desktopLiveListeners = new Set<() => void>()
let desktopLiveSeq = 0
let desktopLiveCanvasId: string | null = null

function notifyDesktopLiveSlots() {
  for (const fn of desktopLiveListeners) fn()
}

function subscribeDesktopLiveSlots(listener: () => void): () => void {
  desktopLiveListeners.add(listener)
  return () => desktopLiveListeners.delete(listener)
}

export function resetDesktopLiveSlotsForTests() {
  desktopLiveSlots.clear()
  desktopLiveSeq = 0
  desktopLiveCanvasId = null
  notifyDesktopLiveSlots()
}

export function desktopLiveSlotCount(): number {
  return desktopLiveSlots.size
}

export function hasDesktopLiveSlot(key: string): boolean {
  return desktopLiveSlots.has(key)
}

/**
 * Acquire a desktop live-mount slot within the cap, preferring to evict the least recent page outside boot.
 * Resets cleanly whenever the active canvas changes and notifies subscribed frames so evicted iframes unmount.
 */
export function acquireDesktopLiveSlot(
  key: string,
  wanted: boolean,
  pinnedKeys?: ReadonlySet<string>,
  allowEvict = true,
): boolean {
  const curCanvasId = useStore.getState().canvas?.id ?? null
  let changed = false
  if (curCanvasId !== desktopLiveCanvasId) {
    if (desktopLiveSlots.size > 0) changed = true
    desktopLiveSlots.clear()
    desktopLiveCanvasId = curCanvasId
  }
  if (!wanted) {
    if (changed) notifyDesktopLiveSlots()
    return desktopLiveSlots.has(key)
  }
  if (desktopLiveSlots.has(key)) {
    desktopLiveSlots.set(key, ++desktopLiveSeq)
    if (changed) notifyDesktopLiveSlots()
    return true
  }
  /* the focused frame's page is never the one let go */
  const focusedKey = `${useStore.getState().selectedId}|`
  while (allowEvict && desktopLiveSlots.size >= MAX_DESKTOP_LIVE_MOUNTS) {
    let oldestKey: string | null = null
    let oldestSeq = Infinity
    let oldestOutsideBoot: string | null = null
    let oldestOutsideBootSeq = Infinity
    for (const [k, seq] of desktopLiveSlots) {
      if (pinnedKeys?.has(k) || k.startsWith(focusedKey)) continue
      if (seq < oldestSeq) {
        oldestSeq = seq
        oldestKey = k
      }
      const frameId = k.split('|', 1)[0]!
      if (!isMountBooting(frameId) && seq < oldestOutsideBootSeq) {
        oldestOutsideBootSeq = seq
        oldestOutsideBoot = k
      }
    }
    /* A boot completion lets the queue admit another frame. Keep any other boot in progress when possible. */
    const evicted = oldestOutsideBoot ?? oldestKey
    if (!evicted) break
    desktopLiveSlots.delete(evicted)
    changed = true
  }
  if (desktopLiveSlots.size < MAX_DESKTOP_LIVE_MOUNTS) {
    desktopLiveSlots.set(key, ++desktopLiveSeq)
    changed = true
    notifyDesktopLiveSlots()
    return true
  }
  if (changed) notifyDesktopLiveSlots()
  return false
}

function releaseDesktopLiveSlot(key: string) {
  if (desktopLiveSlots.delete(key)) notifyDesktopLiveSlots()
}

export function useDesktopLiveSlot(key: string, wanted: boolean, priorityBump: boolean): boolean {
  const slotState = useSyncExternalStore(
    subscribeDesktopLiveSlots,
    () => (desktopLiveSlots.has(key) ? 2 : desktopLiveSlots.size < MAX_DESKTOP_LIVE_MOUNTS ? 1 : 0),
    () => 0,
  )
  useEffect(() => {
    if (!wanted) return
    acquireDesktopLiveSlot(key, true)
  }, [key, wanted, priorityBump])
  useEffect(() => {
    if (!wanted || slotState !== 1) return
    acquireDesktopLiveSlot(key, true, undefined, false)
  }, [key, wanted, slotState])
  useEffect(() => {
    return () => {
      releaseDesktopLiveSlot(key)
    }
  }, [key])
  return slotState === 2
}

/** Tracks whether Cmd (macOS) or Ctrl (Windows/Linux) is currently held for hover ruler inspection. */
function useModKeyHeld(): boolean {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => setHeld(e.metaKey || e.ctrlKey)
    const clear = () => setHeld(false)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    window.addEventListener('blur', clear)
    document.addEventListener('visibilitychange', clear)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      window.removeEventListener('blur', clear)
      document.removeEventListener('visibilitychange', clear)
    }
  }, [])
  return held
}

/** How often a visible mount asks its `meta.json` whether GitHub/X99 published a newer build. */
export const MOUNT_BUILD_POLL_MS = 15_000

/**
 * Follow the build of a hosted mount (`/api/mounts/apps/<app>/<branch>/…`): `meta.json`'s `buildId` is read on an
 * interval while the tab is visible and again on focus. The first answer is the baseline; when it later advances
 * the id goes to the store, which reloads the iframe with `?v=<buildId>`. Only the frame that owns the bridge polls.
 * A manual refresh (`reloadNonce`) checks at once and reloads the iframe even when the build has not moved.
 */
function useMountBuildRefresh(
  frameId: string,
  url: string,
  enabled: boolean,
  iframe: RefObject<HTMLIFrameElement | null>,
) {
  const metaUrl = mountMetaUrl(url)
  const reloadNonce = useStore((s) => s.mountFrames[frameId]?.reloadNonce ?? 0)
  const seen = useRef<string | null>(null)
  const handledNonce = useRef(reloadNonce)
  const check = useCallback(
    async (signal?: AbortSignal): Promise<boolean> => {
      if (!metaUrl) return false
      const id = await fetchBuildId(metaUrl, fetch, signal)
      if (!id || signal?.aborted) return false
      const el = iframe.current // may be a kept page (RC-447), on an older build than this frame last saw
      const baseline = el?.getAttribute('data-mount-build') ?? seen.current
      seen.current = id
      mountBuildsRead.set(metaUrl, id)
      if (id === baseline) return false
      const advanced = baseline !== null
      if (el) recordMountPageBuild(el, id)
      if (advanced) el?.setAttribute('data-mount-build', id) // only a reload makes the page safe to reuse
      if (advanced) resetMountForReload(frameId, { buildId: id })
      if (advanced) dropParkedMountPages() // the ones booted before the publish carry no `v`
      return advanced
    },
    [metaUrl, frameId, iframe],
  )
  useEffect(() => {
    seen.current = null
  }, [metaUrl])
  useEffect(() => {
    if (!enabled || !metaUrl) return
    const ctl = new AbortController()
    const poll = () => {
      if (document.visibilityState !== 'hidden') void check(ctl.signal)
    }
    poll()
    const timer = window.setInterval(poll, MOUNT_BUILD_POLL_MS)
    window.addEventListener('focus', poll)
    document.addEventListener('visibilitychange', poll)
    return () => {
      ctl.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', poll)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [enabled, metaUrl, check])
  useEffect(() => {
    if (!enabled || reloadNonce === handledNonce.current) return
    handledNonce.current = reloadNonce
    dropParkedMountPages()
    void check().then((advanced) => {
      const el = iframe.current
      if (advanced || !el) return
      /* the build did not move (or there is no meta.json): reload the page as it is */
      resetMountForReload(frameId)
      el.setAttribute('src', withBuildId(url, useStore.getState().mountFrames[frameId]?.buildId ?? null))
    })
  }, [enabled, reloadNonce, check, frameId, iframe, url])
}

/** After the last camera change the crop is worked out this long later... */
const CROP_SETTLE_MS = 30
/** ...but never later than this after the first change nobody has acted on yet, so a long pan keeps up. */
const CROP_MAX_WAIT_MS = 100
/** A crop sent because the camera reached the guard near an edge follows the last one by at least this long. */
const CROP_MIN_GAP_MS = 50

/**
 * Live client crop (`host:setViewportCrop`) for a mount that advertises `viewportCrop`: above 100% the mount draws only
 * the part of the frame on the stage, plus an overhang, at a scale that is never below the camera's zoom, so it stays
 * sharp and keeps playing with no server round trip. The hook only says which crop it wants; the bridge's crop
 * controller posts it and records `appliedCrop`, which is what the frame lays itself out from.
 */
function useLiveClientCrop(
  frameId: string,
  surface: HTMLElement | null,
  frameX: number | undefined,
  frameY: number | undefined,
  width: number,
  height: number,
  enabled: boolean,
) {
  const active = enabled && surface !== null && width > 0 && height > 0
  useEffect(() => {
    if (!active) return
    const frameEl = surface.parentElement
    if (!frameEl) return
    let alive = true
    let timer = 0
    let firstPending = 0
    /* the crop last asked for: the next one is sent only when the camera has moved enough to need it */
    let wanted: MountViewportCrop | null = null
    let lastSentAt = 0
    let stage: { width: number; height: number } | undefined

    /** what the camera wants right now: the crop, the part of the frame on stage, and the zoom */
    const measure = () => {
      const stageEl = frameEl.closest('.stage') as HTMLElement | null
      const vp = useStore.getState().viewport
      const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1
      let input: Parameters<typeof computeMountViewportCrop>[0]
      if (stageEl && typeof frameX === 'number' && typeof frameY === 'number') {
        input = {
          frameRect: { x: frameX, y: frameY, width, height },
          viewport: vp,
          stage: { width: stageEl.clientWidth, height: stageEl.clientHeight },
          dpr,
        }
      } else {
        const rect = frameEl.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return null
        const stageRect = stageEl
          ? stageEl.getBoundingClientRect()
          : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
        input = {
          frameRect: { x: 0, y: 0, width, height },
          viewport: { x: rect.left - stageRect.left, y: rect.top - stageRect.top, zoom: rect.width / width },
          stage: { width: stageRect.width, height: stageRect.height },
          dpr,
        }
      }
      stage = input.stage
      return { next: computeMountViewportCrop(input), visible: mountVisiblePart(input), zoom: input.viewport.zoom }
    }
    const needsSend = (m: NonNullable<ReturnType<typeof measure>>) =>
      !wanted || !m.next || !m.visible || mountCropNeedsResend(wanted, m.next, m.visible, m.zoom)

    const settle = () => {
      firstPending = 0
      if (!alive) return
      const m = measure()
      if (!m) return
      if (!m.next || !m.visible) {
        if (wanted) {
          wanted = null
          lastSentAt = Date.now()
          setMountViewportCrop(frameId, null)
        }
        return
      }
      if (!needsSend(m)) return
      wanted = m.next
      lastSentAt = Date.now()
      setMountViewportCrop(frameId, m.next, stage)
    }

    const schedule = () => {
      const now = Date.now()
      if (!firstPending) firstPending = now
      /* the settle delay, cut short at the max wait; and when the visible part has reached the guard near a crop
         edge the new crop should not wait for the pan to pause, only for the minimum gap since the last one */
      let delay = Math.min(CROP_SETTLE_MS, firstPending + CROP_MAX_WAIT_MS - now)
      const m = wanted ? measure() : null
      if (m && m.next && m.visible && needsSend(m)) delay = Math.min(delay, lastSentAt + CROP_MIN_GAP_MS - now)
      window.clearTimeout(timer)
      timer = window.setTimeout(settle, Math.max(0, delay))
    }
    schedule()
    const unsub = useStore.subscribe((s, prev) => {
      if (s.viewport !== prev.viewport) schedule()
    })
    return () => {
      alive = false
      unsub()
      window.clearTimeout(timer)
    }
  }, [frameId, surface, active, frameX, frameY, width, height])

  /* the gate closing (hidden, off stage, no live iframe, reload) or the frame going away takes the crop back */
  useEffect(() => {
    if (!enabled) setMountViewportCrop(frameId, null)
  }, [frameId, enabled])
  useEffect(
    () => () => {
      setMountViewportCrop(frameId, null)
    },
    [frameId],
  )
}

/**
 * The live mount: a sandboxed iframe on the declared URL. `register` ties its window to the frame so the
 * bridge can accept its messages (matched on `event.source`) and send to it.
 */
export function NeutralMountFrame({
  frameId,
  url,
  title,
  x,
  y,
  width,
  height,
  layoutZoom,
  selected = false,
  hidden = false,
  register = true,
  cropEnabled = true,
  onLoad,
  className,
  style,
}: {
  frameId: string
  url: string
  title: string
  x?: number
  y?: number
  width: number
  height: number
  layoutZoom?: number
  selected?: boolean
  /** True when the frame is hidden in the Layers panel: suppresses backdrops. */
  hidden?: boolean
  /** False for a second view of the same frame (the player): it plays, and takes no part in the bridge. */
  register?: boolean
  /** False where the frame's on-screen box is not its design box scaled (a rotated frame): no deep-zoom crop. */
  cropEnabled?: boolean
  onLoad?: () => void
  className?: string
  style?: CSSProperties
}) {
  const storeHidden = useStore((s) => Boolean(s.canvas?.frames.find((f) => f.id === frameId)?.hidden))
  const isHidden = hidden || storeHidden
  const ready = useStore((s) => s.mountFrames[frameId]?.ready ?? false)
  /* Unified canvas tools: Select (V) = inspect/select, Hand (H) = live interact (unless holding Space to pan). While following a
     peer the mount shows their session (mountFollow.ts), so it is watched, not played: Hand pans as it does elsewhere. */
  const interact = useStore((s) => s.tool === 'hand' && !s.panMode && !s.following)
  const selectedNodeId = useStore((s) => s.mountFrames[frameId]?.selectedId ?? null)
  const hasNodes = useStore((s) => (s.mountFrames[frameId]?.nodes.length ?? 0) > 0)
  const hasViewportCrop = useStore((s) => s.mountFrames[frameId]?.capabilities.includes('viewportCrop') ?? false)
  /* the crop the mount was last told to draw (written only by the bridge's crop controller) */
  const appliedCrop = useStore((s) => s.mountFrames[frameId]?.appliedCrop ?? null)
  const pendingCrop = useStore((s) => s.mountFrames[frameId]?.pendingCrop ?? null)
  const pendingClear = useStore((s) => s.mountFrames[frameId]?.pendingClear ?? false)
  const grantedWindow = useStore((s) => s.mountFrames[frameId]?.cropWindow ?? null)
  const revision = useStore((s) => s.mountFrames[frameId]?.revision ?? 0)
  /* the frame's identity (live and cold slots keep it across builds) and the key of its pictures, which moves with
     the build revision so a new build or a Refresh starts from no backdrop, and no static snapshot */
  const cacheKey = `${frameId}|${url}`
  const buildId = useStore((s) => s.mountFrames[frameId]?.buildId ?? null)
  const reloadNonce = useStore((s) => s.mountFrames[frameId]?.reloadNonce ?? 0)
  const rev = buildId || reloadNonce ? `${buildId ?? ''}.${reloadNonce}` : ''
  const backdropKey = backdropKeyFor(frameId, url, rev)
  const staticUrl = staticBackdropUrlFor(url, rev)
  const [capturedBackdrop, setCapturedBackdrop] = useState<{ key: string; url: string | null }>(() => ({
    key: backdropKey,
    url:
      backdropCache.get(backdropKey) ?? (staticUrl && staticBackdropProbe.get(staticUrl) === 'ok' ? staticUrl : null),
  }))
  const [probeBump, setProbeBump] = useState(0)
  void probeBump
  const cachedForKey = backdropCache.get(backdropKey) ?? null
  const staticProbeState = staticUrl ? staticBackdropProbe.get(staticUrl) : 'missing'
  const backdropUrl =
    cachedForKey ??
    (capturedBackdrop.key === backdropKey ? capturedBackdrop.url : null) ??
    (staticUrl && staticProbeState === 'ok' ? staticUrl : null)
  const staticPending = Boolean(staticUrl && !backdropUrl && staticProbeState === undefined)
  const [surface, setSurface] = useState<HTMLDivElement | null>(null)
  const zoomCoverRef = useRef<HTMLImageElement | null>(null)

  /* Probe pre-rendered 2x server snapshot once per URL so overview loads in <100ms with zero Wasm boot and full icons. */
  useEffect(() => {
    if (!staticUrl || backdropCache.get(backdropKey) || staticBackdropProbe.get(staticUrl) !== undefined) return
    let alive = true
    const img = new Image()
    img.onload = () => {
      if (!alive) return
      staticBackdropProbe.set(staticUrl, 'ok')
      backdropCache.set(backdropKey, staticUrl)
      setCapturedBackdrop({ key: backdropKey, url: staticUrl })
      setProbeBump((n) => n + 1)
    }
    img.onerror = () => {
      if (!alive) return
      staticBackdropProbe.set(staticUrl, 'missing')
      setProbeBump((n) => n + 1)
    }
    img.src = staticUrl
    return () => {
      alive = false
    }
  }, [backdropKey, staticUrl])

  /* the previous build's backdrop is dropped as soon as the revision moves, so it can never be shown again */
  const prevBackdropKey = useRef(backdropKey)
  useEffect(() => {
    const prev = prevBackdropKey.current
    prevBackdropKey.current = backdropKey
    if (prev === backdropKey) return
    const old = backdropCache.get(prev)
    backdropCache.delete(prev)
    if (old?.startsWith('blob:')) URL.revokeObjectURL(old)
  }, [backdropKey])

  const constrainedWebKit = isConstrainedWebKit()
  const allowSelectedIframe = !constrainedWebKit || !backdropUrl
  /* RC-290: a live page culling keeps just off the stage stops drawing (its last frame stays) until it is back, so
     the pages held live around the view cost nothing while you pan or zoom. A pause the person chose is theirs. */
  const [onStage, setOnStage] = useState(true)
  useEffect(() => {
    if (!surface) return
    const check = () => setOnStage(isSurfaceOnStage(surface))
    check()
    let timer = 0
    const unsub = useStore.subscribe((s, prev) => {
      if (s.viewport === prev.viewport) return
      window.clearTimeout(timer)
      timer = window.setTimeout(check, 150)
    })
    return () => {
      unsub()
      window.clearTimeout(timer)
    }
  }, [surface])
  const offStage = register && ready && !onStage && !selected
  useEffect(() => {
    if (!offStage) return
    setMountOffStage(frameId, true)
    return () => setMountOffStage(frameId, false)
  }, [offStage, frameId])

  /* Capture/refresh full-frame PNG backdrop only when no server snapshot exists or after a live edit revision changes.
     Wait past async composeResources fetch settle (900ms) so vector icons are never missing from cached backdrops.
     On constrained WebKit (iPhone Safari), never overwrite a crisp server snapshot with a client WebGL capture. */
  const capturedRevision = useRef<number>(-1)
  useEffect(() => {
    if (!register || !ready || appliedCrop !== null) return
    if (constrainedWebKit && staticUrl && staticBackdropProbe.get(staticUrl) !== 'missing') return
    const needsRefresh = capturedRevision.current !== -1 && capturedRevision.current !== revision
    if (backdropUrl && !needsRefresh) {
      capturedRevision.current = revision
      return
    }
    let alive = true
    const timer = window.setTimeout(
      () => {
        enqueueBackdropCapture(
          frameId,
          backdropKey,
          (nextUrl) => {
            if (!alive) return
            capturedRevision.current = revision
            setCapturedBackdrop({ key: backdropKey, url: nextUrl })
          },
          needsRefresh,
        )
      },
      needsRefresh ? 450 : 900,
    )
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [register, ready, appliedCrop, backdropUrl, frameId, backdropKey, revision, constrainedWebKit, staticUrl])

  /* Keep live Compose/mount iframes at constant 1x renderScale (= native DPR) across all zoom levels so
     Skia/Compose Density NEVER mutates on zoom (prevents text re-wrapping and font size jumps on zoom in/out).
     Deep zoom (>100%..1600%) crispness is delivered live by the client viewport crop (`useLiveClientCrop`) when the
     mount supports it. */

  /* Acquire a serialized cold-mount slot only when no static server snapshot is available. */
  const needsColdSlot = register && constrainedWebKit && !staticPending && !backdropUrl && !selected && !interact
  const [coldSlotKey, setColdSlotKey] = useState<string | null>(null)
  useEffect(() => {
    if (!needsColdSlot) return
    let alive = true
    let releaseTimer = 0
    const release = requestColdMountSlot(cacheKey, () => {
      if (!alive) return
      setColdSlotKey(cacheKey)
      /* Guard against a stalled Wasm boot deadlocking remaining frames in the queue. */
      releaseTimer = window.setTimeout(() => {
        if (alive) release()
      }, 16000)
    })
    return () => {
      alive = false
      window.clearTimeout(releaseTimer)
      setColdSlotKey((cur) => (cur === cacheKey ? null : cur))
      release()
    }
  }, [needsColdSlot, cacheKey])
  const coldSlotGranted = needsColdSlot && coldSlotKey === cacheKey

  /* an export waiting on this frame asks for a slot again */
  const woken = useSyncExternalStore(subscribeWokenMounts, () => wokenMounts().has(frameId))
  /* On desktop, keep up to MAX_DESKTOP_LIVE_MOUNTS frames live continuously across Select/Unselect and V <-> H
     switches without EVER unmounting the iframe (no flicker, no animation reset, no Pause loss, no 16-frame boot spike).
     On constrained iOS WebKit, keep the strict OOM cap (live only for the selected frame in Hand/Interact mode). */
  const desktopLiveGranted = useDesktopLiveSlot(
    cacheKey,
    /* culling already keeps only the nearest mounts: one off the stage keeps its live page, paused (offStage above),
       so nothing re-boots when it comes back (RC-290) */
    register && !isHidden && !constrainedWebKit,
    selected || woken,
  )
  /* on desktop the live-slot budget is the only way to a live page, for a selected frame too (RC-290) */
  /* RC-607: a sleeping tab lets the page go when a picture can stand in and nothing would be lost. The slot is kept,
     so the same frames boot again on return. */
  const letGo = useTabAsleep() && register && !!backdropUrl && !mountPageHoldsWork(frameId)
  const keepLiveIframe =
    !letGo &&
    (!register ||
      desktopLiveGranted ||
      (constrainedWebKit &&
        ((interact && selected) || (selected && allowSelectedIframe) || (!backdropUrl && coldSlotGranted))))

  /* Retry host:requestTree shortly after mount boot if nodes are still empty (e.g. after switching canvases/tabs
     when Wasm finishes booting after iframe.onLoad), so Layers never gets stuck showing "empty frame". */
  useEffect(() => {
    if (!register || !keepLiveIframe || hasNodes) return
    const delays = [400, 1200, 2600]
    const timers = delays.map((ms) =>
      window.setTimeout(() => {
        if (document.visibilityState === 'visible') {
          sendToMount(frameId, { type: 'host:requestTree' })
        }
      }, ms),
    )
    return () => {
      for (const t of timers) window.clearTimeout(t)
    }
  }, [register, keepLiveIframe, hasNodes, frameId, url])

  /* Keep selected element bounding box & spacing rulers synced live at 30fps while animating on a live frame. */
  useEffect(() => {
    if (!register || !selected || !selectedNodeId || !keepLiveIframe || !ready || interact) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        sendToMount(frameId, { type: 'host:requestTree' })
      }
    }, 33)
    return () => window.clearInterval(timer)
  }, [register, selected, selectedNodeId, keepLiveIframe, ready, interact, frameId])
  const mountOrigin = useMountOrigin(url)
  const iframeElRef = useRef<HTMLIFrameElement | null>(null)
  useMountBuildRefresh(frameId, url, register, iframeElRef)
  useMountDprReload(frameId, url, register, iframeElRef)
  /* the iframe loaded a JSON/plain-text error body instead of a page: show the card, never that body */
  const { why: previewError, latch: latchPreviewError } = usePreviewError(
    url,
    rev,
    buildId,
    register && (url.startsWith('/') || mountMetaUrl(url) !== null),
  )
  /* RC-290: a frame with no build says so wherever it is culled, and culling stops booting it for a picture */
  useEffect(() => {
    if (register && previewError) markMountMissing(frameId, previewError)
  }, [register, previewError, frameId])
  /* an isolated page says itself that the mount answered with an error */
  useEffect(() => {
    const onPageError = (event: MessageEvent) => {
      const data = event.data as { protocol?: unknown; type?: unknown } | null
      if (data?.protocol !== MOUNT_PAGE_PROTOCOL || data.type !== 'page:error') return
      if (mountOrigin && event.origin !== mountOrigin) return
      if (event.source && event.source === iframeElRef.current?.contentWindow) latchPreviewError()
    }
    window.addEventListener('message', onPageError)
    return () => window.removeEventListener('message', onPageError)
  }, [latchPreviewError, mountOrigin])
  /* RC-290, RC-645: a live page not ready past the load ceiling is marked, so culling stops booting it for a picture
     and "Loading layers…" ends, whether or not a backdrop covers it. A ready page drew fine and is never marked. */
  const marked = useSyncExternalStore(subscribeMountSnapshots, () => mountMissing(frameId))
  useEffect(() => {
    if (!register || !keepLiveIframe || ready || marked) return
    const timer = window.setTimeout(() => markMountMissing(frameId, 'timeout'), MOUNT_LOADING.failMs)
    return () => window.clearTimeout(timer)
  }, [register, keepLiveIframe, ready, marked, frameId, url, rev])
  const handlers = useRef({ onLoad, latchPreviewError })
  useEffect(() => void (handlers.current = { onLoad, latchPreviewError }), [onLoad, latchPreviewError])
  const loadedSrc = useRef('')
  const appliedStyle = useRef<CSSProperties>({})
  const unlisten = useRef<() => void>(() => {})
  /* The iframe is made here, not by React, so it can be kept for another screen (RC-447, src/lib/mountPagePool.ts) */
  const hostRef = useCallback(
    (host: HTMLDivElement | null) => {
      const prev = iframeElRef.current
      if (prev) {
        iframeElRef.current = null
        unlisten.current()
        const win = prev.contentWindow
        const keep = register && !isTabAsleep() && canSwitchMountScreen(win)
        if (keep) {
          sendToMount(frameId, { type: 'host:setPlayback', paused: true })
          prev.removeAttribute('data-mount-frame')
        }
        if (!keep || !parkMountPage(prev, releaseMountIframe)) {
          releaseMountIframe(prev)
          prev.remove()
        }
        if (register) {
          registerMountWindow(frameId, null)
          useStore.getState().patchMountFrame(frameId, { ready: false })
        }
      }
      if (!host || mountOrigin === undefined) return
      const buildId = useStore.getState().mountFrames[frameId]?.buildId ?? null
      const src = withBuildId(url, buildId)
      const taken = register ? takeMountPage(src, host) : null
      const el = taken ?? document.createElement('iframe')
      iframeElRef.current = el
      appliedStyle.current = {}
      loadedSrc.current = withBuildId(url, buildId)
      const reveal = () => {
        el.style.opacity = ''
        el.inert = false
      }
      const load = () => {
        reveal()
        /* a page taken over that reloads on its own boots the screen it was first loaded with: load this frame's */
        const want = loadedSrc.current
        if (el.getAttribute('src') !== want) return el.setAttribute('src', want)
        if (register) {
          registerMountWindow(frameId, el.contentWindow, mountOrigin ?? undefined)
          sendToMount(frameId, { type: 'host:requestTree' })
        }
        handlers.current.onLoad?.()
      }
      el.addEventListener('load', load)
      unlisten.current = () => el.removeEventListener('load', load)
      el.dataset.mountFrame = frameId
      if (!taken) {
        makeRoomForMountPage()
        el.dataset.mountPage = ''
        const read = mountBuildsRead.get(mountMetaUrl(url) ?? '')
        if (read) el.dataset.mountBuild = read
        el.dataset.testid = 'neutral-extension-mount'
        el.setAttribute('sandbox', mountSandboxFlags(mountOrigin))
        el.setAttribute('src', src)
        host.appendChild(el)
        if (register) {
          registerMountWindow(frameId, el.contentWindow, mountOrigin ?? undefined)
          useStore.getState().patchMountFrame(frameId, { ready: false })
        }
        return
      }
      /* Keep the old screen hidden without starving a cross-site page of the frame it must draw to acknowledge the switch. */
      el.style.opacity = '0'
      el.inert = true
      const screen = new URL(url, window.location.origin).searchParams.get('screen')!
      switchMountScreen(frameId, el.contentWindow!, screen, (drawn) => {
        reveal()
        if (!drawn) el.setAttribute('src', src)
      })
    },
    [frameId, register, url, mountOrigin],
  )
  /* RC-52: under a live crop the viewport paints the mount page's background (as it reports it; else white), so an edge a
     zoom out exposes before any backdrop exists shows that colour, never the bare canvas */
  const [mountPaper, setMountPaper] = useState('white')
  useEffect(() => {
    const el = ready ? iframeElRef.current : null
    const bg = mountPageBackground(el?.contentWindow)
    if (bg && bg !== 'rgba(0, 0, 0, 0)') setMountPaper(bg)
  }, [ready])
  const isHtmlVectorMount = /\.html(?:$|\?)/i.test(url) && FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY
  /* Prefer the live client crop whenever this desktop iframe can take it: sharp from 100% to 1600% with animation and
     video still playing. Anything else (constrained WebKit, a mount without `viewportCrop`, an HTML vector mount)
     keeps the live page or its picture as they are: the server draws nothing. */
  const useLiveClientCropActive =
    register &&
    cropEnabled &&
    !isHidden &&
    !constrainedWebKit &&
    keepLiveIframe &&
    ready &&
    hasViewportCrop &&
    !isHtmlVectorMount
  useLiveClientCrop(frameId, surface, x, y, width, height, useLiveClientCropActive)
  const crop = useLiveClientCropActive ? appliedCrop : null
  /* the crop on its way to the mount (RC-52): the iframe grows to fit it too, outside the wrapper/viewport clip, while
     canvas scale compensation keeps the active bitmap unstretched. Never from 100%: uncropped, the mount lays out at its
     window size (RC-93) */
  const nextCrop = crop ? pendingCrop : null
  const showBackdropCover = Boolean(backdropUrl) && (!keepLiveIframe || !ready)
  useEffect(() => {
    if (zoomCoverRef.current) zoomCoverRef.current.style.opacity = showBackdropCover ? '1' : '0'
  }, [showBackdropCover])
  /* The frame keeps its design size; the iframe draws `crop` at `crop.scale`, and the camera's own scale on top
     brings it back to the frame's box. CSS `zoom` scales `left`/`top` too, so the position sits on the wrapper and
     `zoom` on the iframe, never both on one element. */
  const counter = layoutZoom && !isHtmlVectorMount ? counterZoom(layoutZoom) : null
  const baseW = crop ? Math.round(crop.width * crop.scale) : width
  const baseH = crop ? Math.round(crop.height * crop.scale) : height
  /* a clear on its way (RC-52 P1): the window takes the frame's size now, the wrapper keeps the old crop's place */
  const clearing = Boolean(crop && pendingClear)
  /* RC-249: while a crop is live the window keeps the size the budget granted (null: the crop's own), which holds any
     crop of this stage, so the mount's canvas is not resized (its GPU context rebuilt) at every zoom step or pan */
  const cropWindow = crop ? grantedWindow : null
  const nextW = nextCrop ? Math.round(nextCrop.width * nextCrop.scale) : 0
  const nextH = nextCrop ? Math.round(nextCrop.height * nextCrop.scale) : 0
  const iframeW = clearing ? width : Math.max(baseW, nextW, cropWindow?.width ?? 0)
  const iframeH = clearing ? height : Math.max(baseH, nextH, cropWindow?.height ?? 0)
  const baseScale = crop
    ? (layoutZoom && !isHtmlVectorMount ? layoutZoom : 1) / crop.scale
    : counter !== null
      ? (layoutZoom ?? 1)
      : 1
  const hasBaseTransform = Boolean(crop || counter !== null)
  useLayoutEffect(() => {
    if (!register) return
    const sync = () => {
      const el = iframeElRef.current
      if (!el) return
      const { x: cx, y: cy } = crop ? computeCanvasScaleCompensation(el.contentWindow) : { x: 1, y: 1 }
      const want =
        cx === 1 && cy === 1
          ? (style?.transform ?? (hasBaseTransform ? `scale(${baseScale})` : ''))
          : `scale(${baseScale * cx}, ${baseScale * cy})`
      if (el.style.transform !== want) el.style.transform = want
    }
    registerMountCanvasSync(frameId, sync)
    sync()
    return () => registerMountCanvasSync(frameId, null)
  }, [register, frameId, baseScale, crop, hasBaseTransform, iframeH, iframeW, style?.transform])
  const iframeStyle: CSSProperties = {
    width: iframeW,
    height: iframeH,
    ...(counter !== null ? { zoom: counter } : null),
    ...(hasBaseTransform ? { transform: `scale(${baseScale})` } : null),
    transformOrigin: '0 0',
    ...style,
  }
  const dress = () => {
    const el = iframeElRef.current
    if (!el) return
    el.title = title
    el.className = cn('block border-none bg-white', className)
    const box = crop ? `${crop.x},${crop.y},${crop.width},${crop.height}@${crop.scale}` : undefined
    if (el.dataset.mountCrop !== box) {
      if (box) el.dataset.mountCrop = box
      else delete el.dataset.mountCrop
    }
    applyStyle(el, appliedStyle.current, iframeStyle)
    appliedStyle.current = iframeStyle
    const src = withBuildId(url, buildId)
    if (src === loadedSrc.current) return
    loadedSrc.current = src
    el.setAttribute('src', src)
  }
  /* as React would, on changes only and with its DOM writes: the zooms above and on the iframe change together (RC-249) */
  useInsertionEffect(dress)
  useLayoutEffect(dress) // for a page attached in this commit
  return (
    <>
      {/* always the iframe's parent, so the iframe never moves or reloads across selection or V/H tool switches.
          While a crop is live the wrapper is placed at the crop's rect inside this clipped viewport, over the
          full-frame picture (when there is one), so a part the mount has not drawn yet is soft, never blank. */}
      <div
        ref={setSurface}
        data-testid="neutral-mount-viewport"
        style={{
          position: 'relative',
          width,
          height,
          overflow: 'hidden',
          ...(crop ? { background: mountPaper } : null),
          ...(keepLiveIframe ? null : { pointerEvents: 'none' as const }),
        }}
      >
        {crop && backdropUrl && (
          <img
            data-testid="mount-crop-underlay"
            src={backdropUrl}
            alt=""
            draggable={false}
            className="pointer-events-none absolute inset-0 select-none object-fill"
            style={{ width, height }}
          />
        )}
        {keepLiveIframe && !previewError && (
          <div
            ref={hostRef}
            data-testid="mount-crop-wrapper"
            style={
              crop
                ? {
                    position: 'absolute',
                    left: crop.x,
                    top: crop.y,
                    width: crop.width,
                    height: crop.height,
                    overflow: 'hidden',
                  }
                : { width, height }
            }
          />
        )}
      </div>
      {/* Crisp 2x PNG backdrop sits above the iframe (opacity 1 when idle/unmounted/loading, 0 when live iframe is settled). */}
      {backdropUrl && (
        <img
          ref={zoomCoverRef}
          data-testid="mount-backdrop"
          src={backdropUrl}
          alt=""
          draggable={false}
          className="pointer-events-none absolute inset-0 z-[1] size-full select-none object-fill"
          style={{ opacity: showBackdropCover ? 1 : 0 }}
        />
      )}
      {previewError && <MountPreviewError url={url} why={previewError} />}
      {register && !backdropUrl && !previewError && (
        <MountLoading
          ready={ready}
          running={keepLiveIframe}
          external={isExternalMountUrl(url, mountOrigin)}
          loadKey={`${url}|${rev}`}
          onRetry={() =>
            useStore.getState().patchMountFrame(frameId, {
              reloadNonce: (useStore.getState().mountFrames[frameId]?.reloadNonce ?? 0) + 1,
            })
          }
        />
      )}
    </>
  )
}

export { MountControlBar } from './MountControlBar'

function boxStyle(b: MountBounds): CSSProperties {
  return { left: b.x, top: b.y, width: b.width, height: b.height }
}

function findParent(nodes: readonly MountNode[], id: string): MountNode | null {
  for (const node of nodes) {
    if (node.children.some((child) => child.id === id)) return node
    const parent = findParent(node.children, id)
    if (parent) return parent
  }
  return null
}

function MountGuides({ node, parent }: { node: MountNode; parent: MountNode | null }) {
  const b = node.bounds
  const p = node.padding
  const bands = p && [
    { side: 'top', value: p.top, style: { left: b.x, top: b.y, width: b.width, height: p.top } },
    {
      side: 'right',
      value: p.right,
      style: { left: b.x + b.width - p.right, top: b.y, width: p.right, height: b.height },
    },
    {
      side: 'bottom',
      value: p.bottom,
      style: { left: b.x, top: b.y + b.height - p.bottom, width: b.width, height: p.bottom },
    },
    { side: 'left', value: p.left, style: { left: b.x, top: b.y, width: p.left, height: b.height } },
  ]
  const pb = parent?.bounds
  const lines = pb && [
    {
      side: 'top',
      value: b.y - pb.y,
      style: { left: b.x + b.width / 2, top: pb.y, height: b.y - pb.y, borderLeft: '1px solid #e82a87' },
    },
    {
      side: 'right',
      value: pb.x + pb.width - b.x - b.width,
      style: {
        left: b.x + b.width,
        top: b.y + b.height / 2,
        width: pb.x + pb.width - b.x - b.width,
        borderTop: '1px solid #e82a87',
      },
    },
    {
      side: 'bottom',
      value: pb.y + pb.height - b.y - b.height,
      style: {
        left: b.x + b.width / 2,
        top: b.y + b.height,
        height: pb.y + pb.height - b.y - b.height,
        borderLeft: '1px solid #e82a87',
      },
    },
    {
      side: 'left',
      value: b.x - pb.x,
      style: { left: pb.x, top: b.y + b.height / 2, width: b.x - pb.x, borderTop: '1px solid #e82a87' },
    },
  ]
  return (
    <>
      {bands
        ?.filter((v) => v.value > 0)
        .map((v) => (
          <div
            key={v.side}
            data-testid={`mount-padding-${v.side}`}
            className="pointer-events-none absolute z-[4] flex items-center justify-center bg-violet-500/25 text-micro text-violet-900"
            style={{
              ...v.style,
              backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 4px, #8b5cf666 4px 5px)',
            }}
          >
            <span className="rounded-control bg-white px-1">{v.value} dp</span>
          </div>
        ))}
      {lines
        ?.filter((v) => v.value > 0)
        .map((v) => (
          <div
            key={v.side}
            data-testid={`mount-distance-${v.side}`}
            className="pointer-events-none absolute z-[4] flex items-center justify-center text-micro text-white"
            style={v.style}
          >
            <span className="whitespace-nowrap rounded-control bg-pink-600 px-1">{Math.round(v.value)} dp</span>
          </div>
        ))}
    </>
  )
}

function SelectionDistance({ a, b }: { a: MountBounds; b: MountBounds }) {
  const top = a.y + a.height <= b.y ? a : b.y + b.height <= a.y ? b : null
  const left = a.x + a.width <= b.x ? a : b.x + b.width <= a.x ? b : null
  const other = (first: MountBounds) => (first === a ? b : a)
  const value = top ? other(top).y - top.y - top.height : left ? other(left).x - left.x - left.width : 0
  if (!value) return null
  const style: CSSProperties = top
    ? { left: top.x + top.width / 2, top: top.y + top.height, height: value, borderLeft: '1px solid #e82a87' }
    : { left: left!.x + left!.width, top: left!.y + left!.height / 2, width: value, borderTop: '1px solid #e82a87' }
  return (
    <div
      data-testid="mount-distance-selection"
      className="pointer-events-none absolute z-[4] flex items-center justify-center text-micro text-white"
      style={style}
    >
      <span className="whitespace-nowrap rounded-control bg-pink-600 px-1">{Math.round(value)} dp</span>
    </div>
  )
}

function MountInlineTextInput({
  frameId,
  edit,
  bounds,
}: {
  frameId: string
  edit: MountInlineEdit
  bounds: MountBounds
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const cancelling = useRef(false)
  useEffect(() => {
    cancelling.current = false
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [edit.nodeId, edit.propKey])

  return (
    <Input
      ref={inputRef}
      variant="bare"
      inputSize="auto"
      type="text"
      data-testid="mount-inline-text-editor"
      data-node-id={edit.nodeId}
      aria-label="Edit text on canvas"
      value={edit.value}
      className="pointer-events-auto absolute z-[6] box-border rounded-tag bg-surface px-1.5 text-ink outline-none"
      style={{
        ...boxStyle(bounds),
        minWidth: 24,
        minHeight: 16,
        fontSize: Math.min(Math.max(12, Math.round(bounds.height * 0.5)), 32),
        boxShadow: `0 0 0 calc(1.5px / var(--zoom, 1)) ${SELECT_BLUE}`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onChange={(e) => updateMountInlineTextEdit(frameId, e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          commitMountInlineTextEdit(frameId)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          cancelling.current = true
          cancelMountInlineTextEdit(frameId)
        }
      }}
      onBlur={() => {
        if (!cancelling.current) commitMountInlineTextEdit(frameId)
      }}
    />
  )
}

/** Hover outline, selected box with `W × H` badge, and direct canvas inline text input at exact node bounds. */
export function MountOverlay({ frameId }: { frameId: string }) {
  const st = useStore((s) => s.mountFrames[frameId])
  const frameSelected = useStore((s) => s.selectedIds.includes(frameId))
  const interact = useStore((s) => s.tool === 'hand' && !s.panMode && !s.following)
  const layerHover = useStore((s) => (s.hoveredLayer?.frameId === frameId ? s.hoveredLayer.selector : null))
  const modHeld = useModKeyHeld()
  const wiring = useWiring(frameId, st?.selectedId ?? null)
  if (!st || interact) return null
  /* Clear selection box & rulers immediately whenever this frame loses focus.
     Resolve live node bounds from st.nodes first so animated elements update bounding boxes & rulers continuously. */
  const selected =
    frameSelected && st.selectedId
      ? (findMountNode(st.nodes, st.selectedId) ?? (st.selectedNode?.id === st.selectedId ? st.selectedNode : null))
      : null
  const inlineNode = st.inlineEdit
    ? selected && selected.id === st.inlineEdit.nodeId
      ? selected
      : findMountNode(st.nodes, st.inlineEdit.nodeId)
    : null
  const layerId = layerHover?.startsWith('mount:') ? layerHover.slice(6) : null
  const hoveredNodeId = layerId ?? st.hoverId
  const hoveredNode = hoveredNodeId ? findMountNode(st.nodes, hoveredNodeId) : null
  const hoverBounds = hoveredNode?.bounds ?? (st.hoverId ? st.hoverBounds : null)
  const hoverShown = Boolean(hoverBounds && hoveredNodeId && hoveredNodeId !== selected?.id)
  /* Rulers follow the selected layer by default; only measure against the mouse-hovered layer while Cmd/Ctrl is held. */
  const guideNode = modHeld && hoverShown && hoveredNode ? hoveredNode : selected
  const showHoverDistance = Boolean(modHeld && hoverShown && hoverBounds && selected)
  return (
    <>
      {guideNode && <MountGuides node={guideNode} parent={findParent(st.nodes, guideNode.id)} />}
      {showHoverDistance && hoverBounds && selected && <SelectionDistance a={hoverBounds} b={selected.bounds} />}
      {hoverShown && hoverBounds && (
        <div
          data-testid="mount-hover-outline"
          className="pointer-events-none absolute z-[4] border border-dashed"
          style={{ ...boxStyle(hoverBounds), borderColor: SELECT_BLUE, borderWidth: 'calc(1px / var(--zoom, 1))' }}
        />
      )}
      {selected && (
        <div
          data-testid="mount-selection-box"
          data-node-id={selected.id}
          className="pointer-events-none absolute z-[3]"
          style={{
            ...boxStyle(selected.bounds),
            boxShadow: `inset 0 0 0 calc(1.5px / var(--zoom, 1)) ${SELECT_BLUE}`,
          }}
        >
          <span
            data-testid="mount-size-badge"
            className="absolute left-1/2 top-full whitespace-nowrap rounded-tag px-1 py-px text-micro font-medium leading-none text-white"
            style={{
              background: SELECT_BLUE,
              transform: 'translate(-50%, calc(4px / var(--zoom, 1))) scale(calc(1 / var(--zoom, 1)))',
              transformOrigin: '50% 0',
            }}
          >
            {Math.round(selected.bounds.width)} × {Math.round(selected.bounds.height)}
          </span>
          {selected.wiredStatus === 'unwired' && wiring.status !== 'wired' && (
            <span
              data-testid="mount-unwired-badge"
              className="absolute left-0 bottom-full whitespace-nowrap rounded-tag bg-warning px-1 py-px text-micro font-medium leading-none text-warning-ink"
            >
              ⚠ Unwired — Preview only
            </span>
          )}
        </div>
      )}
      {st.inlineEdit && inlineNode && (
        <MountInlineTextInput frameId={frameId} edit={st.inlineEdit} bounds={inlineNode.bounds} />
      )}
    </>
  )
}
