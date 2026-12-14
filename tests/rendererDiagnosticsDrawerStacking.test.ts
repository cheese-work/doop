import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

/* The Diagnostics drawer opens from the Connect dialog; on a phone the two
   overlap, and the drawer has to be the one on top. */
describe.skipIf(!findBrowserPath())('renderer diagnostics drawer over the connect dialog', () => {
  const pages = pagePerTest()
  let page: Page
  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
  })

  async function topmostInOverlap() {
    return page.evaluate(() => {
      const rect = (sel: string) => document.querySelector(sel)!.getBoundingClientRect()
      const drawer = rect('[data-testid="renderer-diagnostics-drawer"]')
      const dialog = rect('[data-testid="external-renderer-connect-btn"]')
      /* a point inside the drawer and level with the dialog's buttons */
      const x = Math.max(drawer.left, dialog.left) + 4
      const y = dialog.top + dialog.height / 2
      return !!document.elementFromPoint(x, y)?.closest('[data-testid="renderer-diagnostics-drawer"]')
    })
  }

  for (const [name, width, height] of [
    ['phone', 390, 844],
    ['desktop', 1440, 900],
  ] as const) {
    it(`puts the drawer on top at ${name} size`, async () => {
      await page.setViewport({ width, height })
      await openCanvasPage(page, [canvasFrame({ id: 'f', name: 'F', x: 0, y: 0, width: 300, height: 400 })])
      await page.click(width < 600 ? '[aria-label="Canvas actions"]' : '[data-testid="external-renderer-trigger"]')
      if (width < 600) await page.click('[data-testid="mobile-external-renderer-trigger"]')
      await page.click('[data-testid="renderer-diagnostics-open-btn"]')
      await page.waitForSelector('[data-testid="renderer-diagnostics-drawer"]')
      await new Promise((r) => setTimeout(r, 400))
      expect(await topmostInOverlap()).toBe(true)
    })
  }
})
