// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  clampImagePan,
  coverImageRect,
  croppedBox,
  cropToShellPatch,
  cropToStylePatch,
  cropZoomFactor,
  imageHtml,
  imageResizeMode,
  imageShellBox,
  imageShellSrc,
  imageShellStyle,
  initialCropImageRect,
  keepsRatio,
  parseBackgroundSize,
  parseObjectViewBox,
  parsePosition,
  pictureBox,
  resizeCropBox,
  resizeCropImage,
  resizedImage,
  sliderToZoom,
  snapPanToCenter,
  zoomCropImage,
  zoomToSlider,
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

describe('image position helpers', () => {
  it('parses CSS object-position and background-position values', () => {
    expect(parsePosition(undefined)).toEqual({ x: 50, y: 50 })
    expect(parsePosition('center')).toEqual({ x: 50, y: 50 })
    expect(parsePosition('left top')).toEqual({ x: 0, y: 0 })
    expect(parsePosition('top left')).toEqual({ x: 0, y: 0 })
    expect(parsePosition('right bottom')).toEqual({ x: 100, y: 100 })
    expect(parsePosition('25% 75%')).toEqual({ x: 25, y: 75 })
    expect(parsePosition('20%')).toEqual({ x: 20, y: 50 })
    expect(parsePosition('bottom')).toEqual({ x: 50, y: 100 })
    expect(parsePosition('right 10% bottom 20%')).toEqual({ x: 90, y: 80 })
    // Pixel offset converted against box/drawn difference: box=200, drawn=400, -100px => 50%
    expect(parsePosition('-100px -50px', { width: 200, height: 200 }, { width: 400, height: 300 })).toEqual({
      x: 50,
      y: 50,
    })
  })
})

describe('crop mode math & CSS round-trip', () => {
  const box = { width: 400, height: 300 }
  const natural = { width: 800, height: 400 } // 2:1 landscape

  it('parses object-view-box inset values', () => {
    expect(parseObjectViewBox('none')).toBeNull()
    expect(parseObjectViewBox('inset(0% 0% 0% 0%)')).toBeNull()
    expect(parseObjectViewBox('inset(10%)')).toEqual({ top: 10, right: 10, bottom: 10, left: 10 })
    expect(parseObjectViewBox('inset(10% 20%)')).toEqual({ top: 10, right: 20, bottom: 10, left: 20 })
    expect(parseObjectViewBox('inset(5% 10% 15% 20%)')).toEqual({ top: 5, right: 10, bottom: 15, left: 20 })
    expect(parseObjectViewBox('inset(50% 0% 50% 0%)')).toBeNull()
  })

  it('parses background-size values into pixel dimensions', () => {
    expect(parseBackgroundSize('cover', box, natural)).toEqual({ width: 600, height: 300 })
    expect(parseBackgroundSize('contain', box, natural)).toEqual({ width: 400, height: 200 })
    expect(parseBackgroundSize('225% auto', box, natural)).toEqual({ width: 900, height: 450 })
    expect(parseBackgroundSize('auto 150%', box, natural)).toEqual({ width: 900, height: 450 })
    expect(parseBackgroundSize('500px 250px', box, natural)).toEqual({ width: 500, height: 250 })
  })

  it('computes cover rect and clamps pan without exposing gaps', () => {
    const cover = coverImageRect(box, natural, { x: 50, y: 50 })
    expect(cover).toEqual({ x: -100, y: 0, width: 600, height: 300 })
    expect(clampImagePan({ ...cover, x: 50, y: 20 }, { x: 0, y: 0, ...box })).toEqual({
      x: 0,
      y: 0,
      width: 600,
      height: 300,
    })
    expect(clampImagePan({ ...cover, x: -300, y: -20 }, { x: 0, y: 0, ...box })).toEqual({
      x: -200,
      y: 0,
      width: 600,
      height: 300,
    })
  })

  it('round-trips img crop (cover pan only, and zoomed object-view-box)', () => {
    // Pan-only cover: no object-view-box needed
    const panned = { x: -150, y: 0, width: 600, height: 300 }
    const panPatch = cropToStylePatch('img', box, panned, natural)
    expect(panPatch).toEqual({
      'object-fit': 'cover',
      'object-position': '75% 50%',
      'object-view-box': null,
    })
    expect(
      initialCropImageRect({
        kind: 'img',
        box,
        natural,
        size: String(panPatch['object-fit']),
        position: String(panPatch['object-position']),
      }),
    ).toEqual(panned)

    // Zoomed crop: object-view-box + fallback object-position
    const zoomed = { x: -125, y: -75, width: 900, height: 450 }
    const zoomPatch = cropToStylePatch('img', box, zoomed, natural)
    expect(zoomPatch['object-fit']).toBe('cover')
    expect(zoomPatch['object-view-box']).toBe('inset(16.67% 41.67% 16.67% 13.89%)')
    const reopened = initialCropImageRect({
      kind: 'img',
      box,
      natural,
      size: String(zoomPatch['object-fit']),
      position: String(zoomPatch['object-position']),
      viewBox: String(zoomPatch['object-view-box']),
    })
    expect(reopened.x).toBeCloseTo(zoomed.x, 0)
    expect(reopened.y).toBeCloseTo(zoomed.y, 0)
    expect(reopened.width).toBeCloseTo(zoomed.width, 0)
    expect(reopened.height).toBeCloseTo(zoomed.height, 0)
  })

  it('round-trips background-image crop (cover pan only, and zoomed background-size)', () => {
    const panned = { x: -50, y: 0, width: 600, height: 300 }
    const panPatch = cropToStylePatch('background', box, panned, natural)
    expect(panPatch).toEqual({
      'background-size': 'cover',
      'background-position': '25% 50%',
      'background-repeat': 'no-repeat',
    })

    const zoomed = { x: -125, y: -75, width: 900, height: 450 }
    const zoomPatch = cropToStylePatch('background', box, zoomed, natural)
    expect(zoomPatch).toEqual({
      'background-size': '225% auto',
      'background-position': '25% 50%',
      'background-repeat': 'no-repeat',
    })
    const reopened = initialCropImageRect({
      kind: 'background',
      box,
      natural,
      size: String(zoomPatch['background-size']),
      repeat: String(zoomPatch['background-repeat']),
      position: String(zoomPatch['background-position']),
    })
    expect(reopened.x).toBeCloseTo(zoomed.x, 1)
    expect(reopened.y).toBeCloseTo(zoomed.y, 1)
    expect(reopened.width).toBeCloseTo(zoomed.width, 1)
    expect(reopened.height).toBeCloseTo(zoomed.height, 1)
  })

  it('scales image from handles while preserving ratio and covering box', () => {
    const boxRect = { x: 0, y: 0, ...box }
    const start = coverImageRect(box, natural)
    // Pull SE handle outward by 200px: width grows from 600 to 800, height to 400
    const grown = resizeCropImage('se', start, boxRect, natural, { dx: 200, dy: 0 })
    expect(grown.width).toBeCloseTo(800, 1)
    expect(grown.height).toBeCloseTo(400, 1)
    expect(grown.x).toBeLessThanOrEqual(0)
    expect(grown.x + grown.width).toBeGreaterThanOrEqual(box.width)
    // Pulling SE handle inward past cover clamps at minimum cover size (600x300)
    const shrunk = resizeCropImage('se', grown, boxRect, natural, { dx: -500, dy: 0 })
    expect(shrunk.width).toBeCloseTo(600, 1)
    expect(shrunk.height).toBeCloseTo(300, 1)
  })

  it('crops a standalone image shell box and writes frame + percentage html patch', () => {
    const frame = { x: 100, y: 50, width: 400, height: 200, rotation: 0, html: shell(PASTED) }
    const startBox = { x: 0, y: 0, width: 400, height: 200 }
    const image = { x: 0, y: 0, width: 400, height: 200 }
    const cropped = resizeCropBox('e', startBox, image, { dx: -100, dy: 0 })
    expect(cropped).toEqual({ x: 0, y: 0, width: 300, height: 200 })

    const patch = cropToShellPatch(frame, cropped, image)
    expect(patch.x).toBe(100)
    expect(patch.y).toBe(50)
    expect(patch.width).toBe(300)
    expect(patch.height).toBe(200)
    const readBack = imageShellBox(patch.html!, { width: 300, height: 200 })
    expect(readBack).toMatchObject({ left: 0, top: 0, height: 1, fit: 'cover' })
    expect(readBack?.width).toBeCloseTo(4 / 3, 5)

    // Squished (`object-fit: fill`) standalone image preserves stretched fit when cropped
    const stretchedPatch = cropToShellPatch(frame, cropped, image, 'fill')
    expect(imageShellBox(stretchedPatch.html!, { width: 300, height: 200 })).toMatchObject({ fit: 'fill' })
  })

  it('zooms crop image around the box center and clamps pan', () => {
    const boxRect = { x: 0, y: 0, ...box }
    const start = coverImageRect(box, natural, { x: 50, y: 50 })
    expect(cropZoomFactor(start, box, natural)).toBeCloseTo(1, 4)

    const zoomed = zoomCropImage(start, boxRect, natural, 2)
    expect(cropZoomFactor(zoomed, box, natural)).toBeCloseTo(2, 4)
    expect(zoomed.width).toBeCloseTo(1200, 1)
    expect(zoomed.height).toBeCloseTo(600, 1)
    // Center of box (200, 150) remains at center of image (0.5, 0.5)
    expect((200 - zoomed.x) / zoomed.width).toBeCloseTo(0.5, 4)
    expect((150 - zoomed.y) / zoomed.height).toBeCloseTo(0.5, 4)

    // Zooming below 1 clamps to cover
    const back = zoomCropImage(zoomed, boxRect, natural, 0.5)
    expect(cropZoomFactor(back, box, natural)).toBeCloseTo(1, 4)
  })

  it('snaps a panned picture to the box centre on each axis within tolerance', () => {
    const box = { x: 0, y: 0, width: 100, height: 100 }
    // picture centre at (54, 130), box centre at (50, 50): x is within 6, y is not
    const snap = snapPanToCenter({ x: -96, y: -20, width: 300, height: 300 }, box, 6)
    expect(snap).toEqual({ image: { x: -100, y: -20, width: 300, height: 300 }, x: true, y: false })
    // an axis the picture only just covers has nowhere to go, so it draws no line
    expect(snapPanToCenter({ x: -96, y: 0, width: 300, height: 100 }, box, 6)).toMatchObject({ x: true, y: false })
    expect(snapPanToCenter({ x: -96, y: -20, width: 300, height: 300 }, box, -1)).toMatchObject({ x: false, y: false })
  })

  it('maps the zoom slider logarithmically over the whole range the handles zoom', () => {
    expect(zoomToSlider(1)).toBe(0)
    expect(zoomToSlider(5)).toBeLessThan(1)
    expect(zoomToSlider(20)).toBe(1)
    expect(zoomToSlider(40)).toBe(1)
    expect(sliderToZoom(0)).toBe(1)
    expect(sliderToZoom(1)).toBeCloseTo(20)
    expect(sliderToZoom(zoomToSlider(8))).toBeCloseTo(8)
    expect(sliderToZoom(zoomToSlider(1.15))).toBeCloseTo(1.15)
  })
})
