import { performanceSample, type PerfKind } from '../../shared/canvasPerformance'
import { currentPageCanvas } from './pages'
import { detectMountUrl } from './neutralMountBridge'
import { useStore } from './store'
import { getMountSnapshotUrl, subscribeMountSnapshots } from './mountKeepAlive'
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
    last = -1,
    timer = 0
  const boots = new Map<string, { at: number; ready: boolean; painted: boolean; picture: string | null }>()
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
    for (const [id, boot] of boots) {
      if (boot.ready && !boot.painted && getMountSnapshotUrl(id) && getMountSnapshotUrl(id) !== boot.picture) {
        boot.painted = true
        sendPerformance('screen', { firstFrameMs: performance.now() - boot.at })
      }
    }
    const elapsed = performance.now() - started
    if (visible.length && pictures !== last) {
      last = pictures
      sendPerformance('load', {
        ...rows,
        ...(pictures && first ? { firstPictureMs: elapsed } : {}),
        ...(pictures === visible.length ? { allPicturesMs: elapsed } : {}),
      })
      first &&= pictures === 0
    }
  }
  const schedule = () => {
    if (!timer) timer = window.setTimeout(sample, 100)
  }
  const unsub = useStore.subscribe((s, prev) => {
    if (s.canvas?.id !== prev.canvas?.id || s.activePageId !== prev.activePageId) {
      started = performance.now()
      first = true
      last = -1
      boots.clear()
      schedule()
    }
    if (s.mountFrames !== prev.mountFrames) {
      for (const [id, state] of Object.entries(s.mountFrames)) {
        if (!state || state === prev.mountFrames[id]) continue
        let boot = boots.get(id)
        if (!boot || (!state.ready && prev.mountFrames[id]?.ready)) {
          boot = { at: performance.now(), ready: false, painted: false, picture: getMountSnapshotUrl(id) }
          boots.set(id, boot)
        }
        if (state.ready && !boot.ready) {
          boot.ready = true
          sendPerformance('screen', { bootMs: performance.now() - boot.at })
        }
        if (state.painted && !boot.painted) {
          boot.painted = true
          sendPerformance('screen', { firstFrameMs: performance.now() - boot.at })
        }
      }
      if (boots.size > 512) boots.clear()
      schedule()
    }
  })
  const off = subscribeMountSnapshots(() => {
    clearTimeout(timer)
    sample()
  })
  stage.addEventListener('load', schedule, true)
  schedule()
  return () => {
    unsub()
    off()
    clearTimeout(timer)
    stage.removeEventListener('load', schedule, true)
  }
}
