import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { openCanvasPage } from './canvasPageFixture'
import { journeyFrames } from './mountOverview'

/* RC-449: with several frames selected, each drew its own mount toolbar, size badge, grips and rotate zones */
describe.skipIf(!findBrowserPath())('RC-449 selection chrome', () => {
  const pages = pagePerTest()

  it('shows the toolbar, badge and grips for one selected frame, and only outlines for several', async () => {
    const page = await pages.open()
    page.setDefaultTimeout(20_000)
    await page.setViewport({ width: 1440, height: 900 })
    const url = fixtureUrl('neutralMountPage.html')
    await openCanvasPage(
      page,
      journeyFrames(2, (screen) => `${url}?screen=${screen}`).map((frame, i) => ({ ...frame, x: i * 600, y: 0 })),
    )
    await page.evaluate(() => window.canvasPageHarness.setViewport(300, 100, 0.4))
    const chrome = () =>
      page.evaluate(() => {
        const count = (selector: string) => document.querySelectorAll(selector).length
        return {
          outlines: count('[data-frame-selection]'),
          toolbars: count('[data-testid="mount-control-bar"]'),
          badges: count('[data-frame-size]'),
          grips: count('[data-frame-resize-handle]'),
          rotateZones: count('[data-frame-rotate-handle]'),
        }
      })
    const one = { outlines: 1, toolbars: 1, badges: 1, grips: 8, rotateZones: 4 }
    const titles = await page.$$('[data-frame-title]')

    await titles[0]!.click()
    await expect.poll(chrome).toEqual(one)
    await page.screenshot({ path: '/tmp/doop-selection-one.png' })

    await page.keyboard.down('Shift')
    await titles[1]!.click()
    await page.keyboard.up('Shift')
    await expect.poll(async () => (await chrome()).outlines).toBe(2)
    await page.screenshot({ path: '/tmp/doop-selection-two.png' })
    await expect.poll(chrome).toEqual({ outlines: 2, toolbars: 0, badges: 0, grips: 0, rotateZones: 0 })
  }, 60_000)
})
