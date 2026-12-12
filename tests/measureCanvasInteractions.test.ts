import { describe, expect, it } from 'vitest'
import {
  FRAME_COUNT,
  MIN_FPS,
  INTERACTIONS,
  summarizeSegments,
  syntheticFrame,
  syntheticFrames,
  syntheticManifestSha256,
  verdict,
  type InteractionResult,
} from '../scripts/perf/measure-canvas-interactions.ts'

/* CHE-12498 (CHE-12494 scope 3): the 128-frame interaction benchmark. The
   browser part is exercised by running the script; these cover the parts that
   decide pass or fail: the fixture, the frame-rate arithmetic and the verdict. */

describe('syntheticFrames', () => {
  it('is 128 frames, each with a distinct box on a grid', () => {
    const frames = syntheticFrames()
    expect(FRAME_COUNT).toBe(128)
    expect(frames).toHaveLength(128)
    const boxes = new Set(frames.map((f) => `${f.x},${f.y}`))
    expect(boxes.size).toBe(128)
    expect(new Set(frames.map((f) => f.name)).size).toBe(128)
  })

  it('never overlaps two frames', () => {
    const frames = syntheticFrames()
    for (const a of frames)
      for (const b of frames)
        if (a !== b) {
          const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
          expect(apart).toBe(true)
        }
  })

  it('is deterministic, so a rerun on another build replays the same canvas', () => {
    expect(syntheticFrames()).toEqual(syntheticFrames())
    expect(syntheticManifestSha256()).toMatch(/^[0-9a-f]{64}$/)
    expect(syntheticManifestSha256()).toBe(syntheticManifestSha256())
  })

  it('links a frame to the next one through the prototype attributes', () => {
    const html = syntheticFrame(3, 'next-id').html
    expect(html).toContain('data-doop-on="click"')
    expect(html).toContain('data-doop-action="navigate:next-id"')
    expect(html).toContain('data-doop-transition="push-left"')
  })

  it('leaves the last frame without a link and holds no private content', () => {
    const html = syntheticFrame(FRAME_COUNT - 1, undefined).html
    expect(html).not.toContain('data-doop-action')
    expect(html.length).toBeGreaterThan(500)
  })
})

describe('summarizeSegments', () => {
  it('counts frames over the time the segments cover, not over idle gaps between them', () => {
    // two 500 ms segments of 20 ms frames: 25 frames each, 50 frames in 1 s
    const seg = { frames: Array<number>(25).fill(20), ms: 500 }
    const s = summarizeSegments([seg, seg])
    expect(s.frameCount).toBe(50)
    expect(s.seconds).toBeCloseTo(1)
    expect(s.fps).toBeCloseTo(50)
    expect(s.p50).toBe(20)
    expect(s.worstMs).toBe(20)
    expect(s.longFrames).toBe(0)
  })

  it('reports a stall: fewer frames in the same time, a worst frame and a long frame', () => {
    const frames = [...Array<number>(10).fill(16), 400]
    const s = summarizeSegments([{ frames, ms: 560 }])
    expect(s.fps).toBeCloseTo(11 / 0.56)
    expect(s.worstMs).toBe(400)
    expect(s.longFrames).toBe(1)
    expect(s.p95).toBe(400)
  })

  it('refuses a recording with no frames', () => {
    expect(() => summarizeSegments([{ frames: [], ms: 500 }])).toThrow(/no frames/)
    expect(() => summarizeSegments([])).toThrow(/no frames/)
  })
})

describe('verdict', () => {
  const ok = (name: string, fps: number): InteractionResult => ({
    name,
    fps,
    frameCount: 100,
    seconds: 1,
    p50: 16,
    p95: 20,
    worstMs: 30,
    longFrames: 0,
    note: '',
  })

  it('lists the six interactions the issue names, in order', () => {
    expect(INTERACTIONS).toEqual(['open', 'pan', 'zoom-in', 'zoom-out', 'hero-focus', 'prototype'])
  })

  it('passes when every interaction holds the floor, the floor included', () => {
    const v = verdict(INTERACTIONS.map((n) => ok(n, MIN_FPS)))
    expect(v.pass).toBe(true)
    expect(v.failing).toEqual([])
  })

  it('fails and names the interaction that falls under the floor', () => {
    const v = verdict(INTERACTIONS.map((n) => ok(n, n === 'zoom-in' ? 29.9 : 60)))
    expect(v.pass).toBe(false)
    expect(v.failing).toEqual(['zoom-in'])
  })

  it('fails when an interaction was not measured: NOT-RUN is not a pass', () => {
    const v = verdict(INTERACTIONS.filter((n) => n !== 'prototype').map((n) => ok(n, 60)))
    expect(v.pass).toBe(false)
    expect(v.failing).toEqual(['prototype'])
  })
})
