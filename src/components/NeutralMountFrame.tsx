import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../lib/store'
import {
  cancelMountInlineTextEdit,
  commitMountInlineTextEdit,
  detectMountUrl,
  emptyMountState,
  findMountNode,
  installMountBridge,
  registerMountWindow,
  requestMountSnapshot,
  sendToMount,
  setMountEnv,
  setMountPlayback,
  updateMountInlineTextEdit,
  type MountBadge,
  type MountBounds,
  type MountInlineEdit,
  type MountNode,
  type MountViewportCrop,
} from '../lib/neutralMountBridge'
import { FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY, counterZoom, isConstrainedWebKit } from '../lib/layoutZoom'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { Input } from './ui/input'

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
       screen snapshot or screen-level tile, so they must bypass static screen backdrops/tiles completely. */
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

export function getMountBackdropUrl(frameId: string, mountUrl: string): string | null {
  const cached = backdropCache.get(`${frameId}|${mountUrl}`)
  if (cached) return cached
  const staticUrl = staticBackdropUrlFor(mountUrl)
  return staticUrl && staticBackdropProbe.get(staticUrl) === 'ok' ? staticUrl : null
}

function staticBackdropUrlFor(mountUrl: string): string | null {
  const target = parseStaticMountTarget(mountUrl)
  if (!target) return null
  return `${target.dir}snapshots/${encodeURIComponent(target.key)}.png`
}

interface StaticTileSpec {
  x: number
  y: number
  width: number
  height: number
  pixelW: number
  pixelH: number
  url: string
}

export function staticTileUrlFor(
  mountUrl: string,
  x: number,
  y: number,
  width: number,
  height: number,
  scale: number,
): string | null {
  const target = parseStaticMountTarget(mountUrl)
  if (!target) return null
  return `${target.dir}tile?screen=${encodeURIComponent(target.key)}&x=${x}&y=${y}&w=${width}&h=${height}&scale=${scale}`
}

const STATIC_TILE_FROM_ZOOM = 0.8
const STATIC_TILE_FROM_ZOOM_CONSTRAINED = 0.8

function quantizedTileScale(zoom: number): number {
  const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1))) : 1
  /* Quantize strictly by zoom bucket so panning never flips density mid-gesture.
     Target >= zoom * dpr at EVERY zoom bucket (80% -> 231% -> 400% -> 1600%) so text & borders are
     always razor-sharp on Retina displays in native screen-space pixels with zero pixelation. */
  if (zoom <= 1.5) return 4
  if (zoom <= 2.5) return 8
  if (zoom <= 4.0) return 12
  if (zoom <= 6.5) return 16
  if (zoom <= 10.0) return dpr >= 2 ? 24 : 16
  return dpr >= 2 ? 32 : 20
}

/**
 * On-demand high-DPI vector crop tile from X99 (`/api/mounts/<app>/tile?...`) whenever a frame is displaying
 * its static 2x backdrop at zoom (> 105% on constrained WebKit, > 220% on desktop, up to 1600%). Keeps
 * iPhone/Safari & unselected frames razor-sharp with zero Wasm/WebGL RAM on the client.
 */
function useStaticZoomTile(
  mountUrl: string,
  surface: HTMLElement | null,
  frameX: number | undefined,
  frameY: number | undefined,
  width: number,
  height: number,
  enabled: boolean,
  minZoom: number,
): StaticTileSpec | null {
  const [tile, setTile] = useState<StaticTileSpec | null>(null)
  const reqUrlRef = useRef<string | null>(null)
  const activeCoverageRef = useRef<{ x: number; y: number; width: number; height: number; scale: number } | null>(null)
  useEffect(() => {
    if (!enabled || !surface || width <= 0 || height <= 0) {
      reqUrlRef.current = null
      activeCoverageRef.current = null
      return
    }
    const frameEl = surface.parentElement
    if (!frameEl) return
    let alive = true
    let timer = 0

    const settle = () => {
      if (!alive) return
      const stageEl = frameEl.closest('.stage') as HTMLElement | null
      let zoom: number
      let visX0: number
      let visY0: number
      let visX1: number
      let visY1: number
      if (stageEl && typeof frameX === 'number' && typeof frameY === 'number') {
        /* Use the exact same floating-point store viewport math as ScreenSpaceZoomTile (zero rect rounding drift). */
        const vp = useStore.getState().viewport
        zoom = vp.zoom
        const fx = vp.x + frameX * zoom
        const fy = vp.y + frameY * zoom
        visX0 = Math.max(0, -fx / zoom)
        visY0 = Math.max(0, -fy / zoom)
        visX1 = Math.min(width, (stageEl.clientWidth - fx) / zoom)
        visY1 = Math.min(height, (stageEl.clientHeight - fy) / zoom)
      } else {
        const rect = frameEl.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        zoom = rect.width / width
        const stageRect = stageEl
          ? stageEl.getBoundingClientRect()
          : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
        visX0 = Math.max(0, (stageRect.left - rect.left) / zoom)
        visY0 = Math.max(0, (stageRect.top - rect.top) / zoom)
        visX1 = Math.min(width, (stageRect.left + stageRect.width - rect.left) / zoom)
        visY1 = Math.min(height, (stageRect.top + stageRect.height - rect.top) / zoom)
      }
      if (!Number.isFinite(zoom) || zoom <= minZoom) {
        reqUrlRef.current = null
        activeCoverageRef.current = null
        setTile(null)
        return
      }
      if (visX1 <= visX0 || visY1 <= visY0) {
        reqUrlRef.current = null
        activeCoverageRef.current = null
        setTile(null)
        return
      }
      const scale = quantizedTileScale(zoom)
      /* Skip network round-trip if the already-rendered tile covers 100% of the visible viewport at the same density. */
      const curCov = activeCoverageRef.current
      if (
        curCov &&
        curCov.scale === scale &&
        visX0 >= curCov.x &&
        visY0 >= curCov.y &&
        visX1 <= curCov.x + curCov.width &&
        visY1 <= curCov.y + curCov.height
      ) {
        return
      }
      const padFactor = zoom >= 4 ? 0.12 : 0.15
      const padX = (visX1 - visX0) * padFactor
      const padY = (visY1 - visY0) * padFactor
      const q = (v: number) => Math.floor(v / 8) * 8
      const qCeil = (v: number) => Math.ceil(v / 8) * 8
      const x0 = Math.max(0, q(visX0 - padX))
      const y0 = Math.max(0, q(visY0 - padY))
      const x1 = Math.min(width, qCeil(visX1 + padX))
      const y1 = Math.min(height, qCeil(visY1 + padY))
      const tw = x1 - x0
      const th = y1 - y0
      if (tw < 8 || th < 8) return
      const nextUrl = staticTileUrlFor(mountUrl, x0, y0, tw, th, scale)
      if (!nextUrl || reqUrlRef.current === nextUrl) return
      reqUrlRef.current = nextUrl
      const img = new Image()
      const commitTile = () => {
        if (!alive || reqUrlRef.current !== nextUrl) return
        activeCoverageRef.current = { x: x0, y: y0, width: tw, height: th, scale }
        setTile({
          x: x0,
          y: y0,
          width: tw,
          height: th,
          pixelW: img.naturalWidth || 0,
          pixelH: img.naturalHeight || 0,
          url: nextUrl,
        })
      }
      img.onload = () => {
        if (typeof img.decode === 'function') {
          void img.decode().then(commitTile, commitTile)
        } else {
          commitTile()
        }
      }
      img.src = nextUrl
    }

    timer = window.setTimeout(settle, 40)
    const unsub = useStore.subscribe((s, prev) => {
      if (s.viewport === prev.viewport) return
      window.clearTimeout(timer)
      timer = window.setTimeout(settle, 35)
    })
    return () => {
      alive = false
      unsub()
      window.clearTimeout(timer)
    }
  }, [mountUrl, surface, frameX, frameY, width, height, enabled, minZoom])
  return enabled && surface && width > 0 && height > 0 ? tile : null
}

/**
 * Renders the zoomed tile directly inside `.stage` (outside `.world`'s `transform: scale(zoom)`).
 * On iOS WebKit where `world.style.zoom` stays locked at `1` to prevent CoreAnimation tile eviction
 * and white flashes, placing the tile outside `.world` lets WebKit rasterize it at native 3x Retina
 * screen pixels (never stretched from a 1x `.world` texture) while staying strictly clipped to the
 * visible portion of the frame (`<= viewport size`).
 */
function ScreenSpaceZoomTile({
  stageEl,
  portalTarget,
  backdropUrl,
  frameX,
  frameY,
  width,
  height,
  tile,
  minZoom,
  onActiveChange,
}: {
  stageEl: HTMLElement
  portalTarget: HTMLElement
  backdropUrl: string | null
  frameX: number
  frameY: number
  width: number
  height: number
  tile: StaticTileSpec
  minZoom: number
  onActiveChange?: (active: boolean) => void
}) {
  /* Double-buffer previous & active tile so swapping to a fresher tile NEVER blanks/flickers for 1 frame on WebKit. */
  const [layers, setLayers] = useState<StaticTileSpec[]>([tile])
  const lastLayer = layers[layers.length - 1]
  if (!lastLayer || lastLayer.url !== tile.url) {
    setLayers(lastLayer ? [lastLayer, tile] : [tile])
  }
  useEffect(() => {
    if (layers.length <= 1) return
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        setLayers((prev) => (prev.length > 1 ? [prev[prev.length - 1]!] : prev))
      })
    })
    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
    }
  }, [layers])

  const wrapRef = useRef<HTMLDivElement | null>(null)
  /* Full-frame 2x backdrop sitting at zIndex 0 inside the screen-space portal so zooming out from 1600%
     or panning fast outside the current crop fills 100% of the frame in 0ms (never blank white while waiting for tile). */
  const bgImgRef = useRef<HTMLImageElement | null>(null)
  /* Key DOM nodes by tile URL (never array index) so swapping [A, B] -> [B] -> [B, A] never misaligns refs. */
  const imgMapRef = useRef(new Map<string, HTMLImageElement>())
  const activeRef = useRef<boolean>(false)
  const currentProps = { frameX, frameY, width, height, layers, minZoom, stageEl, onActiveChange }
  const latestRef = useRef(currentProps)
  useLayoutEffect(() => {
    latestRef.current = currentProps
  })

  const computeGeometry = useCallback((vp: { x: number; y: number; zoom: number }, cur: typeof latestRef.current) => {
    const zoom = vp.zoom
    if (zoom <= cur.minZoom) return null
    const fx = vp.x + cur.frameX * zoom
    const fy = vp.y + cur.frameY * zoom
    const fw = cur.width * zoom
    const fh = cur.height * zoom
    const sw = cur.stageEl.clientWidth
    const sh = cur.stageEl.clientHeight
    /* Snap clip box to integer CSS px while keeping img transform exact float -> 0.00px sub-pixel drift. */
    const clipL = Math.max(0, Math.floor(fx))
    const clipT = Math.max(0, Math.floor(fy))
    const clipR = Math.min(sw, Math.ceil(fx + fw))
    const clipB = Math.min(sh, Math.ceil(fy + fh))
    if (clipR <= clipL || clipB <= clipT) return null
    return { zoom, fx, fy, clipL, clipT, clipW: clipR - clipL, clipH: clipB - clipT }
  }, [])

  const imgBoxFor = useCallback((t: StaticTileSpec, g: NonNullable<ReturnType<typeof computeGeometry>>) => {
    /* Lay out the <img> at its fixed native-Retina CSS size (pixelW/dpr x pixelH/dpr) and scale via pure GPU
       transform matrix so layout width/height NEVER rounds or reflows against .world's GPU scale(). */
    const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1
    const baseW = t.pixelW > 0 ? t.pixelW / dpr : t.width
    const baseH = t.pixelH > 0 ? t.pixelH / dpr : t.height
    const sx = (t.width * g.zoom) / baseW
    const sy = (t.height * g.zoom) / baseH
    const imgX = g.fx + t.x * g.zoom - g.clipL
    const imgY = g.fy + t.y * g.zoom - g.clipT
    return {
      baseW,
      baseH,
      transform: `translate3d(${imgX}px, ${imgY}px, 0) scale(${sx}, ${sy})`,
    }
  }, [])

  const sync = useCallback(
    (vp: { x: number; y: number; zoom: number }) => {
      const wrap = wrapRef.current
      if (!wrap) return
      const cur = latestRef.current
      const g = computeGeometry(vp, cur)
      const nextActive = Boolean(g)
      if (activeRef.current !== nextActive) {
        activeRef.current = nextActive
        cur.onActiveChange?.(nextActive)
      }
      if (!g) {
        wrap.style.display = 'none'
        return
      }
      wrap.style.display = ''
      wrap.style.transform = `translate3d(${g.clipL}px, ${g.clipT}px, 0)`
      wrap.style.width = `${g.clipW}px`
      wrap.style.height = `${g.clipH}px`
      if (bgImgRef.current) {
        bgImgRef.current.style.width = `${cur.width}px`
        bgImgRef.current.style.height = `${cur.height}px`
        bgImgRef.current.style.transform = `translate3d(${g.fx - g.clipL}px, ${g.fy - g.clipT}px, 0) scale(${g.zoom})`
      }
      for (const t of cur.layers) {
        const img = imgMapRef.current.get(t.url)
        if (!img) continue
        const box = imgBoxFor(t, g)
        img.style.width = `${box.baseW}px`
        img.style.height = `${box.baseH}px`
        img.style.transform = box.transform
      }
    },
    [computeGeometry, imgBoxFor],
  )

  useLayoutEffect(() => {
    sync(useStore.getState().viewport)
  }, [sync, frameX, frameY, width, height, layers, minZoom, stageEl])

  useEffect(() => {
    const unsub = useStore.subscribe((s, prev) => {
      if (s.viewport !== prev.viewport) sync(s.viewport)
    })
    return () => {
      unsub()
      if (activeRef.current) {
        activeRef.current = false
        latestRef.current.onActiveChange?.(false)
      }
    }
  }, [sync])

  const initGeo = computeGeometry(useStore.getState().viewport, currentProps)

  return createPortal(
    <div
      ref={wrapRef}
      data-testid="mount-crop-tile-layer"
      className="pointer-events-none absolute left-0 top-0 overflow-hidden"
      style={
        initGeo
          ? {
              transform: `translate3d(${initGeo.clipL}px, ${initGeo.clipT}px, 0)`,
              width: initGeo.clipW,
              height: initGeo.clipH,
            }
          : { display: 'none' }
      }
    >
      {backdropUrl && (
        <img
          ref={bgImgRef}
          data-testid="mount-crop-backdrop"
          src={backdropUrl}
          alt=""
          draggable={false}
          className="pointer-events-none absolute left-0 top-0 max-w-none origin-top-left select-none object-fill"
          style={{
            zIndex: 0,
            ...(initGeo
              ? {
                  width,
                  height,
                  transform: `translate3d(${initGeo.fx - initGeo.clipL}px, ${initGeo.fy - initGeo.clipT}px, 0) scale(${initGeo.zoom})`,
                }
              : null),
          }}
        />
      )}
      {layers.map((t, i) => {
        const initBox = initGeo ? imgBoxFor(t, initGeo) : null
        return (
          <img
            key={t.url}
            ref={(el) => {
              if (el) imgMapRef.current.set(t.url, el)
              else imgMapRef.current.delete(t.url)
            }}
            data-testid="mount-crop-tile"
            src={t.url}
            alt=""
            draggable={false}
            className="pointer-events-none absolute left-0 top-0 max-w-none origin-top-left select-none object-fill"
            style={{
              zIndex: i + 1,
              ...(initBox
                ? {
                    width: initBox.baseW,
                    height: initBox.baseH,
                    transform: initBox.transform,
                  }
                : null),
            }}
          />
        )
      })}
    </div>,
    portalTarget,
  )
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

/** Actively drop WebGL contexts and clear iframe document on unmount so WebKit reclaims GPU/Wasm memory immediately. */
function releaseMountIframe(el: HTMLIFrameElement | null) {
  if (!el) return
  try {
    const doc = el.contentDocument
    if (doc) {
      for (const canvas of doc.querySelectorAll('canvas')) {
        const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
        if (gl && 'getExtension' in gl) {
          ;(gl as WebGLRenderingContext).getExtension('WEBGL_lose_context')?.loseContext()
        }
        canvas.width = 1
        canvas.height = 1
      }
    }
  } catch {
    /* cross-origin mount: skip direct canvas teardown */
  }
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
  void requestMountSnapshot(next.frameId, captureScale)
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

function isSurfaceOnStage(surface: HTMLElement | null): boolean {
  const frameEl = surface?.parentElement
  if (!frameEl) return true
  const rect = frameEl.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  const stageEl = frameEl.closest('.stage')
  const stageRect = stageEl
    ? stageEl.getBoundingClientRect()
    : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
  const margin = 80
  return (
    rect.right > stageRect.left - margin &&
    rect.left < stageRect.right + margin &&
    rect.bottom > stageRect.top - margin &&
    rect.top < stageRect.bottom + margin
  )
}

function MountLoadingMessage() {
  const [timedOut, setTimedOut] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setTimedOut(true), 15000)
    return () => window.clearTimeout(timer)
  }, [])
  return timedOut ? 'Preview failed to load' : 'Loading preview…'
}

function MountLoading({ ready }: { ready: boolean }) {
  return (
    <div
      data-testid="mount-loading"
      role="status"
      aria-hidden={ready}
      className={cn(
        'pointer-events-none absolute inset-0 flex items-center justify-center bg-sub text-caption text-ink-soft transition-[opacity,visibility] duration-150 motion-reduce:transition-none',
        ready ? 'invisible opacity-0' : 'animate-pulse opacity-100',
      )}
    >
      {!ready && <MountLoadingMessage />}
    </div>
  )
}

/** Keep the store's mount entry in step with the frame's HTML: created synchronously in layout so fast cached iframes never drop mount:ready/mount:tree on canvas switch. */
export function useMountDetection(frameId: string, html: string): string | null {
  const url = detectMountUrl(html)
  useLayoutEffect(() => {
    installMountBridge()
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

export const MAX_DESKTOP_LIVE_MOUNTS = 12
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
 * Acquire or retain a desktop live-mount slot with strict LRU eviction (never exceeding MAX_DESKTOP_LIVE_MOUNTS).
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
  while (allowEvict && desktopLiveSlots.size >= MAX_DESKTOP_LIVE_MOUNTS) {
    let oldestKey: string | null = null
    let oldestSeq = Infinity
    for (const [k, seq] of desktopLiveSlots) {
      if (pinnedKeys?.has(k)) continue
      if (seq < oldestSeq) {
        oldestSeq = seq
        oldestKey = k
      }
    }
    if (!oldestKey) break
    desktopLiveSlots.delete(oldestKey)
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
  /** True when the frame is hidden in the Layers panel: suppresses portaled zoom tiles & backdrops. */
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
  /* Unified canvas tools: Select (V) = inspect/select, Hand (H) = live interact (unless holding Space to pan). */
  const interact = useStore((s) => s.tool === 'hand' && !s.panMode)
  const selectedNodeId = useStore((s) => s.mountFrames[frameId]?.selectedId ?? null)
  const hasNodes = useStore((s) => (s.mountFrames[frameId]?.nodes.length ?? 0) > 0)
  const hasPlayback = useStore((s) => s.mountFrames[frameId]?.capabilities.includes('playback') ?? false)
  const isPaused = useStore((s) => s.mountFrames[frameId]?.playback.paused ?? false)
  const revision = useStore((s) => s.mountFrames[frameId]?.revision ?? 0)
  const cacheKey = `${frameId}|${url}`
  const staticUrl = staticBackdropUrlFor(url)
  const [capturedBackdrop, setCapturedBackdrop] = useState<{ key: string; url: string | null }>(() => ({
    key: cacheKey,
    url: backdropCache.get(cacheKey) ?? (staticUrl && staticBackdropProbe.get(staticUrl) === 'ok' ? staticUrl : null),
  }))
  const [probeBump, setProbeBump] = useState(0)
  void probeBump
  const cachedForKey = backdropCache.get(cacheKey) ?? null
  const staticProbeState = staticUrl ? staticBackdropProbe.get(staticUrl) : 'missing'
  const backdropUrl =
    cachedForKey ??
    (capturedBackdrop.key === cacheKey ? capturedBackdrop.url : null) ??
    (staticUrl && staticProbeState === 'ok' ? staticUrl : null)
  const staticPending = Boolean(staticUrl && !backdropUrl && staticProbeState === undefined)
  const [surface, setSurface] = useState<HTMLDivElement | null>(null)
  const [onStage, setOnStage] = useState(true)
  const zoomCoverRef = useRef<HTMLImageElement | null>(null)

  /* Probe pre-rendered 2x server snapshot once per URL so overview loads in <100ms with zero Wasm boot and full icons. */
  useEffect(() => {
    if (!staticUrl || backdropCache.get(cacheKey) || staticBackdropProbe.get(staticUrl) !== undefined) return
    let alive = true
    const img = new Image()
    img.onload = () => {
      if (!alive) return
      staticBackdropProbe.set(staticUrl, 'ok')
      backdropCache.set(cacheKey, staticUrl)
      setCapturedBackdrop({ key: cacheKey, url: staticUrl })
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
  }, [cacheKey, staticUrl])

  const constrainedWebKit = isConstrainedWebKit()
  const allowSelectedIframe = !constrainedWebKit || !backdropUrl
  /* Keep client viewportCrop disabled when high-DPI server zoom tiles handle >80%..1600%,
     so live iframes never resize/reflow/flicker WebGL surfaces when zooming past 400%. */
  const crop = null as MountViewportCrop | null

  /* Track stage intersection on settled moves without masking live frames behind a static PNG during pan/zoom,
     so Compose animations (shaders, videos, transitions) keep running smoothly while panning and zooming. */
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

  /* Capture/refresh full-frame PNG backdrop only when no server snapshot exists or after a live edit revision changes.
     Wait past async composeResources fetch settle (900ms) so vector icons are never missing from cached backdrops.
     On constrained WebKit (iPhone Safari), never overwrite a crisp server snapshot with a client WebGL capture. */
  const capturedRevision = useRef<number>(-1)
  useEffect(() => {
    if (!register || !ready || crop !== null) return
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
          cacheKey,
          (nextUrl) => {
            if (!alive) return
            capturedRevision.current = revision
            setCapturedBackdrop({ key: cacheKey, url: nextUrl })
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
  }, [register, ready, crop, backdropUrl, frameId, cacheKey, revision, constrainedWebKit, staticUrl])

  /* Keep live Compose/mount iframes at constant 1x renderScale (= native DPR) across all zoom levels so
     Skia/Compose Density NEVER mutates on zoom (prevents text re-wrapping and font size jumps on zoom in/out).
     Deep zoom (>200%..1600%) crispness is delivered by high-DPI server crop tiles (`useStaticZoomTile`). */

  /* Acquire a serialized cold-mount slot only when no static server snapshot is available. */
  const needsColdSlot = register && !staticPending && !backdropUrl && !selected && !interact && crop === null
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

  /* On desktop, keep up to MAX_DESKTOP_LIVE_MOUNTS frames live continuously across Select/Unselect and V <-> H
     switches without EVER unmounting the iframe (no flicker, no animation reset, no Pause loss, no 16-frame boot spike).
     On constrained iOS WebKit, keep the strict OOM cap (live only for the selected frame in Hand/Interact mode). */
  const desktopLiveGranted = useDesktopLiveSlot(
    cacheKey,
    register && !isHidden && !constrainedWebKit && (onStage || selected),
    selected,
  )
  const keepLiveIframe =
    !register ||
    desktopLiveGranted ||
    (constrainedWebKit && interact && selected) ||
    (selected && allowSelectedIframe) ||
    (!backdropUrl && coldSlotGranted)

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
  const iframeElRef = useRef<HTMLIFrameElement | null>(null)
  const ref = useCallback(
    (el: HTMLIFrameElement | null) => {
      if (iframeElRef.current && iframeElRef.current !== el) {
        releaseMountIframe(iframeElRef.current)
      }
      iframeElRef.current = el
      if (register) {
        registerMountWindow(frameId, el?.contentWindow ?? null)
        useStore.getState().patchMountFrame(frameId, { ready: false })
      }
    },
    [frameId, register],
  )
  const [rawPortalTileActive, setPortalTileActive] = useState(false)
  const isHtmlVectorMount = /\.html(?:$|\?)/i.test(url) && FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY
  const minStaticTileZoom = constrainedWebKit
    ? STATIC_TILE_FROM_ZOOM_CONSTRAINED
    : hasPlayback && !isPaused
      ? 2.0
      : STATIC_TILE_FROM_ZOOM
  const showBackdropCover = Boolean(backdropUrl) && (!keepLiveIframe || !ready)
  const allowZoomTile =
    register && cropEnabled && !isHidden && !interact && !isHtmlVectorMount && (showBackdropCover || !constrainedWebKit)
  const staticZoomTile = useStaticZoomTile(url, surface, x, y, width, height, allowZoomTile, minStaticTileZoom)
  const portalTileActive = Boolean(staticZoomTile && allowZoomTile && rawPortalTileActive)
  const showInlineBackdrop = showBackdropCover && !portalTileActive
  useEffect(() => {
    if (zoomCoverRef.current) zoomCoverRef.current.style.opacity = showInlineBackdrop ? '1' : '0'
  }, [showInlineBackdrop])
  const stageEl =
    typeof x === 'number' && typeof y === 'number' ? (surface?.closest('.stage') as HTMLElement | null) : null
  const tileHostEl = (stageEl?.querySelector('[data-testid="screen-tile-host"]') as HTMLElement | null) ?? stageEl
  return (
    <>
      {/* always the iframe's parent, so the iframe never moves or reloads across selection or V/H tool switches.
          When portalTileActive is true, hide visually (never unmount) so the native-Retina ScreenSpaceZoomTile
          behind .world shines through at 100% physical screen sharpness while all .world overlays stay on top. */}
      <div
        ref={setSurface}
        data-testid="neutral-mount-viewport"
        style={{
          ...(crop
            ? { position: 'absolute', left: crop.x, top: crop.y, width: crop.width, height: crop.height }
            : { width, height }),
          ...(keepLiveIframe ? null : { pointerEvents: 'none' as const }),
          ...(portalTileActive ? { visibility: 'hidden' as const } : null),
        }}
      >
        {keepLiveIframe && (
          <iframe
            ref={ref}
            data-testid="neutral-extension-mount"
            data-mount-frame={frameId}
            data-mount-crop={crop ? `${crop.x},${crop.y},${crop.width},${crop.height}@${crop.scale}` : undefined}
            title={title}
            src={url}
            sandbox="allow-scripts allow-same-origin allow-forms"
            className={cn('block border-none bg-white', className)}
            onLoad={(e) => {
              if (register) {
                registerMountWindow(frameId, e.currentTarget.contentWindow)
                sendToMount(frameId, { type: 'host:requestTree' })
              }
              onLoad?.()
            }}
            style={{
              width: crop ? crop.width : width,
              height: crop ? crop.height : height,
              /* Compose Wasm iframes MUST always counter-zoom so .world CSS zoom never mutates Skiko
                 window.devicePixelRatio / text wrapping on zoom (sharpness >115%..1600% comes from high-DPI
                 server tiles). Pure HTML vector mounts in Chromium inherit CSS zoom cleanly for infinitely
                 crisp 60fps animated vector text at every zoom level. */
              ...(layoutZoom && !isHtmlVectorMount
                ? { zoom: counterZoom(layoutZoom), transform: `scale(${layoutZoom})` }
                : null),
              transformOrigin: '0 0',
              ...style,
            }}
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
          style={{ opacity: showInlineBackdrop ? 1 : 0 }}
        />
      )}
      {allowZoomTile &&
        staticZoomTile &&
        (stageEl && tileHostEl && typeof x === 'number' && typeof y === 'number' ? (
          <ScreenSpaceZoomTile
            stageEl={stageEl}
            portalTarget={tileHostEl}
            backdropUrl={backdropUrl}
            frameX={x}
            frameY={y}
            width={width}
            height={height}
            tile={staticZoomTile}
            minZoom={minStaticTileZoom}
            onActiveChange={setPortalTileActive}
          />
        ) : (
          <img
            data-testid="mount-crop-tile"
            src={staticZoomTile.url}
            alt=""
            draggable={false}
            className="pointer-events-none absolute z-[2] select-none object-fill"
            style={{
              left: staticZoomTile.x,
              top: staticZoomTile.y,
              width: staticZoomTile.width,
              height: staticZoomTile.height,
            }}
          />
        ))}
      {register && !backdropUrl && <MountLoading ready={ready} />}
    </>
  )
}

/** The mount's badge icon: sanitized path data drawn as inline SVG, with its label as the tooltip. */
export function MountBadgeIcon({ badge, size = 12 }: { badge: MountBadge; size?: number }) {
  return (
    <span
      data-testid="mount-badge"
      title={badge.label}
      aria-label={badge.label}
      role="img"
      className="inline-flex shrink-0 items-center text-ink-faint"
    >
      <svg width={size} height={size} viewBox={badge.viewBox} aria-hidden="true">
        {badge.paths.map((p, i) => (
          <path key={i} d={p.d} fill={p.fill ?? 'currentColor'} stroke={p.stroke ?? 'none'} />
        ))}
      </svg>
    </span>
  )
}

/** Crisp paired HTML5 + CSS3 leading badge for standard HTML frames. */
export function HtmlCssBadgeIcon({ size = 12 }: { size?: number }) {
  return (
    <span
      data-testid="html-css-badge"
      title="HTML + CSS"
      aria-label="HTML + CSS"
      role="img"
      className="inline-flex shrink-0 items-center"
    >
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2 3h9.5v16.2L6.75 21 2 19.2V3z" fill="#E34F26" />
        <path d="M12.5 3H22v16.2L17.25 21l-4.75-1.8V3z" fill="#1572B6" />
        <path d="M4.2 7h5.1v1.7H5.9v1.8h3.4v4.6l-2.55.9-2.55-.9v-2.1h1.7v.9l.85.3.85-.3v-1.7H4.2V7z" fill="#FFFFFF" />
        <path
          d="M14.7 7h5.1v1.7h-3.4v1.8h3.4v4.6l-2.55.9-2.55-.9v-2.1h1.7v.9l.85.3.85-.3v-1.7h-3.4V7z"
          fill="#FFFFFF"
        />
      </svg>
    </span>
  )
}

const DEFAULT_COMPOSE_BADGE: MountBadge = {
  label: 'Jetpack Compose',
  viewBox: '0 0 24 24',
  paths: [
    { d: 'M12 2L21 7L12 12L3 7Z', fill: '#3DDC84' },
    { d: 'M3 7L12 12V22L3 17Z', fill: '#4285F4' },
    { d: 'M21 7V17L12 22V12Z', fill: '#073042' },
    { d: 'M12 5L15 7L12 9L9 7Z', fill: '#FFFFFF' },
  ],
}

/** The badge of a mounted frame, or nothing. */
export function MountFrameBadge({ frameId, size }: { frameId: string; size?: number }) {
  const badge = useStore((s) => s.mountFrames[frameId]?.badge ?? null)
  return badge ? <MountBadgeIcon badge={badge} size={size} /> : null
}

/** Leading frame-kind icon: Jetpack Compose (or mount badge) for mounted frames, HTML + CSS for HTML frames. */
export function FrameKindBadge({ frameId, isMount, size = 12 }: { frameId: string; isMount: boolean; size?: number }) {
  const badge = useStore((s) => (isMount ? (s.mountFrames[frameId]?.badge ?? null) : null))
  if (isMount) return <MountBadgeIcon badge={badge ?? DEFAULT_COMPOSE_BADGE} size={size} />
  return <HtmlCssBadgeIcon size={size} />
}

/**
 * Select / Interact, a compact segmented control that sits inline in the selected frame's header,
 * on the title's baseline. An unselected frame shows nothing.
 */
export function MountModeToggle({ frameId, size = 'compact' }: { frameId: string; size?: 'compact' | 'toolbar' }) {
  const interact = useStore((s) => s.mountFrames[frameId]?.interact ?? false)
  const set = (next: boolean) => {
    const store = useStore.getState()
    if (next && store.tool !== 'select') store.setTool('select')
    store.patchMountFrame(
      frameId,
      next ? { interact: true, hoverId: null, hoverBounds: null, inlineEdit: null } : { interact: false },
    )
  }
  const isToolbar = size === 'toolbar'
  const seg = (active: boolean) =>
    cn(
      isToolbar
        ? 'h-[30px] gap-1 rounded-control px-2.5 py-0 text-caption font-medium leading-none touch-manipulation'
        : 'h-4 gap-1 rounded-tag px-1.5 py-0 text-micro leading-none touch-manipulation',
      active ? (isToolbar ? 'bg-sub text-ink shadow-xs' : 'bg-sub text-ink') : 'text-ink-faint hover:text-ink-soft',
    )
  return (
    <div
      data-testid={isToolbar ? 'mobile-mount-mode-toggle' : 'mount-mode-toggle'}
      role="group"
      aria-label="Canvas mode"
      className={cn(
        'pointer-events-auto flex shrink-0 items-center touch-manipulation',
        isToolbar
          ? 'h-9 gap-0.5 rounded-card bg-surface p-[3px] shadow-float'
          : 'h-5 rounded-tag border border-line-soft p-px',
      )}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <Button
        variant="bare"
        size="inline"
        data-testid={isToolbar ? 'mobile-mount-mode-select' : 'mount-mode-select'}
        aria-pressed={!interact}
        className={seg(!interact)}
        onClick={() => set(false)}
      >
        <svg width={isToolbar ? 10 : 8} height={isToolbar ? 10 : 8} viewBox="0 0 8 8" aria-hidden="true">
          <path d="M1 1l5.5 2.2-2.2.9-.9 2.2z" fill="currentColor" />
        </svg>
        Select
      </Button>
      <Button
        variant="bare"
        size="inline"
        data-testid={isToolbar ? 'mobile-mount-mode-interact' : 'mount-mode-interact'}
        aria-pressed={interact}
        className={seg(interact)}
        onClick={() => set(true)}
      >
        <svg width={isToolbar ? 10 : 8} height={isToolbar ? 10 : 8} viewBox="0 0 8 8" aria-hidden="true">
          <path
            d="M2 4.5V1.5a.8.8 0 011.6 0V4l.4-.1a.7.7 0 011 .5l.1-.1a.7.7 0 011 .6V6a1.5 1.5 0 01-1.5 1.5H4A1.5 1.5 0 012.9 7L1.4 5.3a.6.6 0 01.9-.8z"
            fill="currentColor"
          />
        </svg>
        Interact
      </Button>
    </div>
  )
}

const FONT_SCALES = [0.85, 1, 1.25, 1.5] as const
const PLAYBACK_RATES = [0.25, 0.5, 1] as const

/**
 * Compact neutral Environment & Playback mini-bar for a selected mount frame.
 * Rendered only when `mount:ready.capabilities` advertises `"env"` and/or `"playback"`.
 */
export function MountControlBar({ frameId }: { frameId: string }) {
  const st = useStore((s) => s.mountFrames[frameId])
  if (!st || !st.ready) return null
  const hasEnv = st.capabilities.includes('env')
  const hasPlayback = st.capabilities.includes('playback')
  if (!hasEnv && !hasPlayback) return null

  const pill = (active: boolean) =>
    cn(
      'h-4 rounded-tag px-1.5 py-0 text-micro leading-none tabular-nums',
      active ? 'bg-sub font-medium text-ink' : 'text-ink-faint hover:text-ink-soft',
    )

  return (
    <div
      data-testid="mount-control-bar"
      role="toolbar"
      aria-label="Preview environment and playback"
      className="pointer-events-auto absolute bottom-full right-0 z-[5] flex origin-bottom-right items-center gap-1.5 whitespace-nowrap rounded-control border border-line-soft bg-surface px-1.5 py-1 shadow-float"
      style={{ transform: 'scale(calc(1 / var(--zoom, 1))) translateY(-4px)' }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {hasEnv && (
        <>
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-env-theme"
            data-theme={st.env.theme}
            aria-label="Toggle theme"
            aria-pressed={st.env.theme === 'dark'}
            className={cn(pill(st.env.theme === 'dark'), 'gap-1')}
            onClick={() => setMountEnv(frameId, { theme: st.env.theme === 'dark' ? 'light' : 'dark' })}
          >
            {st.env.theme === 'dark' ? (
              <svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M9.8 7.7A4.5 4.5 0 014.3 2.2a4.5 4.5 0 105.5 5.5z" fill="currentColor" />
              </svg>
            ) : (
              <svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true">
                <circle cx="6" cy="6" r="2.5" fill="currentColor" />
                <path
                  d="M6 1v1.4M6 9.6V11M1 6h1.4M9.6 6H11M2.5 2.5l1 1M8.5 8.5l1 1M9.5 2.5l-1 1M3.5 8.5l-1 1"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
              </svg>
            )}
            {st.env.theme === 'dark' ? 'Dark' : 'Light'}
          </Button>
          <div
            data-testid="mount-env-font-scale"
            role="group"
            aria-label="Font scale"
            className="flex items-center gap-0.5 rounded-tag border border-line-soft p-px"
          >
            {FONT_SCALES.map((scale) => {
              const active = Math.abs(st.env.fontScale - scale) < 0.01
              return (
                <Button
                  key={scale}
                  variant="bare"
                  size="inline"
                  data-testid={`mount-env-scale-${scale}`}
                  aria-pressed={active}
                  className={pill(active)}
                  onClick={() => setMountEnv(frameId, { fontScale: scale })}
                >
                  {scale}×
                </Button>
              )
            })}
          </div>
        </>
      )}
      {hasEnv && hasPlayback && <span aria-hidden="true" className="h-3.5 w-px bg-line-soft" />}
      {hasPlayback && (
        <>
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-playback-toggle"
            aria-label={st.playback.paused ? 'Play' : 'Pause'}
            aria-pressed={st.playback.paused}
            className={cn(pill(st.playback.paused), 'gap-1')}
            onClick={() => setMountPlayback(frameId, { paused: !st.playback.paused })}
          >
            {st.playback.paused ? (
              <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                <path d="M1.8 1.2l5 2.8-5 2.8z" fill="currentColor" />
              </svg>
            ) : (
              <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                <path d="M1.5 1.3h1.8v5.4H1.5zm3.2 0h1.8v5.4H4.7z" fill="currentColor" />
              </svg>
            )}
            {st.playback.paused ? 'Play' : 'Pause'}
          </Button>
          <div
            data-testid="mount-playback-speed"
            role="group"
            aria-label="Playback speed"
            className="flex items-center gap-0.5 rounded-tag border border-line-soft p-px"
          >
            {PLAYBACK_RATES.map((rate) => {
              const active = Math.abs(st.playback.rate - rate) < 0.01
              return (
                <Button
                  key={rate}
                  variant="bare"
                  size="inline"
                  data-testid={`mount-playback-rate-${rate}`}
                  aria-pressed={active}
                  className={pill(active)}
                  onClick={() => setMountPlayback(frameId, { rate })}
                >
                  {rate}×
                </Button>
              )
            })}
          </div>
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-playback-step"
            className={pill(false)}
            onClick={() => setMountPlayback(frameId, { stepMs: 16 })}
          >
            +16ms
          </Button>
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-playback-reset"
            className={pill(false)}
            onClick={() => setMountPlayback(frameId, { reset: true })}
          >
            Reset
          </Button>
        </>
      )}
    </div>
  )
}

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
  const interact = useStore((s) => s.tool === 'hand' && !s.panMode)
  const layerHover = useStore((s) => (s.hoveredLayer?.frameId === frameId ? s.hoveredLayer.selector : null))
  const modHeld = useModKeyHeld()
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
        </div>
      )}
      {st.inlineEdit && inlineNode && (
        <MountInlineTextInput frameId={frameId} edit={st.inlineEdit} bounds={inlineNode.bounds} />
      )}
    </>
  )
}
