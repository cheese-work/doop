// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mountScaleStyle } from '../src/components/PrototypePlayer'
import { computePreviewSlice, previewBoxSize, previewSliceCovers } from '../src/lib/mountPreview'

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

describe('viewportCrop preview slicing (RC-194)', () => {
  it('floors scaled box dimensions with float slack so content never leaves a 1 px bright seam', () => {
    /* 375 × (764/810) = 353.7037 -> 353 so 706 backing px <= 707 content px at DPR 2 */
    expect(previewBoxSize({ width: 375, height: 810 }, 764 / 810)).toEqual({ width: 353, height: 764 })
    /* exact integer products stay exact despite IEEE-754 noise */
    expect(previewBoxSize({ width: 375, height: 810 }, 733 / 810)).toEqual({ width: 339, height: 733 })
    expect(previewBoxSize({ width: 375, height: 810 }, 1408 / 375)).toEqual({ width: 1408, height: 3041 })
    expect(previewBoxSize({ width: 375, height: 810 }, 1)).toEqual({ width: 375, height: 810 })
  })

  it('keeps 1× screens uncropped when within the backing cap, and slices scaled Fit/Fit-width/Fill cleanly', () => {
    const layoutSize = { width: 375, height: 810 }

    /* Actual 1× at DPR 2: uncropped native 1:1 */
    const actual = computePreviewSlice({
      layoutSize,
      box: { width: 375, height: 810 },
      scale: 1,
      visibleInBox: { left: 0, top: 0, right: 375, bottom: 810 },
      dpr: 2,
    })
    expect(actual).toEqual({ left: 0, top: 0, width: 375, height: 810, crop: null, softScale: 1 })

    /* Fit width and height (downscale < 1) at DPR 1 and DPR 2: whole box in one crop at exact scale */
    const fitScale = 733 / 810
    const fitBox = previewBoxSize(layoutSize, fitScale)
    const fit = computePreviewSlice({
      layoutSize,
      box: fitBox,
      scale: fitScale,
      visibleInBox: { left: 0, top: 0, right: fitBox.width, bottom: fitBox.height },
      dpr: 2,
    })
    expect(fit.left).toBe(0)
    expect(fit.top).toBe(0)
    expect(fit.width).toBe(339)
    expect(fit.height).toBe(733)
    expect(fit.softScale).toBe(1)
    expect(fit.crop).toMatchObject({ x: 0, y: 0, baseWidth: 375, baseHeight: 810, scale: fitScale })

    /* Fill screen (3.75×) at DPR 2: covers centred visible slice [1138..1951] with integer alignment and <= 4096 backing px */
    const fillScale = 1408 / 375
    const fillBox = previewBoxSize(layoutSize, fillScale)
    const fill = computePreviewSlice({
      layoutSize,
      box: fillBox,
      scale: fillScale,
      visibleInBox: { left: 0, top: 1138, right: 1408, bottom: 1951 },
      dpr: 2,
    })
    expect(fill.softScale).toBe(1)
    expect(fill.width * 2).toBeLessThanOrEqual(4096)
    expect(fill.height * 2).toBeLessThanOrEqual(4096)
    expect(fill.top).toBeLessThanOrEqual(1138)
    expect(fill.top + fill.height).toBeGreaterThanOrEqual(1951)
    expect(Number.isInteger(fill.left) && Number.isInteger(fill.top)).toBe(true)
    expect(fill.crop!.y * fill.crop!.scale).toBeCloseTo(fill.top, 6)
    expect(fill.crop!.scale).toBe(fillScale)

    /* Scroll coverage: stays valid inside overhang, asks for update near/past an un-bordered slice edge */
    const fwTop = computePreviewSlice({
      layoutSize,
      box: fillBox,
      scale: fillScale,
      visibleInBox: { left: 0, top: 0, right: 1408, bottom: 797 },
      dpr: 2,
    })
    expect(previewSliceCovers(fwTop, { left: 0, top: 50, right: 1408, bottom: 847 }, fillBox)).toBe(true)
    expect(previewSliceCovers(fwTop, { left: 0, top: 2292, right: 1408, bottom: 3041 }, fillBox)).toBe(false)
  })
})
