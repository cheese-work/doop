import { describe, expect, it } from 'vitest'
import {
  FIT_PAD,
  FOCUS_HEIGHT_RATIO,
  FOCUS_MAX_ZOOM,
  NO_INSETS,
  fitBox,
  focusBox,
  springEase,
} from '../src/lib/viewFit'

const stage = { width: 1600, height: 1000 }
const limits = { min: 0.08, max: 16 }
const box = { x: 100, y: 200, width: 400, height: 300 }

/** where the box lands on screen under a camera */
function onScreen(cam: { x: number; y: number; zoom: number }) {
  return {
    left: cam.x + box.x * cam.zoom,
    top: cam.y + box.y * cam.zoom,
    right: cam.x + (box.x + box.width) * cam.zoom,
    bottom: cam.y + (box.y + box.height) * cam.zoom,
  }
}

describe('fitBox', () => {
  it('fits and centres in the whole stage without insets', () => {
    const cam = fitBox(box, stage, NO_INSETS, limits)
    expect(cam.zoom).toBeCloseTo((1000 - FIT_PAD * 2) / 300)
    const r = onScreen(cam)
    expect((r.left + r.right) / 2).toBeCloseTo(800)
    expect((r.top + r.bottom) / 2).toBeCloseTo(500)
  })

  it('fits into the area the panels leave open and centres there', () => {
    const insets = { top: 50, right: 600, bottom: 0, left: 400 }
    const cam = fitBox(box, stage, insets, limits)
    /* 600px open across, 950 down: the width decides */
    expect(cam.zoom).toBeCloseTo((600 - FIT_PAD * 2) / 400)
    const r = onScreen(cam)
    expect(r.left).toBeCloseTo(400 + FIT_PAD)
    expect(r.right).toBeCloseTo(1000 - FIT_PAD)
    expect((r.top + r.bottom) / 2).toBeCloseTo(50 + 950 / 2)
  })

  it('caps the zoom at the limit', () => {
    const cam = fitBox({ x: 0, y: 0, width: 10, height: 10 }, stage, NO_INSETS, { min: 0.08, max: 1.25 })
    expect(cam.zoom).toBe(1.25)
  })

  it('falls back to the whole axis when the panels leave no room', () => {
    const insets = { top: 0, right: 900, bottom: 0, left: 600 }
    const cam = fitBox(box, stage, insets, limits)
    const r = onScreen(cam)
    expect((r.left + r.right) / 2).toBeCloseTo(800)
  })
})

describe('focusBox (Option A: frame fills ~78% of the open height)', () => {
  const frame = { x: 100, y: 200, width: 412, height: 800 }

  it('zooms so the frame is FOCUS_HEIGHT_RATIO of the open height and centres it', () => {
    const cam = focusBox(frame, stage, NO_INSETS, { min: 0.08, max: 16 })
    expect(FOCUS_HEIGHT_RATIO).toBe(0.78)
    expect(cam.zoom).toBeCloseTo((1000 * 0.78) / 800)
    const left = cam.x + frame.x * cam.zoom
    const top = cam.y + frame.y * cam.zoom
    expect(top + (frame.height * cam.zoom) / 2).toBeCloseTo(500)
    expect(left + (frame.width * cam.zoom) / 2).toBeCloseTo(800)
    expect(frame.height * cam.zoom).toBeCloseTo(780)
  })

  it('measures against the area the panels leave open', () => {
    const insets = { top: 100, right: 0, bottom: 100, left: 0 }
    const cam = focusBox(frame, stage, insets, limits)
    expect(cam.zoom).toBeCloseTo((800 * 0.78) / 800)
    expect(cam.y + (frame.y + frame.height / 2) * cam.zoom).toBeCloseTo(500)
  })

  it('never lets a wide frame overflow the open width', () => {
    const wide = { x: 0, y: 0, width: 4000, height: 300 }
    const cam = focusBox(wide, stage, NO_INSETS, limits)
    expect(wide.width * cam.zoom).toBeLessThanOrEqual(1600 - FIT_PAD * 2 + 0.001)
  })

  it('clamps the zoom to the limits and the focus ceiling', () => {
    expect(focusBox({ x: 0, y: 0, width: 10, height: 10 }, stage, NO_INSETS, limits).zoom).toBe(FOCUS_MAX_ZOOM)
    expect(focusBox({ x: 0, y: 0, width: 90000, height: 90000 }, stage, NO_INSETS, limits).zoom).toBe(limits.min)
  })
})

describe('springEase', () => {
  it('starts at 0, ends at exactly 1 and never overshoots', () => {
    expect(springEase(0)).toBe(0)
    expect(springEase(1)).toBe(1)
    let prev = 0
    for (let t = 0.05; t <= 1; t += 0.05) {
      const v = springEase(t)
      expect(v).toBeGreaterThanOrEqual(prev)
      expect(v).toBeLessThanOrEqual(1)
      prev = v
    }
  })

  it('leaves quickly: past the half-way point well before half the time', () => {
    expect(springEase(0.3)).toBeGreaterThan(0.5)
  })
})
