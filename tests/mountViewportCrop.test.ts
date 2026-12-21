import { describe, expect, it } from 'vitest'
import {
  computeMountViewportCrop,
  mountCropNearlyWholeFrame,
  mountCropNeedsResend,
  mountCropWindowSize,
  mountVisiblePart,
  sameMountViewportCrop,
  type MountCropInput,
} from '../src/lib/mountViewportCrop'

/* A frame far bigger than any stage below, so the clamp to the frame never hides the cap rules. */
const FRAME = { x: 0, y: 0, width: 6000, height: 4000 }

const input = (over: {
  stage?: { width: number; height: number }
  dpr?: number
  zoom: number
  vx?: number
  vy?: number
  frameRect?: MountCropInput['frameRect']
}): MountCropInput => ({
  frameRect: over.frameRect ?? FRAME,
  viewport: { x: over.vx ?? -over.zoom * 700, y: over.vy ?? -over.zoom * 300, zoom: over.zoom },
  stage: over.stage ?? { width: 1920, height: 1080 },
  dpr: over.dpr ?? 2,
})

const capPx = (stage: { width: number; height: number }, dpr: number) =>
  Math.min(8192, Math.max(3840, Math.ceil(Math.max(stage.width, stage.height) * dpr * 1.3)))

const onGrid = (v: number) => v % 4 === 0

describe('computeMountViewportCrop geometry table (CHE-13044 S1)', () => {
  it.each([1.0, 1.001])('sends no crop at zoom %s', (zoom) => {
    expect(computeMountViewportCrop(input({ zoom }))).toBeNull()
  })

  it.each([1.01, 1.02])('crops at zoom %s with scale 1.05', (zoom) => {
    const r = computeMountViewportCrop(input({ zoom }))
    expect(r).not.toBeNull()
    expect(r!.scale).toBe(1.05)
    expect(r!.soft).toBe(false)
  })

  it('1920 x 1080 at 2 dpr, zoom 16: scale 16, about 140 dp wide, under the 4992 px cap', () => {
    const r = computeMountViewportCrop(input({ zoom: 16 }))!
    expect(r.scale).toBe(16)
    expect(r.width).toBeGreaterThanOrEqual(139.2)
    expect(r.width).toBeLessThanOrEqual(144)
    expect(r.width * 16 * 2).toBeLessThanOrEqual(4992)
    expect(r.soft).toBe(false)
  })

  it('2560 x 1440 at 2 dpr, zoom 1.25: scale 1.25, about 2540 dp, under the 6656 px cap', () => {
    const stage = { width: 2560, height: 1440 }
    const r = computeMountViewportCrop(input({ stage, zoom: 1.25 }))!
    expect(r.scale).toBe(1.25)
    expect(r.width).toBeGreaterThan(2530)
    expect(r.width).toBeLessThan(2550)
    expect(r.width * 1.25 * 2).toBeLessThanOrEqual(capPx(stage, 2))
    expect(capPx(stage, 2)).toBe(6656)
  })

  it('2560 x 1440 at 2 dpr, zoom 1.01: scale 1.05 with the full 12% overhang', () => {
    const stage = { width: 2560, height: 1440 }
    const r = computeMountViewportCrop(input({ stage, zoom: 1.01 }))!
    expect(r.scale).toBe(1.05)
    expect(r.width).toBeGreaterThanOrEqual((2560 / 1.01) * 1.24)
    expect(r.width).toBeLessThanOrEqual((2560 / 1.01) * 1.24 + 8)
    expect(r.width * 1.05 * 2).toBeLessThanOrEqual(6656)
  })

  it('3500 x 2000 at 2 dpr, zoom 1.01: cap 8192, the overhang shrinks first and the scale stays 1.05', () => {
    const stage = { width: 3500, height: 2000 }
    const r = computeMountViewportCrop(input({ stage, zoom: 1.01 }))!
    expect(capPx(stage, 2)).toBe(8192)
    expect(r.scale).toBe(1.05)
    expect(r.soft).toBe(false)
    expect(r.width).toBeGreaterThan(3465.3)
    expect(r.width).toBeLessThan(3910)
    expect(r.width * 1.05 * 2).toBeLessThanOrEqual(8192 + 1e-6)
  })

  it('4400 x 2400 at 2 dpr, zoom 1.2: overhang 0 and a soft scale about 1.12', () => {
    const stage = { width: 4400, height: 2400 }
    const r = computeMountViewportCrop(input({ stage, zoom: 1.2 }))!
    expect(r.soft).toBe(true)
    expect(r.scale).toBeGreaterThan(1.11)
    expect(r.scale).toBeLessThan(1.13)
    expect(r.scale).toBeLessThan(1.2)
    expect(r.width).toBeGreaterThanOrEqual(4400 / 1.2)
    expect(r.width).toBeLessThanOrEqual(4400 / 1.2 + 8)
    expect(r.width * r.scale * 2).toBeLessThanOrEqual(8192 + 1e-6)
  })

  it('4400 x 2400 at 2 dpr, zoom 1.01: null, the visible part at scale 1 exceeds 8192 px', () => {
    expect(computeMountViewportCrop(input({ stage: { width: 4400, height: 2400 }, zoom: 1.01 }))).toBeNull()
  })

  it('returns null when the frame is off the stage', () => {
    expect(computeMountViewportCrop(input({ zoom: 4, vx: -100000 }))).toBeNull()
    expect(computeMountViewportCrop(input({ zoom: 4, vy: 100000 }))).toBeNull()
  })

  it('returns null for non-finite or empty input', () => {
    expect(computeMountViewportCrop(input({ zoom: Number.NaN }))).toBeNull()
    expect(computeMountViewportCrop(input({ zoom: 4, frameRect: { x: 0, y: 0, width: 0, height: 10 } }))).toBeNull()
    expect(computeMountViewportCrop(input({ zoom: 4, stage: { width: 0, height: 10 } }))).toBeNull()
  })

  it('keeps the invariants over a sweep of zooms, stages and densities', () => {
    for (const stage of [
      { width: 1920, height: 1080 },
      { width: 2560, height: 1440 },
      { width: 3500, height: 2000 },
      { width: 4400, height: 2400 },
    ])
      for (const dpr of [1, 2, 3])
        for (const zoom of [1.01, 1.1, 1.5, 2, 3.34, 4, 8, 12.5, 16, 40]) {
          const r = computeMountViewportCrop(input({ stage, dpr, zoom, vx: -zoom * 700, vy: -zoom * 300 }))
          if (!r) continue
          if (!r.soft) expect(r.scale).toBeGreaterThanOrEqual(Math.min(zoom, 16) - 1e-9)
          expect(r.scale).toBeLessThanOrEqual(16)
          expect(r.scale).toBeGreaterThanOrEqual(1)
          expect(Math.max(r.width, r.height) * r.scale * dpr).toBeLessThanOrEqual(capPx(stage, dpr) + 1e-6)
        }
  })
})

describe('computeMountViewportCrop overhang, grid and clamp', () => {
  const stage = { width: 1000, height: 1000 }

  it('adds 12% of the visible size on each side below 4x', () => {
    /* zoom 2: the stage shows 500 dp, from frame x 500 */
    const r = computeMountViewportCrop(input({ stage, dpr: 1, zoom: 2, vx: -1000, vy: -1000 }))!
    expect(r.x).toBeCloseTo(440, 3)
    expect(r.y).toBeCloseTo(440, 3)
    expect(r.width).toBeCloseTo(620, 3)
    expect(r.height).toBeCloseTo(620, 3)
  })

  it('adds 8% of the visible size on each side from 4x', () => {
    /* zoom 4: the stage shows 250 dp, from frame x 500 */
    const r = computeMountViewportCrop(input({ stage, dpr: 1, zoom: 4, vx: -2000, vy: -2000 }))!
    /* 480 to 770 rounded outward to multiples of 4 */
    expect(r.x).toBe(480)
    expect(r.width).toBe(292)
  })

  it('rounds the edges outward to multiples of 4 dp: 690.4 to 829.6 becomes 688 to 832', () => {
    const r = computeMountViewportCrop(input({ zoom: 16 }))!
    expect(r.x).toBe(688)
    expect(r.x + r.width).toBe(832)
    expect(r.y).toBe(292)
    expect(r.y + r.height).toBe(376)
    expect(r.scale).toBe(16)
  })

  it('puts every edge on a multiple of 4 dp and keeps the visible part inside the crop', () => {
    const vx = -1234.567
    const vy = -777.77
    const zoom = 3.34
    const r = computeMountViewportCrop(input({ stage, dpr: 1, zoom, vx, vy }))!
    for (const v of [r.x, r.y, r.width, r.height, r.x + r.width, r.y + r.height]) expect(onGrid(v)).toBe(true)
    expect(r.y).toBeLessThanOrEqual(-vy / zoom)
    expect(r.y + r.height).toBeGreaterThanOrEqual((1000 - vy) / zoom)
    expect(r.x).toBeLessThanOrEqual(-vx / zoom)
    expect(r.x + r.width).toBeGreaterThanOrEqual((1000 - vx) / zoom)
  })

  it('clamps the crop to the frame', () => {
    const r = computeMountViewportCrop(input({ stage, dpr: 1, zoom: 4, vx: 0, vy: 0 }))!
    expect(r.x).toBe(0)
    expect(r.y).toBe(0)
    /* 0 to 270 rounded outward */
    expect(r.width).toBe(272)
    const small = { x: 0, y: 0, width: 300, height: 200 }
    const c = computeMountViewportCrop(input({ stage, dpr: 1, zoom: 2, vx: 0, vy: 0, frameRect: small }))!
    expect(c.x + c.width).toBeLessThanOrEqual(300)
    expect(c.y + c.height).toBeLessThanOrEqual(200)
  })

  it('reports the frame size as baseWidth and baseHeight', () => {
    const frameRect = { x: 40, y: 50, width: 1234, height: 987 }
    const r = computeMountViewportCrop(input({ stage, dpr: 1, zoom: 3, vx: -150, vy: -150, frameRect }))!
    expect(r.baseWidth).toBe(1234)
    expect(r.baseHeight).toBe(987)
  })

  it('does not put the soft flag on anything but a reduced scale', () => {
    const r = computeMountViewportCrop(input({ stage, dpr: 1, zoom: 2 }))!
    expect(r.soft).toBe(false)
  })
})

describe('sameMountViewportCrop', () => {
  const a = { x: 1, y: 2, width: 3, height: 4, scale: 2, baseWidth: 100, baseHeight: 50 }

  it('compares every field including the base size', () => {
    expect(sameMountViewportCrop(a, { ...a })).toBe(true)
    expect(sameMountViewportCrop(a, { ...a, baseWidth: 101 })).toBe(false)
    expect(sameMountViewportCrop(a, { ...a, baseHeight: 51 })).toBe(false)
    expect(sameMountViewportCrop(a, { ...a, scale: 2.05 })).toBe(false)
    expect(sameMountViewportCrop(a, { x: 1, y: 2, width: 3, height: 4, scale: 2 })).toBe(false)
  })

  it('treats two nulls as equal and a null against a crop as different', () => {
    expect(sameMountViewportCrop(null, null)).toBe(true)
    expect(sameMountViewportCrop(a, null)).toBe(false)
    expect(sameMountViewportCrop(null, a)).toBe(false)
  })
})

describe('mountVisiblePart (CHE-13044 S3)', () => {
  it('is the part of the frame on the stage, in frame px', () => {
    const part = mountVisiblePart(input({ zoom: 4, vx: -4 * 700, vy: -4 * 300, stage: { width: 1920, height: 1080 } }))
    expect(part).toEqual({ x: 700, y: 300, width: 480, height: 270 })
  })

  it('is clamped to the frame and null when the frame is off stage or not zoomed', () => {
    const part = mountVisiblePart(
      input({ zoom: 2, vx: 100, vy: 100, frameRect: { x: 0, y: 0, width: 400, height: 300 } }),
    )
    expect(part).toEqual({ x: 0, y: 0, width: 400, height: 300 })
    expect(mountVisiblePart(input({ zoom: 2, vx: 5000, vy: 0 }))).toBeNull()
    expect(mountVisiblePart(input({ zoom: 1 }))).toBeNull()
  })
})

describe('mountCropNeedsResend (CHE-13044 S3)', () => {
  const frame = { x: 0, y: 0, width: 6000, height: 4000 }
  const at = (zoom: number, panX: number) => input({ zoom, vx: -zoom * panX, vy: -zoom * 300, frameRect: frame })
  const next = (zoom: number, panX: number) => computeMountViewportCrop(at(zoom, panX))!
  const part = (zoom: number, panX: number) => mountVisiblePart(at(zoom, panX))!

  it('keeps the crop while the visible part stays well inside it', () => {
    const prev = next(4, 700)
    expect(mountCropNeedsResend(prev, next(4, 705), part(4, 705), 4)).toBe(false)
  })

  it('re-sends once the visible part is within 40% of the overhang from a crop edge', () => {
    const prev = next(4, 700)
    /* the overhang is 8% of the 480 dp visible width = 38.4 dp; 40% of it is 15.36 dp (RC-52: one mount frame of lead) */
    const visibleLeft = 700
    const slack = visibleLeft - prev.x
    expect(slack).toBeGreaterThan(30)
    expect(mountCropNeedsResend(prev, next(4, 700 - (slack - 20)), part(4, 700 - (slack - 20)), 4)).toBe(false)
    expect(mountCropNeedsResend(prev, next(4, 700 - (slack - 12)), part(4, 700 - (slack - 12)), 4)).toBe(true)
    expect(mountCropNeedsResend(prev, next(4, 700 + 400), part(4, 700 + 400), 4)).toBe(true)
  })

  it('re-sends when the scale moves 6% or more, not before', () => {
    const prev = next(4, 700)
    /* a zoom out of 2.5% keeps the sharper crop; 7.5% out asks for a new one */
    expect(mountCropNeedsResend(prev, next(3.9, 700), part(3.9, 700), 3.9)).toBe(false)
    expect(mountCropNeedsResend(prev, next(3.7, 700), part(3.7, 700), 3.7)).toBe(true)
  })

  it('re-sends when the zoom rises past the crop scale and the new crop can meet it', () => {
    /* 334% settles at scale 3.35; a pinch on to 350% is 4.5% more, under the 6% step, yet 3.35 is now below the zoom */
    const prev = next(3.34, 700)
    expect(prev.scale).toBeCloseTo(3.35)
    expect(mountCropNeedsResend(prev, next(3.34, 700), part(3.34, 700), 3.34)).toBe(false)
    expect(mountCropNeedsResend(prev, next(3.5, 700), part(3.5, 700), 3.5)).toBe(true)
    /* and step by step, each rise past the scale in force asks again */
    let held = next(3.34, 700)
    const sent: number[] = []
    for (let zoom = 3.36; zoom <= 3.6; zoom += 0.02) {
      const want = next(zoom, 700)
      if (mountCropNeedsResend(held, want, part(zoom, 700), zoom)) {
        held = want
        sent.push(held.scale)
      }
      expect(held.scale).toBeGreaterThanOrEqual(zoom - 1e-9)
    }
    expect(sent.length).toBeGreaterThan(0)
  })

  it('keeps a crop that is below the zoom when the new crop cannot be sharper', () => {
    const prev = { ...next(4, 700), scale: 3.2 }
    const soft = { ...next(4, 700), scale: 3.2 }
    expect(mountCropNeedsResend(prev, soft, part(4, 700), 4)).toBe(false)
  })

  it('ignores an edge that sits on the frame edge: there is nothing more to draw there', () => {
    const near = input({ zoom: 4, vx: 0, vy: -4 * 300, frameRect: frame })
    const prev = computeMountViewportCrop(near)!
    expect(prev.x).toBe(0)
    expect(mountCropNeedsResend(prev, prev, mountVisiblePart(near)!, 4)).toBe(false)
  })

  it('re-sends when the frame size changed', () => {
    const prev = next(4, 700)
    expect(mountCropNeedsResend({ ...prev, baseWidth: 5000 }, prev, part(4, 700), 4)).toBe(true)
  })
})

describe('RC-249 mountCropWindowSize', () => {
  it('holds every crop the stage can ask for, at any zoom, pan, frame size and pixel ratio', () => {
    let seed = 249
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    for (const [sw, sh, dpr] of [
      [1440, 900, 1],
      [1920, 1080, 2],
      [390, 844, 3],
      [3000, 1800, 2],
    ] as const) {
      const stage = { width: sw, height: sh }
      const win = mountCropWindowSize(stage, dpr)
      for (let i = 0; i < 4000; i++) {
        const zoom = Math.exp(Math.log(1.0011) + rand() * (Math.log(16) - Math.log(1.0011)))
        const frameRect = { x: 0, y: 0, width: 40 + Math.floor(rand() * 6000), height: 40 + Math.floor(rand() * 6000) }
        const viewport = {
          x: -rand() * frameRect.width * zoom + rand() * sw,
          y: -rand() * frameRect.height * zoom + rand() * sh,
          zoom,
        }
        const crop = computeMountViewportCrop({ frameRect, viewport, stage, dpr })
        if (!crop) continue
        expect(Math.round(crop.width * crop.scale)).toBeLessThanOrEqual(win.width)
        expect(Math.round(crop.height * crop.scale)).toBeLessThanOrEqual(win.height)
      }
    }
  })
})

describe('RC-249 mountCropNearlyWholeFrame', () => {
  const frame = { width: 360, height: 810 }
  it('is true for a crop of the whole frame and one a few px short of it, as on the way back to 100%', () => {
    expect(mountCropNearlyWholeFrame({ x: 0, y: 0, width: 360, height: 810, scale: 1.1 }, frame)).toBe(true)
    expect(mountCropNearlyWholeFrame({ x: 0, y: 4, width: 360, height: 806, scale: 1.1 }, frame)).toBe(true)
  })
  it('is false once the stage shows clearly less than the frame on either axis', () => {
    expect(mountCropNearlyWholeFrame({ x: 0, y: 60, width: 360, height: 692, scale: 1.65 }, frame)).toBe(false)
    expect(mountCropNearlyWholeFrame({ x: 40, y: 0, width: 300, height: 810, scale: 1.3 }, frame)).toBe(false)
  })
  it('reads the frame size from the crop when it carries one', () => {
    const crop = { x: 0, y: 0, width: 360, height: 810, scale: 2, baseWidth: 720, baseHeight: 810 }
    expect(mountCropNearlyWholeFrame(crop, frame)).toBe(false)
  })
})
