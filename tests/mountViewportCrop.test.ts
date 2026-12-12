import { describe, expect, it } from 'vitest'
import { computeMountViewportCrop, sameMountViewportCrop } from '../src/lib/mountViewportCrop'

const stage = { width: 1000, height: 800 }
const frameRect = { x: 0, y: 0, width: 400, height: 300 }

describe('computeMountViewportCrop (CHE-12553)', () => {
  it('is null at or below 400%: full-frame render scale handles 1x-4x', () => {
    for (const zoom of [0.5, 1, 2, 4]) {
      expect(computeMountViewportCrop({ frameRect, viewport: { x: 0, y: 0, zoom }, stage })).toBeNull()
    }
  })

  it('is null when the frame does not intersect the stage', () => {
    // frame spans screen x -6400..0 at 16x: it touches the stage edge but covers no pixel
    expect(computeMountViewportCrop({ frameRect, viewport: { x: -6400, y: 0, zoom: 16 }, stage })).toBeNull()
    expect(computeMountViewportCrop({ frameRect, viewport: { x: 5000, y: 0, zoom: 16 }, stage })).toBeNull()
    expect(computeMountViewportCrop({ frameRect, viewport: { x: 0, y: -9000, zoom: 16 }, stage })).toBeNull()
  })

  it('at 1600% crops to the visible frame-local bounds plus 15% overhang, on whole design pixels', () => {
    // stage 1000x800 at 16x shows 62.5 x 50 design px starting at frame (0, 0)
    const crop = computeMountViewportCrop({ frameRect, viewport: { x: 0, y: 0, zoom: 16 }, stage })
    // overhang 15% of 62.5 = 9.375 and of 50 = 7.5, clamped at the frame's top-left
    expect(crop).toEqual({ x: 0, y: 0, width: 72, height: 58, scale: 16 })
  })

  it('follows a pan and stays inside the frame', () => {
    // the camera moved so the frame's design point (100, 80) is at the stage's top-left
    const crop = computeMountViewportCrop({ frameRect, viewport: { x: -1600, y: -1280, zoom: 16 }, stage })!
    expect(crop.x).toBe(90) // 100 - 9.375 -> floor
    expect(crop.y).toBe(72) // 80 - 7.5 -> floor
    expect(crop.x + crop.width).toBeLessThanOrEqual(400)
    expect(crop.y + crop.height).toBeLessThanOrEqual(300)
    expect(crop.width).toBe(82) // ceil(100 + 62.5 + 9.375) = 172 - 90
    expect(crop.height).toBe(66) // ceil(80 + 50 + 7.5) = 138 - 72
  })

  it('clamps the overhang to the frame edge on the far side', () => {
    const crop = computeMountViewportCrop({
      frameRect,
      viewport: { x: -(400 - 20) * 16, y: -(300 - 20) * 16, zoom: 16 },
      stage,
    })!
    expect(crop.x + crop.width).toBe(400)
    expect(crop.y + crop.height).toBe(300)
  })

  it('honours the frame position on the canvas', () => {
    const moved = { x: 1000, y: 500, width: 400, height: 300 }
    const crop = computeMountViewportCrop({ frameRect: moved, viewport: { x: -16000, y: -8000, zoom: 16 }, stage })
    expect(crop).toEqual({ x: 0, y: 0, width: 72, height: 58, scale: 16 })
  })

  it('caps the scale to [4, 16]', () => {
    const at = (zoom: number) => computeMountViewportCrop({ frameRect, viewport: { x: 0, y: 0, zoom }, stage })?.scale
    expect(at(4.5)).toBe(4.5)
    expect(at(24)).toBe(16)
  })

  it('is null when the crop covers 85% or more of the frame: no benefit over full-frame', () => {
    // a small frame that mostly fits the stage at 5x
    const small = { x: 0, y: 0, width: 100, height: 100 }
    expect(computeMountViewportCrop({ frameRect: small, viewport: { x: 0, y: 0, zoom: 5 }, stage })).toBeNull()
  })

  it('is null for non-finite or empty inputs', () => {
    expect(computeMountViewportCrop({ frameRect, viewport: { x: 0, y: 0, zoom: NaN }, stage })).toBeNull()
    expect(
      computeMountViewportCrop({ frameRect: { ...frameRect, width: 0 }, viewport: { x: 0, y: 0, zoom: 16 }, stage }),
    ).toBeNull()
    expect(
      computeMountViewportCrop({ frameRect, viewport: { x: 0, y: 0, zoom: 16 }, stage: { width: 0, height: 800 } }),
    ).toBeNull()
  })
})

describe('sameMountViewportCrop', () => {
  it('compares rect and scale, and null with null', () => {
    const a = { x: 1, y: 2, width: 3, height: 4, scale: 8 }
    expect(sameMountViewportCrop(null, null)).toBe(true)
    expect(sameMountViewportCrop(a, null)).toBe(false)
    expect(sameMountViewportCrop(a, { ...a })).toBe(true)
    expect(sameMountViewportCrop(a, { ...a, scale: 9 })).toBe(false)
    expect(sameMountViewportCrop(a, { ...a, x: 2 })).toBe(false)
  })
})
