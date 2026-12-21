import { describe, expect, it } from 'vitest'
import { GESTURE_SETTLE_MS, MAX_ROWS, createGesturePerf, gestureKind, zoomBand } from '../src/lib/gesturePerf.ts'

/* RC-318: the collector driven by a scripted clock. `raf` queues the callback; `step(ms)` advances the clock and runs
   the frame it queued, so each interval is exactly what the script says. */
function rig(counts = { visible: 5, live: 2 }, build = 'v1-test') {
  let now = 0
  /* like the browser: every callback queued before a frame runs in that frame */
  let queued: ((t: number) => void)[] = []
  let rafs = 0
  const perf = createGesturePerf({
    build: () => build,
    counts: () => counts,
    raf: (cb) => {
      rafs++
      queued.push(cb)
    },
  })
  const step = (ms: number) => {
    now += ms
    const run = queued
    queued = []
    for (const cb of run) cb(now)
  }
  /** Moves the camera once per frame interval in `intervals`, then lets the gesture settle at 60 Hz. */
  const gesture = (from: { x: number; y: number; zoom: number }, delta: (i: number) => object, intervals: number[]) => {
    let view = from
    for (let i = 0; i < intervals.length; i++) {
      const next = { ...view, ...delta(i) }
      perf.view(view, next, now)
      view = next
      step(intervals[i]!)
    }
    while (queued.length) step(1000 / 60)
    return view
  }
  return {
    perf,
    step,
    gesture,
    rafs: () => rafs,
    pending: () => queued.length > 0,
    at: () => now,
  }
}

const at = (zoom: number) => ({ x: 0, y: 0, zoom })

describe('gesture perf: classification', () => {
  it('names zoom in, zoom out and pan, and nothing for a camera that did not move', () => {
    expect(gestureKind(at(1), at(1.1))).toBe('zoom-in')
    expect(gestureKind(at(1), { x: 5, y: 5, zoom: 0.9 })).toBe('zoom-out')
    expect(gestureKind(at(1), { x: 5, y: 0, zoom: 1 })).toBe('pan')
    expect(gestureKind(at(1), at(1))).toBeNull()
  })
  it('bands the zoom levels the RC-290 journey visits', () => {
    expect([0.12, 0.4, 1, 4].map(zoomBand)).toEqual(['<25%', '25-75%', '75-200%', '>=200%'])
  })
})

describe('gesture perf: smooth and stalled gestures', () => {
  it('a smooth 60 Hz pan: p50/p95 at the refresh period, no stalls, no dropped frames', () => {
    const r = rig()
    r.gesture(at(0.4), (i) => ({ x: -(i + 1) * 10 }), Array(60).fill(1000 / 60))
    const s = r.perf.summary()
    expect(s.rows).toHaveLength(1)
    expect(s.rows[0]).toMatchObject({
      build: 'v1-test',
      gesture: 'pan',
      zoomBand: '25-75%',
      visible: 5,
      live: 2,
      gestures: 1,
      stalls: 0,
      droppedFrames: 0,
      p50Ms: 16.5,
      p95Ms: 16.5,
    })
    expect(s.refreshMs).toBeCloseTo(16.7, 1)
    /* 59 intervals between the 60 moving frames, then the frames until the camera has rested GESTURE_SETTLE_MS */
    expect(s.rows[0]!.frames).toBe(59 + Math.floor(GESTURE_SETTLE_MS / (1000 / 60)) - 1)
  })

  it('a stalled zoom in: the stalls, the dropped frames and the p95 show it', () => {
    const r = rig()
    const intervals = Array.from({ length: 40 }, (_, i) => (i % 10 === 9 ? (1000 / 60) * 6 : 1000 / 60)) // 4 × 100 ms
    r.gesture(at(1), (i) => ({ zoom: 1 + (i + 1) * 0.01 }), intervals)
    const row = r.perf.summary().rows[0]!
    expect(row).toMatchObject({ gesture: 'zoom-in', zoomBand: '75-200%', stalls: 4, maxMs: 100 })
    /* each 100 ms interval at 60 Hz is 5 frames that were never drawn */
    expect(row.droppedFrames).toBe(4 * 5)
    expect(row.p95Ms).toBeGreaterThanOrEqual(100)
    expect(row.p50Ms).toBe(16.5)
  })

  it('a stall longer than the settle window inside a moving gesture keeps it one gesture, every interval counted', () => {
    const r = rig()
    r.gesture(at(1), (i) => ({ x: -(i + 1) * 10 }), [16, 16, 16, 16, 16, 400, 16, 16, 16, 16])
    const row = r.perf.summary().rows[0]!
    expect(row).toMatchObject({ gesture: 'pan', gestures: 1, stalls: 1, maxMs: 400 })
    /* 9 intervals between the 10 moving frames, then 16 ms frames until the camera has rested 150 ms (160 ms: 9 more) */
    expect(row.frames).toBe(9 + Math.ceil(GESTURE_SETTLE_MS / 16) - 1)
  })

  it('a zoom out through bands splits its frames by the band each was drawn at', () => {
    const r = rig()
    r.gesture(at(4), (i) => ({ zoom: 4 * 0.9 ** (i + 1) }), Array(20).fill(1000 / 60))
    const bands = r.perf.summary().rows.map((x) => [x.gesture, x.zoomBand])
    expect(bands).toEqual([
      ['zoom-out', '>=200%'],
      ['zoom-out', '75-200%'],
      ['zoom-out', '25-75%'],
    ])
  })

  it('a zoom out turning straight into a zoom in is two gestures, each frame counted once', () => {
    const r = rig()
    let v = at(1)
    for (let i = 0; i < 10; i++) {
      const next = { ...v, zoom: v.zoom - 0.01 }
      r.perf.view(v, next, r.at())
      v = next
      r.step(16)
    }
    /* the zoom out's next frame is still queued when the zoom in starts */
    for (let i = 0; i < 10; i++) {
      const next = { ...v, zoom: v.zoom + 0.01 }
      r.perf.view(v, next, r.at())
      v = next
      r.step(16)
    }
    while (r.pending()) r.step(16)
    const rows = r.perf.summary().rows
    expect(rows.map((x) => [x.gesture, x.gestures])).toEqual([
      ['zoom-out', 1],
      ['zoom-in', 1],
    ])
    /* one interval per frame: never a second callback chain recording 0 ms intervals */
    for (const x of rows) expect([x.p50Ms, x.maxMs]).toEqual([16.5, 16])
    expect(r.rafs()).toBe(r.at() / 16)
  })
})

describe('gesture perf: hidden time, bounds, reset and off', () => {
  it('time the page spent hidden is never an interval', () => {
    const r = rig()
    r.perf.view(at(1), { x: 1, y: 0, zoom: 1 }, r.at())
    r.step(16)
    r.step(16)
    r.perf.hidden()
    r.step(5_000) // the queued frame runs after the page comes back
    const row = r.perf.summary().rows[0]!
    expect(row.maxMs).toBe(16)
    expect(row.frames).toBe(1)
  })

  it('schedules nothing while no gesture runs, and stops once the camera rests', () => {
    const r = rig()
    r.step(1000)
    expect(r.rafs()).toBe(0)
    r.gesture(at(1), (i) => ({ x: i }), [16, 16, 16])
    expect(r.pending()).toBe(false)
    const after = r.rafs()
    r.step(1000)
    expect(r.rafs()).toBe(after)
  })

  it(`keeps at most ${MAX_ROWS} rows and counts the gestures past them`, () => {
    let live = 0
    const counts = { visible: 1, live: 0 }
    const r = rig(counts)
    for (let i = 0; i < MAX_ROWS + 3; i++) {
      counts.live = live++
      r.gesture(at(1), (j) => ({ x: j + 1 }), [16, 16])
    }
    const s = r.perf.summary()
    expect(s.rows).toHaveLength(MAX_ROWS)
    expect(s.overflow).toBe(3)
  })

  it('reset clears every row', () => {
    const r = rig()
    r.gesture(at(1), (i) => ({ x: i + 1 }), [16, 16])
    r.perf.reset()
    expect(r.perf.summary()).toEqual({ refreshMs: 16.7, overflow: 0, rows: [] })
  })

  it('a row holds counts and labels only: no frame id, name or content', () => {
    const r = rig()
    r.gesture(at(1), (i) => ({ x: i + 1 }), [16, 16])
    expect(Object.keys(r.perf.summary().rows[0]!).sort()).toEqual(
      [
        'build',
        'droppedFrames',
        'durationMs',
        'frames',
        'gesture',
        'gestures',
        'live',
        'maxMs',
        'p50Ms',
        'p95Ms',
        'stalls',
        'visible',
        'zoomBand',
      ].sort(),
    )
  })
})
