import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import type { ElementComment } from '../../shared/types'
import { FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY } from '../lib/layoutZoom'
import { fetchBuildId, mountDocumentIsError, mountMetaUrl, withBuildId } from '../lib/mountBuild'
import { useStore } from '../lib/store'
import { mountCommentHit } from '../lib/mountComment'
import { frameCommentAnchor, type CommentAnchorHit } from '../lib/commentPayload'
import { sameMountViewportCrop } from '../lib/mountViewportCrop'
import { MOUNT_PAGE_PROTOCOL } from '../../shared/mountPage'
import {
  findMountNode,
  MOUNT_PROTOCOL,
  parseMountMessage,
  type HostToMount,
  type MountBounds,
  type MountNode,
  type MountSessionPreset,
  type MountSource,
  type MountViewportCrop,
} from '../lib/neutralMountBridge'
import {
  computePreviewSlice,
  FORM_FACTORS,
  initialPreviewState,
  PIN_SIZE,
  previewBoxSize,
  previewPins,
  previewReducer,
  previewSliceCovers,
  previewStatus,
  samePreviewSlice,
  shortBuildId,
  type PreviewLiveStatus,
  type PreviewRect,
  type PreviewSlice,
  sameSession,
  sourceExcerpt,
} from '../lib/mountPreview'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { CodeIcon, HandIcon, HistoryIcon, ScalingIcon, SyncIcon } from './ui/icons'

export type PreviewMode = 'interact' | 'inspect'
export type MountLiveState = PreviewLiveStatus

/** Max WebGL2/Compose backing side (device px) kept inside CSS `zoom`; overflow moves to `transform`. */
const MAX_MOUNT_ZOOM_PX = 4096

/** Where Chromium takes zoom as pixel density the mount is drawn at `zoom`, so the page rasterizes at the scaled
 *  density and stays crisp; a `transform: scale` would stretch a 1× bitmap. Other engines keep the transform. */
export function mountScaleStyle(
  scale: number,
  density = FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY,
  size?: { width: number; height: number },
  dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1,
): CSSProperties {
  if (scale === 1) return {}
  if (!density) return { transform: `scale(${scale})` }
  const maxSide = size ? Math.max(size.width, size.height) : 0
  const safeDpr = Math.max(1, dpr)
  if (scale > 1 && maxSide * scale * safeDpr > MAX_MOUNT_ZOOM_PX) {
    const maxZoom = MAX_MOUNT_ZOOM_PX / (maxSide * safeDpr)
    return maxZoom <= 1 ? { transform: `scale(${scale})` } : { zoom: maxZoom, transform: `scale(${scale / maxZoom})` }
  }
  return { zoom: scale }
}

/** Drop WebGL contexts (including inside open shadow roots) on unmount so reopen cycles never paint blank. */
function releaseMountIframe(el: HTMLIFrameElement) {
  try {
    const drop = (root: ParentNode) => {
      for (const c of root.querySelectorAll('canvas')) {
        ;((c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null)
          ?.getExtension?.('WEBGL_lose_context')
          ?.loseContext()
        c.width = c.height = 1
      }
      for (const n of root.querySelectorAll('*')) if (n.shadowRoot) drop(n.shadowRoot)
    }
    if (el.contentDocument) drop(el.contentDocument)
  } catch {
    /* cross-origin */
  }
  try {
    el.src = 'about:blank'
  } catch {
    /* detached */
  }
}

/** What a ready screen may send the player besides the mount protocol: its prototype actions. */
export interface ScreenMessage {
  type?: string
  interaction?: unknown
  press?: boolean
}

const NO_NODES: MountNode[] = []

/** How long a build may take to post `mount:ready` before it counts as failed. */
const PREVIEW_READY_TIMEOUT_MS = 30_000
/** How often the preview asks `meta.json` for a newer build while it is open. */
const BUILD_POLL_MS = 15_000
/** How long a new build may take to show the carried-over session before it is swapped in anyway. */
const SESSION_CARRY_MS = 3_000
const HOTSPOT_FLASH_MS = 950
const TAP_TARGET_TIMEOUT_MS = 2_000
let tapTargetRequestId = 0

interface ReadyInfo {
  screen: string
  sessions: boolean
  viewportCrop: boolean
  tapTargets: boolean
  presets: MountSessionPreset[]
}

function measureVisibleInBox(boxEl: HTMLElement | null): PreviewRect | null {
  const scroller = boxEl?.parentElement
  if (!boxEl || !scroller) return null
  const [b, s] = [boxEl.getBoundingClientRect(), scroller.getBoundingClientRect()]
  if (b.width <= 0 || b.height <= 0 || s.width <= 0 || s.height <= 0) return null
  return {
    left: Math.max(0, s.left - b.left),
    top: Math.max(0, s.top - b.top),
    right: Math.min(b.width, s.right - b.left),
    bottom: Math.min(b.height, s.bottom - b.top),
  }
}

/** Run `fn` after two animation frames in `win` (Compose `ViewportCrop` settle), with a 400 ms fallback. */
function afterTwoFrames(win: Window | null | undefined, fn: () => void): () => void {
  let done = false
  const finish = () => !done && ((done = true), window.clearTimeout(timer), fn())
  const timer = window.setTimeout(finish, 400)
  try {
    if (win?.requestAnimationFrame) win.requestAnimationFrame(() => win.requestAnimationFrame(finish))
    else finish()
  } catch {
    /* an isolated screen: its frames cannot be watched, so the timer settles it */
  }
  return () => ((done = true), window.clearTimeout(timer))
}

/**
 * A mounted screen in the prototype player, live: Interact hands the pointer to the screen, Inspect shields it and
 * picks layers (with their Kotlin line); sample states and Reset drive the screen's own session; a newer build loads
 * out of sight and replaces this one only once it is ready, carrying the session over, and a build that fails leaves
 * the last good one on screen with Retry. Nothing here writes to the canvas: the frame, its size and its build stay.
 */
export function MountPreview({
  frameId,
  frameName,
  url,
  frameSize,
  layoutSize,
  scale,
  mode,
  onModeChange,
  formFactor,
  onFormFactorChange,
  comments,
  controlsEl,
  sideEl,
  readyTimeoutMs = PREVIEW_READY_TIMEOUT_MS,
  onReady,
  onLiveState,
  onScreenMessage,
  onCommentPick,
  flashHotspotsRef,
  children,
}: {
  frameId: string
  frameName: string
  url: string
  frameSize: { width: number; height: number }
  /** the size the screen is laid out at (the frame's, or a picked form factor) */
  layoutSize: { width: number; height: number }
  scale: number
  mode: PreviewMode
  onModeChange: (mode: PreviewMode) => void
  formFactor: string | null
  onFormFactorChange: (id: string | null) => void
  comments: readonly ElementComment[]
  /** where the control bar goes (the player's bottom strip); nothing is drawn there until it exists */
  controlsEl: HTMLElement | null
  /** where the Inspect card goes (the player's side column) */
  sideEl: HTMLElement | null
  readyTimeoutMs?: number
  /** once, when the first build says `mount:ready` (the player holds a transition until then) */
  onReady?: () => void
  /** the screen on show: loading, ready or failed */
  onLiveState?: (state: MountLiveState) => void
  /** a message from the ready live screen that is not the mount protocol */
  onScreenMessage?: (data: ScreenMessage) => void
  /** set while a comment is being placed: the next click picks the layer under it and never reaches the screen */
  onCommentPick?: (hit: CommentAnchorHit) => void
  flashHotspotsRef?: Ref<() => void>
  children?: ReactNode
}) {
  const t = useT()
  const [state, dispatch] = useReducer(previewReducer, initialPreviewState)
  const stateRef = useRef(state)
  useLayoutEffect(() => {
    stateRef.current = state
  })
  const boxRef = useRef<HTMLDivElement>(null)
  const storeHasCrop = useStore((s) => s.mountFrames[frameId]?.capabilities.includes('viewportCrop') ?? false)
  const likelyCrop = storeHasCrop || mountMetaUrl(url) !== null || !/\.html(?:$|\?)/i.test(url)
  const [cropCapable, setCropCapable] = useState<boolean | null>(null)
  const [cropReload, setCropReload] = useState(0)
  const activeCropMode = cropCapable ?? likelyCrop
  const bootedZoomed = useRef(new Set<number>())
  const lastPostedCrop = useRef(new Map<number, MountViewportCrop | null>())
  const cropReadyCancel = useRef(new Map<number, () => void>())
  const iframes = useRef(new Map<number, HTMLIFrameElement>())
  /* every build's iframe this preview drew, so one that goes (a swap, a dropped build, closing) lets go of its GL */
  const drawn = useRef(new Map<number, HTMLIFrameElement>())
  const [ready, setReady] = useState<Record<number, ReadyInfo>>({})
  const [trees, setTrees] = useState<Record<number, MountNode[]>>({})
  const [selected, setSelected] = useState<MountNode | null>(null)
  const [hover, setHover] = useState<MountBounds | null>(null)
  const [source, setSource] = useState<MountSource | null>(null)
  const [sourcePending, setSourcePending] = useState(false)
  /* what the live screen last said it shows: the sample picker names it when it is one of the samples */
  const [liveSession, setLiveSession] = useState<string | null>(null)
  /** the live screen's last session: carried to a new build so a swap never loses what is being tried */
  const session = useRef<string | null>(null)
  /** a new build that is ready but still taking the carried session */
  const carrying = useRef<{ key: number; session: string; timer: number } | null>(null)
  const latest = useRef({ onReady, onLiveState, onScreenMessage })
  useLayoutEffect(() => {
    latest.current = { onReady, onLiveState, onScreenMessage }
  })
  /* the player hears once that the screen is ready (it holds a transition until then) */
  const announced = useRef(false)
  const box = previewBoxSize(layoutSize, scale)
  const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1
  const [slice, setSlice] = useState<PreviewSlice>(() =>
    computePreviewSlice({ layoutSize, box, scale, visibleInBox: null, dpr }),
  )
  const sliceRef = useRef(slice)
  useLayoutEffect(() => {
    sliceRef.current = slice
  })

  const post = useCallback((key: number | undefined, msg: HostToMount) => {
    if (key === undefined) return
    iframes.current.get(key)?.contentWindow?.postMessage({ protocol: MOUNT_PROTOCOL, ...msg }, '*')
  }, [])

  const [hotspots, setHotspots] = useState<{ reqId: string; targets: MountBounds[] } | null>(null)
  const pendingHotspots = useRef<{ reqId: string; screen: string } | null>(null)
  const hotspotTimer = useRef<number | undefined>(undefined)
  const clearHotspots = useCallback(() => {
    pendingHotspots.current = null
    window.clearTimeout(hotspotTimer.current)
    setHotspots(null)
  }, [])

  const syncCrop = useCallback(
    (key: number, crop: MountViewportCrop | null) => {
      const had = lastPostedCrop.current.has(key)
      const prev = lastPostedCrop.current.get(key) ?? null
      if (had ? sameMountViewportCrop(prev, crop) : crop === null) return
      lastPostedCrop.current.set(key, crop)
      post(key, { type: 'host:setViewportCrop', crop })
    },
    [post],
  )

  const finishCarry = useCallback((key: number) => {
    const c = carrying.current
    if (c?.key !== key) return
    window.clearTimeout(c.timer)
    carrying.current = null
    dispatch({ type: 'ready', key })
  }, [])

  /* the bridge: messages from either iframe, told apart by their window */
  useEffect(() => {
    function onMsg(ev: MessageEvent) {
      let key: number | null = null
      for (const [k, el] of iframes.current) if (el.contentWindow && el.contentWindow === ev.source) key = k
      if (key === null) return
      const st = stateRef.current
      const live = key === st.live?.key
      if (ev.data?.protocol === MOUNT_PAGE_PROTOCOL) {
        if (ev.data.type === 'page:error') dispatch({ type: 'timeout', key, reason: t('preview.frameFailed') })
        return
      }
      const msg = parseMountMessage(ev.data)
      if (!msg) {
        /* a booting screen's taps and actions never reach the prototype */
        const data = ev.data as ScreenMessage | null
        if (live && st.liveStatus === 'ready' && data && typeof data.type === 'string')
          latest.current.onScreenMessage?.(data)
        return
      }
      if (msg.type === 'mount:ready') {
        if (live) clearHotspots()
        const info: ReadyInfo = {
          screen: msg.preview,
          sessions: !!msg.capabilities?.includes('session'),
          viewportCrop: !!msg.capabilities?.includes('viewportCrop'),
          tapTargets: !!msg.capabilities?.includes('tapTargets'),
          presets: msg.sessionPresets ?? [],
        }
        if (info.viewportCrop && bootedZoomed.current.has(key)) {
          /* Skiko caches devicePixelRatio at boot: if a .html viewportCrop mount booted under CSS zoom,
             reload once cleanly at zoom=1 before revealing so backing pixels match native DPR. */
          bootedZoomed.current.delete(key)
          lastPostedCrop.current.delete(key)
          setCropCapable(true)
          setCropReload((n) => n + 1)
          return
        }
        setCropCapable(info.viewportCrop)
        setReady((r) => ({ ...r, [key]: info }))
        post(key, { type: 'host:requestTree' })
        const finishReady = () => {
          const carry = session.current
          if (!live && key === st.staged?.key && !msg.unavailable && info.sessions && carry !== null) {
            post(key, { type: 'host:setSession', session: carry })
            const timer = window.setTimeout(() => finishCarry(key), SESSION_CARRY_MS)
            carrying.current = { key, session: carry, timer }
            return
          }
          dispatch({ type: 'ready', key, unavailable: msg.unavailable?.message })
        }
        if (info.viewportCrop && !msg.unavailable && sliceRef.current.crop !== null) {
          syncCrop(key, sliceRef.current.crop)
          cropReadyCancel.current.get(key)?.()
          cropReadyCancel.current.set(
            key,
            afterTwoFrames(iframes.current.get(key)?.contentWindow, () => {
              cropReadyCancel.current.delete(key)
              finishReady()
            }),
          )
          return
        }
        finishReady()
        return
      }
      if (msg.type === 'mount:session') {
        const carried = carrying.current?.key === key
        if (live || carried) {
          if (live && session.current !== msg.session) clearHotspots()
          session.current = msg.session
          setLiveSession(msg.session)
        }
        if (carried && msg.session === carrying.current?.session) finishCarry(key)
        return
      }
      /* a new build's tree is kept too, so its pins are in place the moment it is swapped in */
      if (msg.type === 'mount:tree') {
        setTrees((t) => ({ ...t, [key]: msg.nodes }))
        return
      }
      if (!live) return
      switch (msg.type) {
        case 'mount:screen': {
          clearHotspots()
          setReady((current) => {
            const entry = current[key]
            return entry ? { ...current, [key]: { ...entry, screen: msg.preview } } : current
          })
          break
        }
        case 'mount:tapTargets': {
          const pending = pendingHotspots.current
          if (st.liveStatus !== 'ready' || pending?.reqId !== msg.reqId || pending.screen !== msg.screen) break
          clearHotspots()
          if (!msg.targets.length) break
          setHotspots({ reqId: msg.reqId, targets: msg.targets })
          hotspotTimer.current = window.setTimeout(clearHotspots, HOTSPOT_FLASH_MS)
          break
        }
        case 'mount:selection': {
          const node = msg.node ?? null
          setSelected(node)
          setSource(null)
          setSourcePending(!!msg.nodeId)
          if (msg.nodeId) post(key, { type: 'host:requestSource', nodeId: msg.nodeId })
          break
        }
        case 'mount:hover':
          setHover(msg.nodeId ? (msg.bounds ?? null) : null)
          break
        case 'mount:source': {
          const { type: _type, ...src } = msg
          setSource(src)
          setSourcePending(false)
          break
        }
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [post, finishCarry, syncCrop, clearHotspots, t])

  useEffect(
    () => () => {
      window.clearTimeout(hotspotTimer.current)
      if (carrying.current) window.clearTimeout(carrying.current.timer)
      for (const cancel of cropReadyCancel.current.values()) cancel()
      cropReadyCancel.current.clear()
    },
    [],
  )

  /* which build: meta.json on open, every 15 s while open and when the window comes back into focus */
  const metaUrl = mountMetaUrl(url)
  useEffect(() => {
    if (!metaUrl) {
      dispatch({ type: 'build', id: null })
      return
    }
    const ctl = new AbortController()
    const check = async () => {
      const id = await fetchBuildId(metaUrl, fetch, ctl.signal)
      if (!ctl.signal.aborted) dispatch({ type: 'build', id })
    }
    void check()
    const timer = window.setInterval(() => void check(), BUILD_POLL_MS)
    const onFocus = () => void check()
    window.addEventListener('focus', onFocus)
    return () => {
      ctl.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [metaUrl])

  /* a build that never says it is ready failed: the live one shows an error, a staged one is dropped */
  const liveKey = state.live?.key
  const liveLoading = state.liveStatus === 'loading'
  const stagedKey = state.staged?.key
  const timeoutReason = useRef('')
  useLayoutEffect(() => {
    timeoutReason.current = t('preview.startFailed', { seconds: Math.round(readyTimeoutMs / 1000) })
  })
  useEffect(() => {
    if (liveKey === undefined || !liveLoading) return
    const timer = window.setTimeout(
      () => dispatch({ type: 'timeout', key: liveKey, reason: timeoutReason.current }),
      readyTimeoutMs,
    )
    return () => window.clearTimeout(timer)
  }, [liveKey, liveLoading, readyTimeoutMs])
  useEffect(() => {
    if (stagedKey === undefined) return
    const timer = window.setTimeout(
      () => dispatch({ type: 'timeout', key: stagedKey, reason: timeoutReason.current }),
      readyTimeoutMs + SESSION_CARRY_MS,
    )
    return () => window.clearTimeout(timer)
  }, [stagedKey, readyTimeoutMs])

  /* a new live screen starts with no selection; its tree comes on ready */
  const [seenLive, setSeenLive] = useState(liveKey)
  if (seenLive !== liveKey) {
    setSeenLive(liveKey)
    setSelected(null)
    setSource(null)
    setHover(null)
  }

  /* Inspect off: the screen keeps no hover outline */
  const [seenMode, setSeenMode] = useState(mode)
  if (seenMode !== mode) {
    setSeenMode(mode)
    setHover(null)
  }

  const retry = useCallback(async () => {
    const id = metaUrl ? await fetchBuildId(metaUrl) : null
    dispatch({ type: 'retry', id })
  }, [metaUrl])

  const status = previewStatus(state)
  const liveReady = status.state === 'ready'
  useEffect(() => {
    latest.current.onLiveState?.(status.state)
    if (status.state !== 'ready' || announced.current) return
    announced.current = true
    latest.current.onReady?.()
  }, [status.state])
  /* a screen not ready yet is out of reach: no taps, no focus, nothing for assistive tech */
  useLayoutEffect(() => {
    for (const [k, el] of iframes.current) el.toggleAttribute('inert', !(k === liveKey && liveReady))
  })
  useLayoutEffect(() => {
    for (const [k, el] of drawn.current)
      if (k !== liveKey && k !== stagedKey) {
        releaseMountIframe(el)
        drawn.current.delete(k)
      }
  })
  useEffect(() => {
    const all = drawn.current
    return () => {
      for (const el of all.values()) releaseMountIframe(el)
      all.clear()
    }
  }, [])
  const info = liveKey !== undefined ? ready[liveKey] : undefined
  const nodes = (liveKey !== undefined ? trees[liveKey] : undefined) ?? NO_NODES
  const pins = previewPins(comments, frameId, nodes, scale, box)
  const shownSelection = selected ? (findMountNode(nodes, selected.id) ?? selected) : null
  const root = nodes[0]
  const sampleLabel = info?.presets.find((p) => sameSession(p.session, liveSession))?.label ?? null

  /* Keep the viewportCrop slice aligned across scaling switches, alignment changes (Fit width <-> Fill), resizes and scroll. */
  const { width: layoutW, height: layoutH } = layoutSize
  const { width: boxW, height: boxH } = box
  const refreshSlice = useCallback(
    (force: boolean) => {
      if (!activeCropMode) return
      const curBox = { width: boxW, height: boxH }
      const vis = measureVisibleInBox(boxRef.current)
      if (!force && vis && previewSliceCovers(sliceRef.current, vis, curBox)) return
      const curDpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1
      const next = computePreviewSlice({
        layoutSize: { width: layoutW, height: layoutH },
        box: curBox,
        scale,
        visibleInBox: vis,
        dpr: curDpr,
      })
      if (!samePreviewSlice(sliceRef.current, next)) setSlice((sliceRef.current = next))
    },
    [activeCropMode, layoutW, layoutH, boxW, boxH, scale],
  )
  useLayoutEffect(() => refreshSlice(false))
  useLayoutEffect(() => {
    if (!activeCropMode) return
    refreshSlice(true)
    const scroller = boxRef.current?.parentElement
    if (!scroller) return
    const onScroll = () => refreshSlice(false)
    const observer = new ResizeObserver(() => refreshSlice(true))
    scroller.addEventListener('scroll', onScroll, { passive: true })
    observer.observe(scroller)
    return () => (scroller.removeEventListener('scroll', onScroll), observer.disconnect())
  }, [activeCropMode, refreshSlice])

  useLayoutEffect(() => {
    if (liveKey !== undefined && ready[liveKey]?.viewportCrop) syncCrop(liveKey, slice.crop)
    if (stagedKey !== undefined && ready[stagedKey]?.viewportCrop) syncCrop(stagedKey, slice.crop)
  }, [liveKey, stagedKey, ready, slice.crop, syncCrop])

  useImperativeHandle(
    flashHotspotsRef,
    () => () => {
      if (!liveReady || !info?.tapTargets || mode !== 'interact') return
      clearHotspots()
      const reqId = `present-tap-targets-${++tapTargetRequestId}`
      pendingHotspots.current = { reqId, screen: info.screen }
      hotspotTimer.current = window.setTimeout(clearHotspots, TAP_TARGET_TIMEOUT_MS)
      post(liveKey, { type: 'host:requestTapTargets', reqId })
    },
    [clearHotspots, info, liveKey, liveReady, mode, post],
  )
  /* Invalidate the request as well as the overlay when its coordinates stop matching the viewport. */
  useLayoutEffect(() => {
    const scroller = boxRef.current?.parentElement
    if (!flashHotspotsRef || !scroller) return
    scroller.addEventListener('scroll', clearHotspots, { passive: true })
    window.addEventListener('resize', clearHotspots)
    return () => {
      clearHotspots()
      scroller.removeEventListener('scroll', clearHotspots)
      window.removeEventListener('resize', clearHotspots)
    }
  }, [clearHotspots, flashHotspotsRef, liveKey, liveReady, mode, scale, layoutW, layoutH, slice, url])

  function designPoint(e: { clientX: number; clientY: number; currentTarget: HTMLElement }) {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale }
  }

  const builds = [state.live, state.staged].filter((b) => b !== null).sort((a, b) => a.key - b.key)
  const iframeStyle: CSSProperties = {
    left: activeCropMode ? slice.left : 0,
    top: activeCropMode ? slice.top : 0,
    width: activeCropMode ? slice.width : layoutSize.width,
    height: activeCropMode ? slice.height : layoutSize.height,
    transformOrigin: '0 0',
    ...(activeCropMode
      ? slice.softScale > 1
        ? { transform: `scale(${slice.softScale})` }
        : undefined
      : mountScaleStyle(scale, FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY, layoutSize)),
  }
  const statusLabel =
    status.state === 'ready'
      ? t('preview.statusReady')
      : status.state === 'error'
        ? t('preview.statusError')
        : t('preview.statusLoading')
  const buildLabel = shortBuildId(state.live?.id ?? null)

  return (
    <div
      ref={boxRef}
      className={cn('relative overflow-hidden', liveReady ? 'bg-white' : 'bg-sub')}
      style={box}
      data-mount-preview={frameId}
      data-preview-status={status.state}
      data-preview-mode={mode}
      aria-busy={status.state === 'loading'}
    >
      {builds.map((b) => {
        const staged = b.key === state.staged?.key
        const shown = !staged && liveReady
        return (
          <iframe
            key={`${b.key}:${cropReload}`}
            ref={(el) => {
              if (el) {
                iframes.current.set(b.key, el)
                drawn.current.set(b.key, el)
                if (!activeCropMode && scale !== 1 && !ready[b.key]) bootedZoomed.current.add(b.key)
              } else iframes.current.delete(b.key)
            }}
            title={frameName}
            src={withBuildId(url, b.id)}
            sandbox="allow-scripts allow-same-origin allow-forms"
            className={cn(
              'absolute block border-none',
              shown ? 'bg-white opacity-100' : 'pointer-events-none bg-sub opacity-0',
            )}
            data-preview-build={b.id ?? ''}
            data-preview-role={staged ? 'staged' : 'live'}
            data-testid={staged ? undefined : 'neutral-extension-mount'}
            onLoad={(e) => {
              /* the mount route answered with an error body instead of a screen: it will never say ready */
              let failed = false
              try {
                failed = mountDocumentIsError(e.currentTarget.contentDocument)
              } catch {
                /* cross-origin mount */
              }
              if (failed) dispatch({ type: 'timeout', key: b.key, reason: t('preview.frameFailed') })
            }}
            aria-hidden={!shown || undefined}
            tabIndex={shown ? undefined : -1}
            style={{ ...iframeStyle, visibility: staged ? 'hidden' : undefined }}
          />
        )
      })}

      {flashHotspotsRef && liveReady && hotspots && (
        <div
          key={hotspots.reqId}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 animate-[fade-out_900ms_ease-out_forwards] motion-reduce:animate-none"
        >
          {hotspots.targets.map(({ x, y, width, height }, index) => (
            <div
              key={`${x}:${y}:${width}:${height}:${index}`}
              data-preview-hotspot=""
              className="absolute outline-2 -outline-offset-2 outline-[#0177d3]/90"
              style={{ left: x * scale, top: y * scale, width: width * scale, height: height * scale }}
            />
          ))}
        </div>
      )}

      {/* Inspect: a shield over the screen that picks layers; Interact: nothing over it, the screen takes every tap */}
      {mode === 'inspect' && status.state === 'ready' && (
        <div
          className="absolute inset-0 cursor-crosshair"
          data-preview-shield=""
          onPointerMove={(e) => {
            const p = designPoint(e)
            post(liveKey, { type: 'host:hitTest', x: p.x, y: p.y, mode: 'hover' })
          }}
          onPointerLeave={() => setHover(null)}
          onClick={(e) => {
            const p = designPoint(e)
            post(liveKey, { type: 'host:hitTest', x: p.x, y: p.y, mode: 'select' })
          }}
        />
      )}
      {onCommentPick && status.state === 'ready' && (
        <div
          className="absolute inset-0 z-[1] cursor-crosshair"
          data-proto-comment-shield=""
          onClick={(e) => {
            const p = designPoint(e)
            onCommentPick(mountCommentHit(nodes, p, frameSize.width, frameSize.height) ?? frameCommentAnchor(p))
          }}
        />
      )}
      {mode === 'inspect' && hover && <Outline bounds={hover} scale={scale} className="outline-brand/50" />}
      {mode === 'inspect' && shownSelection && (
        <Outline bounds={shownSelection.bounds} scale={scale} className="outline-2 outline-brand" />
      )}

      {pins.map((pin) => {
        const c = comments.find((x) => x.id === pin.commentId)
        const label = t('preview.pinLabel', { text: c?.text.slice(0, 80) ?? '' })
        const style: CSSProperties = { left: pin.left, top: pin.top, width: PIN_SIZE, height: PIN_SIZE }
        const look =
          'absolute grid place-items-center rounded-full rounded-bl-none bg-brand text-micro text-white shadow-pop'
        /* in Interact a pin is only a marker: it never takes a tap meant for the screen */
        if (mode === 'interact')
          return (
            <span
              key={pin.commentId}
              className={cn(look, 'pointer-events-none opacity-80')}
              style={style}
              data-preview-pin={pin.commentId}
              aria-hidden
            >
              {pin.replies + 1}
            </span>
          )
        return (
          <Button
            key={pin.commentId}
            variant="bare"
            size="inline"
            className={cn(look, 'p-0 text-white hover:bg-brand/90')}
            style={style}
            data-preview-pin={pin.commentId}
            aria-label={label}
            title={c?.text}
            onClick={() => {
              if (pin.nodeId) post(liveKey, { type: 'host:select', nodeId: pin.nodeId })
            }}
          >
            {pin.replies + 1}
          </Button>
        )
      })}

      {liveReady && children}
      {controlsEl &&
        createPortal(
          <div
            className="flex flex-wrap items-center justify-center gap-1 rounded-pill bg-black/65 p-1 text-code-ink backdrop-blur-[6px]"
            role="toolbar"
            aria-label={t('preview.controls')}
            data-proto-menu-trigger=""
            data-preview-controls={frameId}
          >
            <span
              role="status"
              aria-live="polite"
              aria-label={t('preview.statusAria', {
                screen: frameName,
                build: state.live?.id ?? t('preview.buildUnknown'),
                status: statusLabel,
              })}
              className="flex max-w-[420px] min-w-0 items-center gap-1.5 px-2 text-caption text-code-ink/85"
              title={`${info?.screen ?? frameName} · ${state.live?.id ?? t('preview.buildUnknown')}`}
              data-preview-statusline=""
            >
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  status.state === 'ready' ? 'bg-success' : status.state === 'error' ? 'bg-accent-ink' : 'bg-warning',
                )}
              />
              {/* the state first and the build after it, so a long screen name is what gets cut */}
              <span className="shrink-0 font-medium text-code-ink">{statusLabel}</span>
              <span className="min-w-0 truncate">{info?.screen || frameName}</span>
              <span className="shrink-0 font-mono text-micro text-code-ink/70" data-preview-build-label="">
                {buildLabel}
              </span>
              {status.updating && (
                <span className="shrink-0 text-code-ink/70">
                  {t('preview.updating', { build: shortBuildId(state.staged?.id ?? null) })}
                </span>
              )}
            </span>
            {(status.oldBuild || status.state === 'error') && (
              <span className="flex items-center gap-1" data-preview-failure="">
                {status.oldBuild && state.failed && (
                  <span
                    className="rounded-tag bg-warning px-1.5 py-0.5 text-caption text-warning-ink"
                    title={t('preview.buildFailed', {
                      build: state.failed.id ?? t('preview.buildUnknown'),
                      reason: state.failed.reason,
                    })}
                  >
                    {t('preview.oldBuild')}
                  </span>
                )}
                {status.state === 'error' && state.liveError && (
                  <span className="max-w-[240px] truncate text-caption text-code-ink/80" title={state.liveError}>
                    {state.liveError}
                  </span>
                )}
                <Button variant="inverse" size="sm" onClick={() => void retry()}>
                  <SyncIcon size="rail" />
                  {t('preview.retry')}
                </Button>
              </span>
            )}
            <span className="mx-0.5 h-5 w-px bg-white/15" />
            <span role="radiogroup" aria-label={t('preview.mode')} className="flex gap-0.5">
              <ModeButton on={mode === 'interact'} onClick={() => onModeChange('interact')}>
                <HandIcon size="rail" />
                {t('preview.interact')}
              </ModeButton>
              <ModeButton on={mode === 'inspect'} onClick={() => onModeChange('inspect')}>
                <CodeIcon size="rail" />
                {t('preview.inspect')}
              </ModeButton>
            </span>
            {info?.sessions && (
              <>
                <span className="mx-0.5 h-5 w-px bg-white/15" />
                {info.presets.length > 0 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="inverse"
                        size="sm"
                        title={t('preview.sampleTitle')}
                        disabled={status.state !== 'ready'}
                      >
                        {sampleLabel ?? t('preview.sample')}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent width="md" className="z-[90]" data-proto-menu="">
                      <DropdownMenuRadioGroup
                        value={sampleLabel ?? ''}
                        onValueChange={(label) => {
                          const preset = info.presets.find((p) => p.label === label)
                          if (!preset) return
                          post(liveKey, { type: 'host:setSession', session: preset.session })
                        }}
                      >
                        {info.presets.map((p) => (
                          <DropdownMenuRadioItem key={p.label} value={p.label}>
                            {p.label}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                <Button
                  variant="inverse"
                  size="sm"
                  title={t('preview.resetTitle')}
                  disabled={status.state !== 'ready'}
                  onClick={() => {
                    post(liveKey, { type: 'host:setSession', session: null })
                  }}
                >
                  <HistoryIcon size="rail" />
                  {t('preview.reset')}
                </Button>
              </>
            )}
            <span className="mx-0.5 h-5 w-px bg-white/15" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="inverse" size="sm" title={t('preview.sizeTitle')} aria-label={t('preview.size')}>
                  <ScalingIcon size="rail" />
                  {layoutSize.width}×{layoutSize.height}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent width="md" className="z-[90]" data-proto-menu="">
                <DropdownMenuRadioGroup
                  value={formFactor ?? 'frame'}
                  onValueChange={(id) => onFormFactorChange(id === 'frame' ? null : id)}
                >
                  <DropdownMenuRadioItem value="frame">
                    {t('preview.sizeFrame', { width: frameSize.width, height: frameSize.height })}
                  </DropdownMenuRadioItem>
                  {FORM_FACTORS.map((f) => (
                    <DropdownMenuRadioItem key={f.id} value={f.id}>
                      {t('preview.sizePreset', { label: f.label, width: f.width })}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>,
          controlsEl,
        )}

      {sideEl &&
        mode === 'inspect' &&
        createPortal(
          <section
            className="flex min-h-0 flex-col gap-2 rounded-card bg-black/65 p-3 text-code-ink backdrop-blur-[6px]"
            aria-label={t('preview.inspectTitle')}
            data-preview-inspect={frameId}
            data-proto-menu-trigger=""
          >
            <h2 className="text-label font-medium">{t('preview.inspectTitle')}</h2>
            {root && (
              <p className="text-caption text-code-ink/70" data-preview-layout="">
                {t('preview.inspectLayout', {
                  width: Math.round(root.bounds.width),
                  height: Math.round(root.bounds.height),
                })}
              </p>
            )}
            {!shownSelection ? (
              <p className="text-caption text-code-ink/80">{t('preview.inspectHint')}</p>
            ) : (
              <>
                <p className="text-body" data-preview-selected={shownSelection.id}>
                  {shownSelection.name}
                  <span className="ml-1.5 text-caption text-code-ink/60">{shownSelection.kind}</span>
                </p>
                {shownSelection.sourceRef ? (
                  <p className="font-mono text-caption text-code-ink/80" data-preview-source-ref="">
                    {shownSelection.sourceRef}
                  </p>
                ) : (
                  <p className="text-caption text-code-ink/70">{t('preview.inspectNoSource')}</p>
                )}
                {sourcePending && <p className="text-caption text-code-ink/60">{t('preview.inspectLoading')}</p>}
                {source && (
                  <pre
                    className="min-h-0 overflow-auto rounded-row bg-code p-2 font-mono text-micro text-code-ink"
                    data-preview-code={source.filePath}
                  >
                    {sourceExcerpt(source.content, source.highlightLine).map((l) => (
                      <div
                        key={l.number}
                        className={cn('flex gap-2 whitespace-pre', l.hit && 'bg-brand/35')}
                        data-preview-line={l.number}
                        data-preview-hit={l.hit || undefined}
                      >
                        <span className="w-8 shrink-0 text-right text-code-ink/45 select-none">{l.number}</span>
                        <span>{l.text}</span>
                      </div>
                    ))}
                  </pre>
                )}
              </>
            )}
          </section>,
          sideEl,
        )}
    </div>
  )
}

function ModeButton({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      variant="inverse"
      size="sm"
      role="radio"
      aria-checked={on}
      className={cn(on && 'bg-paper/20 text-paper')}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

function Outline({ bounds, scale, className }: { bounds: MountBounds; scale: number; className?: string }) {
  return (
    <div
      className={cn('pointer-events-none absolute rounded-tag outline outline-1', className)}
      style={{
        left: bounds.x * scale,
        top: bounds.y * scale,
        width: bounds.width * scale,
        height: bounds.height * scale,
      }}
    />
  )
}
