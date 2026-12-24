// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  croppedBox,
  imageHtml,
  imageResizeMode,
  imageShellBox,
  imageShellSrc,
  imageShellStyle,
  keepsRatio,
  pictureBox,
  resizedImage,
} from '../src/lib/imageCrop'
import { resizeFrameRect } from '../src/lib/frameResize'

const shell = (imgStyle: string) =>
  '<!doctype html>\n<html style="width:100%;height:100%;margin:0;"><head></head>' +
  '<body style="width:100%;height:100%;margin:0;" data-doop-canvas-element="true">' +
  `<img data-doop-drawing="image" data-name="shot" src="/a/x.png" alt="shot" style="${imgStyle}"></body></html>`

const PASTED =
  'position:absolute;left:0;top:0;width:100%;height:100%;box-sizing:border-box;margin:0;display:block;object-fit:contain;'

const FULL = { left: 0, top: 0, width: 1, height: 1 }

describe('imageResizeMode', () => {
  it('crops with ⌘ and squishes with ⌃ on a Mac', () => {
    expect(imageResizeMode({ metaKey: true, ctrlKey: false }, true)).toBe('crop')
    expect(imageResizeMode({ metaKey: false, ctrlKey: true }, true)).toBe('squish')
    expect(imageResizeMode({ metaKey: false, ctrlKey: false }, true)).toBeNull()
  })
  it('crops with Ctrl elsewhere, and has no squish', () => {
    expect(imageResizeMode({ metaKey: false, ctrlKey: true }, false)).toBe('crop')
    expect(imageResizeMode({ metaKey: true, ctrlKey: false }, false)).toBeNull()
  })
})

describe('imageShellBox', () => {
  it('reads a pasted image as filling its shell', () => {
    expect(imageShellBox(shell(PASTED), { width: 600, height: 400 })).toEqual({ ...FULL, fit: 'contain' })
    expect(imageShellSrc(shell(PASTED))).toBe('/a/x.png')
    expect(imageShellStyle(shell(PASTED + 'opacity:0.5;border-radius:12px;'))).toMatchObject({
      opacity: '0.5',
      borderTopLeftRadius: '12px',
    })
  })
  it('is null for anything but an image shell', () => {
    const rect = '<!doctype html><html><head></head><body data-doop-canvas-element="true"><div></div></body></html>'
    expect(imageShellBox(rect, { width: 10, height: 10 })).toBeNull()
    const loose = '<!doctype html><html><body><img data-doop-drawing="image"></body></html>'
    expect(imageShellBox(loose, { width: 1, height: 1 })).toBeNull()
  })
})

describe('pictureBox', () => {
  const size = { width: 400, height: 400 }
  it('finds a letterboxed picture inside its box', () => {
    /* a 2:1 picture in a square box sits in its middle half */
    expect(pictureBox({ ...FULL, fit: 'contain' }, size, { width: 800, height: 400 })).toMatchObject({
      left: 0,
      top: 0.25,
      width: 1,
      height: 0.5,
    })
  })
  it('draws a picture at its own size under none, and under scale-down when it is smaller', () => {
    const small = { width: 100, height: 100 }
    const centred = { left: 0.375, top: 0.375, width: 0.25, height: 0.25 }
    expect(pictureBox({ ...FULL, fit: 'none' }, size, small)).toMatchObject(centred)
    expect(pictureBox({ ...FULL, fit: 'scale-down' }, size, small)).toMatchObject(centred)
  })
  it('is the box itself under fill, and unknown while the size has not loaded', () => {
    expect(pictureBox({ ...FULL, fit: 'fill' }, size, null)).toEqual({ ...FULL, fit: 'fill' })
    expect(pictureBox({ ...FULL }, size, null)).toEqual(FULL)
    expect(pictureBox({ ...FULL, fit: 'contain' }, size, null)).toBeNull()
  })
  it('is unknown for an object-position it does not read', () => {
    expect(pictureBox({ ...FULL, fit: 'contain', position: 'left top' }, size, { width: 2, height: 1 })).toBeNull()
  })
})

describe('resizedImage', () => {
  const from = { x: 100, y: 50, width: 600, height: 400 }
  const start = { ...FULL, fit: 'contain' }
  it('scales the whole image by default, how it fits its picture unchanged', () => {
    expect(resizedImage(start, from, { ...from, width: 300, height: 200 }, null)).toEqual(start)
    expect(keepsRatio(null)).toBe(true)
    expect(keepsRatio('crop')).toBe(false)
    expect(keepsRatio('squish')).toBe(false)
  })
  it('stretches the picture over its own box when squished', () => {
    const picture = { left: 0.25, top: 0, width: 0.5, height: 1, fit: 'contain' }
    expect(resizedImage(start, from, { ...from, height: 100 }, 'squish', { squishFrom: picture })).toEqual({
      ...picture,
      fit: 'fill',
    })
  })
  it('keeps the picture still on the canvas when cropped, from any side, its fit unchanged', () => {
    expect(resizedImage(start, from, { ...from, height: 100 }, 'crop')).toMatchObject({ top: 0, height: 4 })
    const to = { x: 250, y: 150, width: 450, height: 300 }
    expect(croppedBox(start, from, to)).toEqual({
      left: -150 / 450,
      top: -100 / 300,
      width: 600 / 450,
      height: 400 / 300,
      fit: 'contain',
    })
  })
  it('crops a turned image in its own axes', () => {
    /* a 100×100 image turned 90° clockwise, its own east edge (pointing down
       the canvas) pulled in by 20: its west edge stays put, so the centre goes
       from (50, 50) to (50, 40) and the unturned box is 80×100 about it */
    const square = { x: 0, y: 0, width: 100, height: 100 }
    const turned = { x: 10, y: -10, width: 80, height: 100 }
    const box = croppedBox({ ...FULL }, square, turned, 90)
    expect(box.left).toBeCloseTo(0)
    expect(box.top).toBeCloseTo(0)
    expect(box.width).toBeCloseTo(100 / 80)
    expect(box.height).toBeCloseTo(1)
  })
})

describe('imageHtml', () => {
  it('writes the box in percentages, clips the document and reads back the same', () => {
    const html = imageHtml(shell(PASTED), { left: 0, top: 0, width: 2, height: 1, fit: 'cover' })
    expect(html).toContain('width: 200%')
    expect(html).toContain('object-fit: cover')
    expect(html).toContain('overflow: hidden')
    expect(imageShellBox(html, { width: 300, height: 400 })).toEqual({
      left: 0,
      top: 0,
      width: 2,
      height: 1,
      fit: 'cover',
    })
  })
})

describe('resizing from the centre', () => {
  const orig = { x: 100, y: 50, width: 200, height: 100 }
  it('moves the opposite edges as far the other way', () => {
    expect(resizeFrameRect('se', orig, { dx: 20, dy: 10 }, { fromCenter: true })).toEqual({
      x: 80,
      y: 40,
      width: 240,
      height: 120,
    })
    expect(resizeFrameRect('n', orig, { dx: 0, dy: 10 }, { fromCenter: true })).toEqual({
      x: 100,
      y: 60,
      width: 200,
      height: 80,
    })
  })
})
