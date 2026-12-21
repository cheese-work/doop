import { describe, expect, it } from 'vitest'
import {
  blankCells,
  changedShare,
  cropCostPx,
  descendants,
  dominantShare,
  isGpuProcess,
  keepAliveEntries,
  parseColor,
  pickSlotFrames,
  parseCropAttr,
  parsePercent,
  parsePpid,
  parseRect,
  parseVmRssKb,
  parseWindow,
  planPan,
  rectCenter,
  ssim,
  totalCropMegapixels,
  type Raw,
} from '../scripts/mount-zoom-s4/lib'

const solid = (w: number, h: number, rgb: [number, number, number]): Raw => {
  const data = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) data.set([...rgb, 255], i * 4)
  return { data, width: w, height: h, channels: 4 }
}
/** a deterministic textured picture, so SSIM has structure to compare */
const textured = (w: number, h: number, seed = 1): Raw => {
  const img = solid(w, h, [0, 0, 0])
  let s = seed
  for (let i = 0; i < w * h; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    const v = (s >> 8) & 0xff
    img.data.set([v, v, v, 255], i * 4)
  }
  return img
}

describe('crop attribute', () => {
  it('parses what data-mount-crop prints', () => {
    expect(parseCropAttr('0,476,390,368@3.35')).toEqual({ x: 0, y: 476, width: 390, height: 368, scale: 3.35 })
    expect(parseCropAttr('-4.5,12,100,80.25@16')).toEqual({ x: -4.5, y: 12, width: 100, height: 80.25, scale: 16 })
  })
  it('is null for none or a malformed value', () => {
    expect(parseCropAttr(null)).toBeNull()
    expect(parseCropAttr('')).toBeNull()
    expect(parseCropAttr('1,2,3@4')).toBeNull()
    expect(parseCropAttr('a,b,c,d@e')).toBeNull()
  })
  it('costs w x h x scale^2 x dpr^2, the controller rule', () => {
    expect(cropCostPx({ x: 0, y: 0, width: 100, height: 50, scale: 4 }, 2)).toBe(100 * 50 * 16 * 4)
  })
  it('totals megapixels over frames and ignores the uncropped', () => {
    const a = '0,0,100,50@4'
    expect(totalCropMegapixels([a, null, a], 2)).toBeCloseTo((2 * 100 * 50 * 16 * 4) / 1e6, 9)
    expect(totalCropMegapixels([null], 2)).toBe(0)
  })
})

describe('ssim', () => {
  it('is 1 for the same picture', () => {
    const img = textured(64, 64)
    expect(ssim(img, img)).toBeCloseTo(1, 10)
  })
  it('is well below 0.98 for unrelated pictures and above it for a faint change', () => {
    expect(ssim(textured(64, 64, 1), textured(64, 64, 2))).toBeLessThan(0.5)
    const a = textured(64, 64)
    const b: Raw = { ...a, data: new Uint8Array(a.data) }
    for (let i = 0; i < 64; i++) b.data[i * 4] = Math.min(255, b.data[i * 4]! + 3)
    expect(ssim(a, b)).toBeGreaterThan(0.98)
  })
  it('refuses a size mismatch and a picture under one window', () => {
    expect(() => ssim(solid(16, 16, [0, 0, 0]), solid(16, 17, [0, 0, 0]))).toThrow(/size differs/)
    expect(() => ssim(solid(4, 4, [0, 0, 0]), solid(4, 4, [0, 0, 0]))).toThrow(/smaller/)
  })
  it('reads 3 channel data too', () => {
    const rgb: Raw = { data: new Uint8Array(16 * 16 * 3).fill(120), width: 16, height: 16, channels: 3 }
    expect(ssim(rgb, rgb)).toBeCloseTo(1, 10)
  })
})

describe('changedShare', () => {
  it('counts the pixels that differ', () => {
    const a = solid(10, 10, [10, 10, 10])
    const b: Raw = { ...a, data: new Uint8Array(a.data) }
    for (let i = 0; i < 5; i++) b.data[i * 4 + 1] = 99
    expect(changedShare(a, b)).toBeCloseTo(0.05, 10)
    expect(changedShare(a, a)).toBe(0)
  })
})

describe('blank detection', () => {
  const WHITE: [number, number, number] = [255, 255, 255]
  it('counts whole cells of the colour', () => {
    const img = solid(32, 32, [0, 0, 0])
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) img.data.set([255, 255, 255, 255], (y * 32 + x) * 4)
    expect(blankCells(img, WHITE, 16)).toBe(1)
    expect(blankCells(img, WHITE, 8)).toBe(4)
  })
  it('does not count a cell with one other pixel', () => {
    const img = solid(16, 16, WHITE)
    img.data.set([0, 0, 0, 255], 5 * 4)
    expect(blankCells(img, WHITE, 16)).toBe(0)
  })
  it('measures the dominant colour share', () => {
    expect(dominantShare(solid(8, 8, [1, 2, 3]))).toBe(1)
    expect(dominantShare(textured(32, 32))).toBeLessThan(0.1)
  })
  it('reads css colours, and a transparent one as none', () => {
    expect(parseColor('#fff')).toEqual([255, 255, 255])
    expect(parseColor('#0a0b0c')).toEqual([10, 11, 12])
    expect(parseColor('rgb(1, 2, 3)')).toEqual([1, 2, 3])
    expect(parseColor('rgba(1, 2, 3, 0.5)')).toEqual([1, 2, 3])
    expect(parseColor('rgba(0, 0, 0, 0)')).toBeNull()
    expect(parseColor('transparent')).toBeNull()
  })
})

describe('process memory', () => {
  it('reads VmRSS', () => {
    expect(parseVmRssKb('Name:\tchrome\nVmRSS:\t  123456 kB\nThreads:\t4\n')).toBe(123456)
    expect(parseVmRssKb('Name:\tkthread\n')).toBeNull()
  })
  it('reads the parent pid even when the name holds spaces and brackets', () => {
    expect(parsePpid('4242 (chrome (gpu) x) S 4100 4242 4242 0 -1')).toBe(4100)
    expect(parsePpid('garbage')).toBeNull()
  })
  it('finds every descendant', () => {
    const table = new Map([
      [2, 1],
      [3, 2],
      [4, 3],
      [5, 9],
    ])
    expect(descendants(table, 1).sort()).toEqual([2, 3, 4])
    expect(descendants(table, 3)).toEqual([4])
  })
  it('recognises the gpu process', () => {
    expect(isGpuProcess('/opt/chrome\0--type=gpu-process\0--gpu-preferences=x')).toBe(true)
    expect(isGpuProcess('/opt/chrome\0--type=renderer')).toBe(false)
    expect(isGpuProcess('/opt/chrome --type=gpu-process --x')).toBe(true)
  })
})

describe('inputs', () => {
  it('parses a region and gives its centre', () => {
    const r = parseRect('12, 654,366,82', 'ANIM')
    expect(r).toEqual({ x: 12, y: 654, width: 366, height: 82 })
    expect(rectCenter(r)).toEqual({ x: 195, y: 695 })
  })
  it('names the variable of a bad region', () => {
    expect(() => parseRect('1,2,3', 'DOOP_X')).toThrow(/DOOP_X/)
    expect(() => parseRect('1,2,0,4', 'DOOP_X')).toThrow(/invalid/)
  })
  it('parses percents and windows', () => {
    expect(parsePercent('1600%')).toBe(16)
    expect(parsePercent('334')).toBeCloseTo(3.34, 10)
    expect(parsePercent('x')).toBeNull()
    expect(parsePercent('0')).toBeNull()
    expect(parseWindow('2560x1440')).toEqual({ width: 2560, height: 1440 })
    expect(() => parseWindow('2560')).toThrow(/WIDTHxHEIGHT/)
  })
})

describe('pan plan', () => {
  it('moves one window height per second when the frame is tall enough', () => {
    expect(planPan(13504, 1080, 2)).toEqual({ speed: 1080, distance: 2160 })
  })
  it('slows down so the frame bottom stays below the window bottom', () => {
    const p = planPan(2000, 1440, 2)
    expect(p.speed).toBe(280)
    expect(p.distance).toBe(560)
  })
  it('does not move a frame shorter than the window', () => {
    expect(planPan(500, 1080, 2)).toEqual({ speed: 0, distance: 0 })
  })
})

describe('pan slot coverage', () => {
  it('picks one frame per slot and counts only analysed slots (uneven arrivals)', () => {
    /* slots of 100 ms: three frames in slot 0, none in slot 1, one in slot 2 and one at the end */
    const picked = pickSlotFrames([5, 20, 90, 250, 399, 400, 2500], 4, 100)
    expect(picked).toEqual([0, null, 3, 4])
    expect(picked.filter((p) => p !== null).length).toBe(3)
  })
  it('reports no coverage for a pan with no frames', () => {
    expect(pickSlotFrames([], 20, 100).every((p) => p === null)).toBe(true)
  })
})

describe('keep-alive cache entry after zoom-out', () => {
  const frameW = 780
  const keep = { t: 5200, type: 'image/png', width: 780, height: 1688 }
  const backdrop = { t: 5300, type: 'image/png', width: 1560, height: 3376 }
  it('finds the scale-1 capture made after the zoom-out', () => {
    expect(keepAliveEntries([backdrop, keep], 5000, frameW)).toEqual([keep])
  })
  it('rejects a backdrop-only answer (scale 2), however new', () => {
    expect(keepAliveEntries([backdrop], 5000, frameW)).toEqual([])
  })
  it('rejects a capture made before the zoom-out was armed', () => {
    expect(keepAliveEntries([{ ...keep, t: 4999 }], 5000, frameW)).toEqual([])
  })
  it('rejects a non-image blob and a blob not decoded yet', () => {
    expect(
      keepAliveEntries(
        [
          { ...keep, type: 'text/plain' },
          { ...keep, width: 0 },
        ],
        5000,
        frameW,
      ),
    ).toEqual([])
  })
})
