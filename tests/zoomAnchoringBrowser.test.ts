import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

/* Zooming by the zoom menu pivots on the selected frame, and ⌃-wheel on the
   pointer: at 400%–1600% the frame stays on the stage instead of sliding off */
describe.skipIf(!findBrowserPath())('zoom anchoring on the real canvas', () => {
  const pages = pagePerTest()
  let page: Page
  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1400, height: 900 })
    /* a frame away from the view centre, with a second one so the fit is not just it */
    await openCanvasPage(page, [
      canvasFrame({ id: 'near', name: 'Near', x: 0, y: 0, width: 300, height: 200 }),
      canvasFrame({ id: 'far', name: 'Far', x: 900, y: 500, width: 300, height: 200 }),
    ])
  })

  /* a frame's surface and title are found by its name: the DOM order is the stacking order, not the canvas's */
  const framePart = (name: string, part: 'title' | 'surface') =>
    page.evaluate(
      (n, which) => {
        const title = [...document.querySelectorAll('[data-frame-title]')].find((t) => t.textContent?.includes(n))
        if (!title) throw new Error(`no frame named ${n}`)
        let frame: Element | null = title
        while (frame && !frame.querySelector('[data-frame-surface]')) frame = frame.parentElement
        const el = which === 'title' ? title : frame?.querySelector('[data-frame-surface]')
        if (!el) throw new Error(`no ${which} for ${n}`)
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
      },
      name,
      part,
    )
  const frameRect = (name: string) => framePart(name, 'surface')
  const stageRect = () =>
    page.$eval('.stage', (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    })
  const zoomLabel = () => page.$eval('[aria-label="Zoom level"] span', (el) => el.textContent)

  /* a real pointer press on the frame's name, as a person selects it */
  async function selectFrame(name: string) {
    const title = await framePart(name, 'title')
    /* the press must land on the name itself, not on a panel or another frame: take the first point along the
       title that is the title (the Agents panel can cover part of it) */
    const box = await page.evaluate(
      (t, n) => {
        const y = (t.top + t.bottom) / 2
        for (let f = 0.05; f < 1; f += 0.05) {
          const x = t.left + (t.right - t.left) * f
          if (document.elementFromPoint(x, y)?.closest('[data-frame-title]')?.textContent?.includes(n)) return { x, y }
        }
        return null
      },
      title,
      name,
    )
    expect(box).not.toBeNull()
    await page.mouse.click(box!.x, box!.y)
    /* the selection ring is drawn on the selected frame alone: assert it is this one */
    await page.waitForFunction(() => document.querySelectorAll('[data-frame-selection]').length === 1)
    const ring = await page.$eval('[data-frame-selection]', (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top }
    })
    const surface = await frameRect(name)
    expect(Math.abs(ring.left - surface.left)).toBeLessThan(3)
    expect(Math.abs(ring.top - surface.top)).toBeLessThan(3)
  }

  /* with ZOOM_SHOTS_DIR set, each level's picture is kept as evidence */
  async function shot(level: string) {
    const dir = process.env.ZOOM_SHOTS_DIR
    if (dir) await page.screenshot({ path: `${dir}/zoom-${level}.png` })
  }

  const FIELD = 'input[aria-label="Zoom level"]'

  /* the menu opens on pointer-down; a press that lands while the last menu is still closing is dropped, so
     press again until the field is there */
  async function openZoomMenu() {
    for (let attempt = 0; attempt < 4; attempt++) {
      await page.click('button[aria-label="Zoom level"]')
      try {
        return (await page.waitForSelector(FIELD, { timeout: 2_500 }))!
      } catch {
        /* closed again or never opened: press once more */
      }
    }
    return (await page.waitForSelector(FIELD))!
  }

  async function zoomByMenu(percent: string) {
    const input = await openZoomMenu()
    await input.focus()
    await page.keyboard.type(percent)
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      (p) => document.querySelector('[aria-label="Zoom level"] span')?.textContent === p,
      {},
      `${percent}%`,
    )
    /* applying a level closes the menu: wait for that before the next one opens */
    await page.waitForSelector(FIELD, { hidden: true })
    await new Promise((r) => setTimeout(r, 200))
  }

  it('keeps the selected frame centre where it was when zooming by the menu to 400% and 1600%', async () => {
    /* start from 100% with nothing selected, and check Far is on the stage there */
    await zoomByMenu('100')
    expect(await zoomLabel()).toBe('100%')
    await selectFrame('Far')
    const before = await frameRect('Far')
    const open = await stageRect()
    expect((before.left + before.right) / 2).toBeGreaterThan(open.left)
    expect((before.left + before.right) / 2).toBeLessThan(open.right)
    expect((before.top + before.bottom) / 2).toBeGreaterThan(open.top)
    expect((before.top + before.bottom) / 2).toBeLessThan(open.bottom)
    await shot('100')
    const centre = { x: (before.left + before.right) / 2, y: (before.top + before.bottom) / 2 }
    for (const level of ['400', '1600']) {
      await zoomByMenu(level)
      expect(await zoomLabel()).toBe(`${level}%`)
      await shot(level)
      const stage = await stageRect()
      const now = await frameRect('Far')
      const cx = (now.left + now.right) / 2
      const cy = (now.top + now.bottom) / 2
      expect(cx).toBeGreaterThan(stage.left)
      expect(cx).toBeLessThan(stage.right)
      expect(cy).toBeGreaterThan(stage.top)
      expect(cy).toBeLessThan(stage.bottom)
      expect(Math.abs(cx - centre.x)).toBeLessThan(2)
      expect(Math.abs(cy - centre.y)).toBeLessThan(2)
    }
  }, 30_000)

  it('keeps the canvas point under the pointer on ⌃-wheel', async () => {
    const stage = await stageRect()
    const at = { x: stage.left + 300, y: stage.top + 250 }
    /* the canvas point under `at`, read off the Near frame (world 0,0 at its corner) */
    const world = () =>
      page.evaluate((pt) => {
        const r = document.querySelector('[data-frame-surface]')!.getBoundingClientRect()
        const zoom = r.width / 300
        return { x: (pt.x - r.left) / zoom, y: (pt.y - r.top) / zoom, zoom }
      }, at)
    const before = await world()
    await page.mouse.move(at.x, at.y)
    await page.keyboard.down('Control')
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel({ deltaY: -120 })
      await new Promise((r) => setTimeout(r, 60))
    }
    await page.keyboard.up('Control')
    await new Promise((r) => setTimeout(r, 200))
    const after = await world()
    expect(after.zoom).toBeGreaterThan(before.zoom * 1.5)
    expect(Math.abs(after.x - before.x)).toBeLessThan(1)
    expect(Math.abs(after.y - before.y)).toBeLessThan(1)
  }, 30_000)
})
