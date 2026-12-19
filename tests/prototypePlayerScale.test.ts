// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mountScaleStyle } from '../src/components/PrototypePlayer'

describe('prototype player mount scaling', () => {
  it('uses zoom (pixel density) on Chromium, never a stretching transform', () => {
    expect(mountScaleStyle(1.5, true)).toEqual({ zoom: 1.5 })
    expect(mountScaleStyle(2, true)).not.toHaveProperty('transform')
  })
  it('keeps the transform elsewhere and does nothing at 1×', () => {
    expect(mountScaleStyle(1.5, false)).toEqual({ transform: 'scale(1.5)' })
    expect(mountScaleStyle(1, true)).toEqual({})
  })
  it('caps Chromium zoom within the safe WebGL2 backing limit and puts the remainder in transform', () => {
    /* 375×810 at 1440px wide (3.84×) on DPR 2 would ask WebGL2 for 2880×6221 px; cap backing side at 4096 */
    const capped = mountScaleStyle(3.84, true, { width: 375, height: 810 }, 2)
    const zoom = Number(capped.zoom)
    const match = /^scale\(([^)]+)\)$/.exec(String(capped.transform))
    expect(zoom).toBeGreaterThan(1)
    expect(810 * zoom * 2).toBeLessThanOrEqual(4096.01)
    expect(match).not.toBeNull()
    expect(zoom * Number(match![1])).toBeCloseTo(3.84, 5)

    /* within the cap stays pure zoom with no transform */
    expect(mountScaleStyle(1.5, true, { width: 375, height: 810 }, 2)).toEqual({ zoom: 1.5 })
    /* downscales keep pure zoom since they shrink the backing buffer */
    expect(mountScaleStyle(0.5, true, { width: 3000, height: 3000 }, 2)).toEqual({ zoom: 0.5 })
    /* when even 1× already exceeds the cap, fall back cleanly to transform without zoom */
    expect(mountScaleStyle(2, true, { width: 3000, height: 3000 }, 2)).toEqual({ transform: 'scale(2)' })
  })
})
