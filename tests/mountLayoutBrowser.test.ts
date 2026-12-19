import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

/* Two things a reviewer of mounted screens met on the canvas page: widening a phone frame to a tablet laid it over
   its neighbour, and on a portrait screen the Inspector had no way in. */
describe.skipIf(!findBrowserPath())('mounted frames on the canvas page', () => {
  const pages = pagePerTest()
  let page: Page
  const mount = (id: string, x: number) => ({
    ...canvasFrame({ id, name: id, x, y: 0, width: 360, height: 780 }),
    html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${fixtureUrl('neutralMountPage.html')}"></head><body></body></html>`,
  })
  const frames = [
    mount('home', 0),
    mount('private', 420),
    canvasFrame({ id: 'before', name: 'before', x: 840, y: 0, width: 360, height: 780 }),
    canvasFrame({ id: 'far', name: 'far', x: 4000, y: 0, width: 360, height: 780 }),
    canvasFrame({ id: 'below', name: 'below', x: 420, y: 1200, width: 360, height: 780 }),
  ]
  const xs = () =>
    page.evaluate(() => Object.fromEntries(window.canvasPageHarness.frames().map((f) => [f.id, [f.x, f.width]])))

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await prepareCanvasPage(page)
  })

  it('a phone frame turned tablet pushes its row apart, sliding, as one undo step', async () => {
    await page.setViewport({ width: 1600, height: 1000 })
    await showCanvasPage(page, frames, '?frame=home')
    await page.waitForSelector('[data-testid="mount-preset-trigger"]')
    await page.click('[data-testid="mount-preset-trigger"]')
    await page.click('[data-testid="mount-preset-960"]')

    /* mid-slide the neighbour is on its way, not already there */
    await new Promise((r) => setTimeout(r, 60))
    const mid = (await xs()).private![0]!
    expect(mid).toBeGreaterThan(420)
    expect(mid).not.toBe(1020)

    await page.waitForFunction(() => window.canvasPageHarness.frames().find((f) => f.id === 'before')?.x === 1440)
    const after = await xs()
    expect(after).toMatchObject({
      home: [0, 960],
      private: [1020, 360],
      before: [1440, 360],
      /* off the row, and far enough away, nothing else moves */
      far: [4000, 360],
      below: [420, 360],
    })

    /* one undo puts the width and both neighbours back */
    await page.keyboard.down('Control')
    await page.keyboard.press('KeyZ')
    await page.keyboard.up('Control')
    await page.waitForFunction(() => window.canvasPageHarness.frames().find((f) => f.id === 'home')?.width === 360)
    expect(await xs()).toMatchObject({ home: [0, 360], private: [420, 360], before: [840, 360] })
  })

  it('on a portrait screen the Inspector has its own button, opens only from it, and closing keeps the pick', async () => {
    await page.setViewport({ width: 820, height: 1180 })
    await showCanvasPage(page, [canvasFrame({ id: 'plain', name: 'Plain', x: 0, y: 0, width: 360, height: 780 })])
    /* one canvas control (RC-62): page settings before a pick, the frame's Design / Code after */
    const button = '[data-testid="canvas-inspector-toggle"]'
    await page.waitForSelector(button)
    const before = await page.$eval(button, (el) => el.getAttribute('aria-label'))

    /* a tap on the frame's name picks it; it does not throw a sheet over the canvas */
    await page.click('[data-frame-title]')
    await page.waitForFunction(() => window.canvasPageHarness.selectedFrameId() === 'plain')
    await page.waitForFunction(
      (b, label) => document.querySelector(b)?.getAttribute('aria-label') !== label,
      {},
      button,
      before,
    )
    await new Promise((r) => setTimeout(r, 300))
    expect(await page.$('[role="dialog"]')).toBeNull()
    expect(await page.$eval(button, (el) => el.getAttribute('aria-pressed'))).toBe('false')

    await page.click(button)
    await page.waitForSelector('[role="dialog"]')
    expect(await page.$eval(button, (el) => el.getAttribute('aria-pressed'))).toBe('true')
    const sheet = await page.$eval('[role="dialog"]', (el) => ({
      text: (el as HTMLElement).innerText,
      panel: el.querySelector('[data-slot="panel"]')?.getBoundingClientRect().width ?? 0,
    }))
    expect(sheet.text).toContain('Export')
    /* the panel fills the sheet, not a 244px desktop column */
    expect(sheet.panel).toBeGreaterThan(700)

    /* the sheet slides up as it opens: a click measured mid-slide lands beside its Close */
    await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.getAnimations().length === 0)
    await page.click('[role="dialog"] [aria-label="Close"]')
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'))
    expect(await page.evaluate(() => window.canvasPageHarness.selectedFrameId())).toBe('plain')
    expect(await page.$eval(button, (el) => el.getAttribute('aria-pressed'))).toBe('false')

    /* a second tap on the picked frame's name still leaves the canvas uncovered */
    await page.click('[data-frame-title]')
    await new Promise((r) => setTimeout(r, 300))
    expect(await page.$('[role="dialog"]')).toBeNull()
    /* two loads, two settle waits and a sheet's open and close: past vitest's 5 s once the suite loads the host (RC-90) */
  }, 20_000)
})
