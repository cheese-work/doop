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
    await page.click('[data-frame-title]')
    await page.waitForFunction(() => document.querySelectorAll('[aria-label^="Resize"]').length >= 2)
  })

  /* the frames render in canvas order: Near, then Far */
  const FRAMES = ['Near', 'Far']
  const frameRect = (name: string) =>
    page.evaluate((i) => {
      const r = document.querySelectorAll('[data-frame-surface]')[i]!.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    }, FRAMES.indexOf(name))
  const stageRect = () =>
    page.$eval('.stage', (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    })
  const zoomLabel = () => page.$eval('[aria-label="Zoom level"] span', (el) => el.textContent)

  async function selectFrame(name: string) {
    await page.evaluate(
      (i) => (document.querySelectorAll('[data-frame-title]')[i] as HTMLElement).click(),
      FRAMES.indexOf(name),
    )
    await new Promise((r) => setTimeout(r, 200))
  }

  async function zoomByMenu(percent: string) {
    await page.click('button[aria-label="Zoom level"]')
    const input = await page.waitForSelector('input[aria-label="Zoom level"]')
    await input!.focus()
    await page.keyboard.type(percent)
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      (p) => document.querySelector('[aria-label="Zoom level"] span')?.textContent === p,
      {},
      `${percent}%`,
    )
    await new Promise((r) => setTimeout(r, 200))
  }

  it('keeps the selected frame centre where it was when zooming by the menu to 400% and 1600%', async () => {
    await selectFrame('Far')
    const before = await frameRect('Far')
    const centre = { x: (before.left + before.right) / 2, y: (before.top + before.bottom) / 2 }
    for (const level of ['400', '1600']) {
      await zoomByMenu(level)
      expect(await zoomLabel()).toBe(`${level}%`)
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
  })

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
  })
})
