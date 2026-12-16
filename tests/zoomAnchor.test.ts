import { describe, expect, it } from 'vitest'
import { menuZoomPivot, wheelZoom, zoomOnPivot } from '../src/lib/zoomAnchor'

/**
 * Zoom by menu, preset, typed level or ⌘± pivots on the selection's centre
 * (the view centre with nothing selected); ⌃-wheel / pinch pivots on the
 * pointer.
 */

const limits = { min: 0.08, max: 16 }
const stage = { width: 1200, height: 800 }
const centre = { x: 600, y: 400 }

/** the world point a stage point shows under a camera */
const world = (vp: { x: number; y: number; zoom: number }, at: { x: number; y: number }) => ({
  x: (at.x - vp.x) / vp.zoom,
  y: (at.y - vp.y) / vp.zoom,
})

/** where a world point lands on the stage under a camera */
const screen = (vp: { x: number; y: number; zoom: number }, at: { x: number; y: number }) => ({
  x: vp.x + at.x * vp.zoom,
  y: vp.y + at.y * vp.zoom,
})

/** an off-centre frame, well right of and below the view centre at 100% */
const frame = { x: 700, y: 500, width: 200, height: 100 }
const frameCentre = { x: 800, y: 550 }

describe('menuZoomPivot', () => {
  it('is the view centre with nothing selected', () => {
    expect(menuZoomPivot({ x: 0, y: 0, zoom: 1 }, null, stage)).toEqual(centre)
  })

  it('is where the selection centre sits on the stage', () => {
    expect(menuZoomPivot({ x: 0, y: 0, zoom: 1 }, frame, stage)).toEqual(frameCentre)
    expect(menuZoomPivot({ x: -100, y: 50, zoom: 1 }, frame, stage)).toEqual({ x: 700, y: 600 })
  })

  it('keeps the selection centre even when it is off the stage', () => {
    /* the frame spans x 1100-1700: its left part is on a 1200px stage, its centre (x 1400) is not */
    const wide = { x: 1100, y: 500, width: 600, height: 100 }
    const vp = { x: 0, y: 0, zoom: 1 }
    expect(menuZoomPivot(vp, wide, stage)).toEqual({ x: 1400, y: 550 })
  })

  it('keeps a partly visible selection partly visible when zooming in', () => {
    const wide = { x: 900, y: 300, width: 800, height: 200 }
    const vp = { x: 0, y: 0, zoom: 1 }
    const next = zoomOnPivot(vp, menuZoomPivot(vp, wide, stage), 4, limits)
    const left = screen(next, { x: wide.x, y: wide.y }).x
    const right = screen(next, { x: wide.x + wide.width, y: wide.y }).x
    /* some of the frame still overlaps the stage */
    expect(left).toBeLessThan(stage.width)
    expect(right).toBeGreaterThan(0)
  })
})

describe('zoomOnPivot', () => {
  it.each([2, 4, 16])('keeps an off-centre selected frame inside the stage at %i00%', (level) => {
    const vp = { x: 0, y: 0, zoom: 1 }
    const pivot = menuZoomPivot(vp, frame, stage)
    const next = zoomOnPivot(vp, pivot, level, limits)
    expect(next.zoom).toBe(level)
    const at = screen(next, frameCentre)
    expect(at.x).toBeGreaterThanOrEqual(0)
    expect(at.x).toBeLessThanOrEqual(stage.width)
    expect(at.y).toBeGreaterThanOrEqual(0)
    expect(at.y).toBeLessThanOrEqual(stage.height)
    expect(at).toEqual(frameCentre)
  })

  it('shows the pivot centre of the view when nothing is selected', () => {
    const vp = { x: 30, y: -40, zoom: 1 }
    const next = zoomOnPivot(vp, menuZoomPivot(vp, null, stage), 4, limits)
    expect(world(next, centre)).toEqual(world(vp, centre))
  })

  it('stops at the camera limits', () => {
    expect(zoomOnPivot({ x: 0, y: 0, zoom: 1 }, centre, 100, limits).zoom).toBe(16)
    expect(zoomOnPivot({ x: 0, y: 0, zoom: 1 }, centre, 0.001, limits).zoom).toBe(0.08)
  })
})

describe('wheelZoom', () => {
  it('keeps the canvas point under the pointer where it was', () => {
    const vp = { x: 40, y: -20, zoom: 1.5 }
    const pointer = { x: 900, y: 150 }
    for (const delta of [-120, -40, 40, 400]) {
      const next = wheelZoom(vp, pointer, delta, limits)
      expect(next.zoom).not.toBe(vp.zoom)
      expect(world(next, pointer).x).toBeCloseTo(world(vp, pointer).x, 9)
      expect(world(next, pointer).y).toBeCloseTo(world(vp, pointer).y, 9)
    }
  })

  it('zooms in on a negative delta and out on a positive one', () => {
    const vp = { x: 0, y: 0, zoom: 1 }
    expect(wheelZoom(vp, centre, -100, limits).zoom).toBeGreaterThan(1)
    expect(wheelZoom(vp, centre, 100, limits).zoom).toBeLessThan(1)
  })

  it('stops at the camera limits and still keeps the pointer point', () => {
    const vp = { x: 0, y: 0, zoom: 15.9 }
    const pointer = { x: 300, y: 300 }
    const next = wheelZoom(vp, pointer, -4000, limits)
    expect(next.zoom).toBe(16)
    expect(world(next, pointer).x).toBeCloseTo(world(vp, pointer).x, 9)
  })
})
