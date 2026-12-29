import { performanceSample, type PerfKind } from '../../shared/canvasPerformance'
import { currentPageCanvas } from './pages'
import { detectMountUrl } from './neutralMountBridge'
import { useStore } from './store'
import { getMountSnapshotUrl, subscribeMountSnapshots } from './mountKeepAlive'

const boots = new Map<string, { at: number; ready: boolean; picture: string | null }>()

export function navigateMount(iframe: HTMLIFrameElement, src: string, frameId?: string): void {
  if (frameId) boots.set(frameId, { at: performance.now(), ready: false, picture: getMountSnapshotUrl(frameId) })
  iframe.setAttribute('src', src)
}

export function forgetMountTiming(frameId: string): void {
  boots.delete(frameId)
}

function recordFirstFrame(id: string, at: number): void {
  boots.delete(id)
  sendPerformance('screen', { firstFrameMs: performance.now() - at })
}

export function sendPerformance(kind: PerfKind, rows: Record<string, number>): void {
  if (navigator.doNotTrack === '1' || localStorage.getItem('doop:gesture-perf') === '0') return
  const sample = performanceSample({ kind, rows })
  if (sample)
    void fetch('/api/performance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sample),
      keepalive: true,
    }).catch(() => {})
}
export function installLoadPerformance(stage: HTMLElement): () => void {
  let started = performance.now(),
    first = true,
    complete = false,
    last = -1,
    lastVisible = -1,
    timer = 0
  const sample = () => {
    timer = 0
    if (document.hidden) return
    const s = useStore.getState(),
      v = s.viewport
    const visible = (currentPageCanvas()?.frames ?? []).filter(
      (f) =>
        !f.hidden &&
        detectMountUrl(f.html) &&
        f.x * v.zoom + v.x < stage.clientWidth &&
        f.y * v.zoom + v.y < stage.clientHeight &&
        (f.x + f.width) * v.zoom + v.x > 0 &&
        (f.y + f.height) * v.zoom + v.y > 0,
    )
    const pictures = visible.filter((f) => getMountSnapshotUrl(f.id)).length
    const missing = visible.length - pictures
    const rows = { visible: visible.length, pictures, grey: missing, loading: missing }
    const elapsed = performance.now() - started
    if (visible.length && (pictures !== last || visible.length !== lastVisible)) {
      last = pictures
      lastVisible = visible.length
      const finished = pictures === visible.length && !complete
      sendPerformance('load', {
        ...rows,
        ...(pictures && first ? { firstPictureMs: elapsed } : {}),
        ...(finished ? { allPicturesMs: elapsed } : {}),
      })
      first &&= pictures === 0
      complete ||= finished
    }
  }
  // Warm snapshot reads can finish in a burst. Send one coalesced update per window.
  const schedule = () => {
    if (!timer) timer = window.setTimeout(sample, 250)
  }
  const unsub = useStore.subscribe((s, prev) => {
    if (s.canvas?.id !== prev.canvas?.id || s.activePageId !== prev.activePageId) {
      started = performance.now()
      first = true
      complete = false
      last = -1
      lastVisible = -1
      boots.clear()
      schedule()
    }
    if (s.mountFrames !== prev.mountFrames) {
      for (const [id, boot] of boots) {
        const state = s.mountFrames[id]
        if (!state || state === prev.mountFrames[id]) continue
        if (state.ready && !boot.ready) {
          boot.ready = true
          sendPerformance('screen', { bootMs: performance.now() - boot.at })
        }
        if (boot.ready && state.painted) recordFirstFrame(id, boot.at)
      }
      schedule()
    }
  })
  const off = subscribeMountSnapshots(() => {
    for (const [id, boot] of boots) {
      const picture = getMountSnapshotUrl(id)
      if (boot.ready && picture && picture !== boot.picture) recordFirstFrame(id, boot.at)
    }
    schedule()
  })
  stage.addEventListener('load', schedule, true)
  document.addEventListener('visibilitychange', schedule)
  schedule()
  return () => {
    unsub()
    off()
    clearTimeout(timer)
    stage.removeEventListener('load', schedule, true)
    document.removeEventListener('visibilitychange', schedule)
  }
}
