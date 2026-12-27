import { installLoadPerformance, sendPerformance } from './canvasPerformance'
import { loadBuildInfo } from './buildInfo'
import { currentPageCanvas } from './pages'
import { useStore } from './store'

/* RC-318: how smooth zoom in, zoom out and pan are, per build, zoom band and visible/live screen count, read
   locally. On by default: `doopGesturePerf.enable()` in the console turns it on for this browser (localStorage),
   `.print()` shows the table, `.reset()` clears it, `.disable()` stops collecting. Bounded numeric summaries go to the same-origin performance endpoint; no
   frame id, name or content is kept: a row holds a build label, a gesture kind, a band and counts. While no gesture
   runs nothing is scheduled; during one, each animation frame adds one interval to a fixed-size histogram. */

export type GestureKind = 'zoom-in' | 'zoom-out' | 'pan'
type View = { x: number; y: number; zoom: number }

/** A camera at rest this long ends the gesture (the same window culling waits for, useCulledFrames). */
export const GESTURE_SETTLE_MS = 150
/** A frame interval over this is a stall (the canvas perf harness's long frame, scripts/perf). */
const STALL_MS = 50
/** Distinct rows kept; a gesture past this is counted in `overflow`, never stored. */
export const MAX_ROWS = 64
const BINS = 191 // 1 ms to 100 ms, 10 ms to 1 s, then one bin for everything slower
const ENABLED_KEY = 'doop:gesture-perf'

export function zoomBand(zoom: number): string {
  return zoom < 0.25 ? '<25%' : zoom < 0.75 ? '25-75%' : zoom < 2 ? '75-200%' : '>=200%'
}

export function gestureKind(prev: View, next: View): GestureKind | null {
  if (next.zoom > prev.zoom) return 'zoom-in'
  if (next.zoom < prev.zoom) return 'zoom-out'
  return next.x !== prev.x || next.y !== prev.y ? 'pan' : null
}

const bin = (ms: number) => (ms < 100 ? Math.floor(ms) : ms < 1000 ? 100 + Math.floor((ms - 100) / 10) : BINS - 1)
const binMid = (i: number) => (i < 100 ? i + 0.5 : i < BINS - 1 ? 100 + (i - 100) * 10 + 5 : 1000)

interface Row {
  build: string
  gesture: GestureKind
  zoomBand: string
  visible: number
  live: number
  gestures: number
  frames: number
  durationMs: number
  maxMs: number
  stalls: number
  hist: Uint32Array
}

export type GestureSummary = Omit<Row, 'hist'> & { p50Ms: number; p95Ms: number; droppedFrames: number }

export interface GesturePerfDeps {
  build: () => string
  counts: () => { visible: number; live: number }
  report?: (kind: GestureKind, rows: Record<string, number>) => void
  raf: (cb: (now: number) => void) => unknown
}

/** The collector without the browser wiring: views and frame times go in, a bounded summary comes out. */
export function createGesturePerf(deps: GesturePerfDeps) {
  const rows = new Map<string, Row>()
  let overflow = 0
  /** the shortest interval seen (4 ms or more): the display's refresh period, for dropped-frame estimates */
  let refreshMs = Infinity
  /** one frame callback at most is queued, whatever gestures start and end before it runs */
  let scheduled = false
  const schedule = () => {
    if (scheduled) return
    scheduled = true
    deps.raf(frame)
  }
  let active: {
    kind: GestureKind
    build: string
    visible: number
    live: number
    zoom: number
    lastChange: number
    lastFrame: number | null
    touched: Set<Row>
    overflowed: boolean
    frames: number
    durationMs: number
    stalls: number
  } | null = null
  const end = () => {
    if (active?.frames)
      deps.report?.(active.kind, {
        frames: active.frames,
        durationMs: active.durationMs,
        stalls: active.stalls,
        visible: active.visible,
        live: active.live,
      })
    if (active?.overflowed) overflow++
    active = null
  }

  /** The row a frame at `zoom` counts in, or null once `MAX_ROWS` rows exist and this one is new. */
  const row = (zoom: number): Row | null => {
    const { build, kind, visible, live } = active!
    const key = `${build}|${kind}|${zoomBand(zoom)}|${visible}|${live}`
    let r = rows.get(key)
    if (!r && rows.size < MAX_ROWS) {
      const band = zoomBand(zoom)
      const counters = { gestures: 0, frames: 0, durationMs: 0, maxMs: 0, stalls: 0, hist: new Uint32Array(BINS) }
      r = { build, gesture: kind, zoomBand: band, visible, live, ...counters }
      rows.set(key, r)
    }
    return r ?? null
  }

  function frame(now: number) {
    scheduled = false
    const a = active
    if (!a) return
    if (a.lastFrame !== null) {
      const ms = now - a.lastFrame
      a.frames++
      a.durationMs += ms
      if (ms > STALL_MS) a.stalls++
      const r = row(a.zoom)
      if (!r) a.overflowed = true
      else {
        if (!a.touched.has(r)) {
          a.touched.add(r)
          r.gestures++
        }
        r.frames++
        r.durationMs += ms
        r.maxMs = Math.max(r.maxMs, ms)
        if (ms > STALL_MS) r.stalls++
        r.hist[bin(ms)]!++
        if (ms >= 4) refreshMs = Math.min(refreshMs, ms)
      }
    }
    /* a frame that draws a camera change keeps the gesture going, however late it comes: a stall is part of it */
    const moved = a.lastFrame === null || a.lastChange >= a.lastFrame
    a.lastFrame = now
    if (!moved && now - a.lastChange >= GESTURE_SETTLE_MS) end()
    else schedule()
  }

  return {
    view(prev: View, next: View, now: number) {
      const kind = gestureKind(prev, next)
      if (!kind) return
      if (active && active.kind !== kind) end()
      if (active) Object.assign(active, { lastChange: now, zoom: next.zoom })
      else {
        const start = { kind, build: deps.build(), ...deps.counts(), zoom: next.zoom, lastChange: now }
        active = {
          ...start,
          lastFrame: null,
          touched: new Set(),
          overflowed: false,
          frames: 0,
          durationMs: 0,
          stalls: 0,
        }
        schedule()
      }
    },
    /** The page went hidden: the gesture ends there, so the time away is never an interval. */
    hidden() {
      end()
    },
    reset() {
      rows.clear()
      overflow = 0
      refreshMs = Infinity
      active = null
    },
    summary(): { refreshMs: number; overflow: number; rows: GestureSummary[] } {
      const refresh = Number.isFinite(refreshMs) ? refreshMs : 1000 / 60
      const out = [...rows.values()].map(({ hist, ...r }) => {
        const at = (p: number) => {
          const rank = Math.max(1, Math.ceil(p * r.frames))
          let seen = 0
          for (let i = 0; i < BINS; i++) if ((seen += hist[i]!) >= rank) return binMid(i)
          return 0
        }
        let dropped = 0
        hist.forEach((n, i) => (dropped += n * Math.max(0, Math.round(binMid(i) / refresh) - 1)))
        const round = (ms: number) => Math.round(ms * 10) / 10
        return {
          ...r,
          durationMs: round(r.durationMs),
          maxMs: round(r.maxMs),
          p50Ms: at(0.5),
          p95Ms: at(0.95),
          droppedFrames: dropped,
        }
      })
      return { refreshMs: Math.round(refresh * 10) / 10, overflow, rows: out }
    },
  }
}

type GesturePerf = ReturnType<typeof createGesturePerf>

declare global {
  interface Window {
    doopGesturePerf?: {
      enable(): void
      disable(): void
      reset(): void
      summary(): ReturnType<GesturePerf['summary']>
      print(): void
    }
  }
}

export function installGesturePerf(stage: HTMLElement): () => void {
  let build = 'unknown'
  const perf = createGesturePerf({
    report: sendPerformance,
    build: () => build,
    raf: (cb) => requestAnimationFrame(cb),
    counts: () => {
      const vp = useStore.getState().viewport
      const w = stage.clientWidth
      const h = stage.clientHeight
      const visible = (currentPageCanvas()?.frames ?? []).filter((f) => {
        const x = f.x * vp.zoom + vp.x
        const y = f.y * vp.zoom + vp.y
        return !f.hidden && x < w && y < h && x + f.width * vp.zoom > 0 && y + f.height * vp.zoom > 0
      }).length
      const live = stage.querySelectorAll('iframe[data-doop-frame], iframe[data-mount-frame]').length
      return { visible, live }
    },
  })
  let stop: (() => void) | null = null
  const onVisibility = () => document.hidden && perf.hidden()
  const start = () => {
    if (stop) return
    void loadBuildInfo().then((info) => (build = info?.label ?? 'unknown'))
    const stopLoad = installLoadPerformance(stage)
    const unsub = useStore.subscribe((s, prev) => {
      if (s.viewport !== prev.viewport && !document.hidden) perf.view(prev.viewport, s.viewport, performance.now())
    })
    document.addEventListener('visibilitychange', onVisibility)
    stop = () => {
      unsub()
      stopLoad()
      document.removeEventListener('visibilitychange', onVisibility)
      perf.hidden()
      stop = null
    }
  }
  window.doopGesturePerf = {
    enable() {
      localStorage.setItem(ENABLED_KEY, '1')
      start()
    },
    disable() {
      localStorage.setItem(ENABLED_KEY, '0')
      stop?.()
    },
    reset: () => perf.reset(),
    summary: () => perf.summary(),
    print() {
      const s = perf.summary()
      console.info(`doop gesture perf · refresh ${s.refreshMs} ms · ${s.overflow} gestures past ${MAX_ROWS} rows`)
      console.table(s.rows)
    },
  }
  if (localStorage.getItem(ENABLED_KEY) !== '0' && navigator.doNotTrack !== '1') start()
  return () => {
    stop?.()
    delete window.doopGesturePerf
  }
}
