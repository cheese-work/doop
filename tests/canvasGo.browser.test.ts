import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('canvas Go from the title pill', () => {
  const pages = pagePerTest()

  const shortName = 'Shop app'
  const longName = 'Shop app · Design system and international checkout'
  it.each([
    { width: 901, name: shortName },
    { width: 1024, name: shortName },
    { width: 1440, name: shortName },
    { width: 1920, name: shortName },
    { width: 901, name: longName },
    { width: 1024, name: longName },
    { width: 1440, name: longName },
  ])('exposes every Go result at $width px on $name', async ({ width, name }) => {
    const page = await pages.open()
    await page.setViewport({ width, height: 900 })
    await openCanvasPage(
      page,
      [
        canvasFrame({ id: 'payment', name: 'Payment', x: 0, y: 0, width: 220, height: 320 }),
        canvasFrame({ id: 'failed', name: 'Payment failed', x: 260, y: 0, width: 220, height: 320 }),
        canvasFrame({ id: 'later', name: 'Pay later', x: 520, y: 0, width: 220, height: 320 }),
      ],
      '',
      { name },
    )
    const panelTop = () => page.$eval('[data-slot="pages-panel"]', (panel) => panel.getBoundingClientRect().top)
    const before = await panelTop()
    await page.locator('button[aria-label="Find screen"]').click()
    await page.locator('input[aria-label="Find a screen or page"]').fill('pay')
    const search = '[role="search"]:has(input[aria-label="Find a screen or page"])'
    await page.waitForSelector(search)
    expect(await panelTop()).toBe(before)
    await page.waitForFunction(
      () => document.querySelector('[role="search"] [role="status"]')?.textContent === '3 found',
    )
    if (name === shortName) {
      const { scrollWidth, clientWidth } = await page.$eval(
        '[data-slot="top-bar"] input[value="Shop app"]',
        (title) => ({ scrollWidth: title.scrollWidth, clientWidth: title.clientWidth }),
      )
      expect(scrollWidth, 'full canvas name').toBeLessThanOrEqual(clientWidth)
    }
    if (width >= 1440) {
      expect(
        await page.$eval(search, (bar) => {
          const title = document.querySelector('button[aria-label="Main menu"]')?.closest('[data-slot="bar-pill"]')
          return (
            title?.contains(bar) &&
            title.getBoundingClientRect().top <= bar.getBoundingClientRect().top &&
            title.getBoundingClientRect().bottom >= bar.getBoundingClientRect().bottom
          )
        }),
      ).toBe(true)
    }
    for (const [label, id] of [
      ['Payment', 'payment'],
      ['Payment failed', 'failed'],
      ['Pay later', 'later'],
    ]) {
      const tab = `[role="search"] button[aria-label="${label}"]`
      await page.waitForSelector(tab)
      const visible = await page.$eval(tab, (button) => {
        const { left, right, top, bottom } = button.getBoundingClientRect()
        return [left + 2, right - 2].every((x) => button.contains(document.elementFromPoint(x, (top + bottom) / 2)))
      })
      expect(visible, `${label} at ${width}px`).toBe(true)
      await page.locator(tab).click()
      expect(await page.evaluate(() => window.canvasPageHarness.selectedFrameId())).toBe(id)
      expect(await page.$eval('[role="search"] button[aria-label="Back"]', (back) => back.textContent)).toBe('Back')
      expect(await page.$('[role="search"] input')).toBeNull()
      await page.waitForSelector(`[role="search"] button[title="Find screen"][aria-label="${label} · Find screen"]`)
    }
  })

  it.each([1440, 390])(
    'finds a screen or page and restores the exact view at %i px',
    async (width) => {
      const page = await pages.open()
      await page.setViewport({ width, height: width === 390 ? 844 : 900 })
      await openCanvasPage(
        page,
        [
          {
            ...canvasFrame({ id: 'cart', name: 'Cart', x: 0, y: 0, width: 220, height: 320 }),
            html: '<p>Findable copy</p>',
          },
          canvasFrame({ id: 'pay-later', name: 'Pay later', x: 260, y: 0, width: 220, height: 320 }),
          {
            ...canvasFrame({ id: 'pay', name: 'Payment', x: 600, y: 150, width: 220, height: 320 }),
            pageId: 'billing',
          },
        ],
        '',
        {
          name: 'Shop app',
          pages: [
            { id: 'shop', name: 'Shop' },
            { id: 'billing', name: 'Billing' },
          ],
        },
      )
      const original = { x: 101.375, y: 173.625, zoom: 0.4875 }
      const openGo = page.locator('button[aria-label="Find screen"]').setTimeout(3000)
      const back = page.locator('[role="search"] button[aria-label="Back"]')
      await page.evaluate(({ x, y, zoom }) => window.canvasPageHarness.setViewport(x, y, zoom), original)
      await openGo.click()
      const query = page.locator('input[aria-label="Find a screen or page"]')
      await query.fill('pay')
      await page.waitForSelector('[role="search"] button[aria-label="Payment"]')
      expect(
        await page.$$eval('[role="search"] [aria-pressed]', (buttons) => buttons.map((button) => button.textContent)),
      ).toEqual(['Pay later', 'Payment'])
      await page.waitForSelector('[data-frame-key="cart"][data-find-dimmed]')
      const outline = await page.$eval('[data-frame-key="pay-later"]', (frame) => {
        const style = getComputedStyle(frame)
        return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) }
      })
      expect(outline.style).toBe('solid')
      expect(outline.width).toBeGreaterThan(0)
      if (width === 390) {
        const fits = await page.$eval('[role="search"]', (bar) => {
          const panels = document.querySelector('[aria-label="Canvas panels"]')?.getBoundingClientRect()
          const { left, right, top } = bar.getBoundingClientRect()
          return !!panels && top >= panels.bottom + 2 && left >= 8 && right <= innerWidth - 8
        })
        expect(fits).toBe(true)
      }
      await page.locator('[role="search"] button[aria-label="Payment"]').click()
      await page.waitForSelector('[data-frame-key="pay"]')
      await page.waitForFunction(() => window.canvasPageHarness.viewport().x !== 0)
      await page.locator('[role="search"] button[title="Find screen"]').click()
      await query.fill('billing')
      await page.locator('[role="search"] button[aria-label="Billing · Page"]').click()
      expect(await page.$('[role="dialog"][aria-modal="true"]')).toBeNull()
      await back.click()
      await page.waitForSelector('[data-frame-key="cart"]')
      await page.waitForFunction(
        ({ x, y, zoom }) => {
          const view = window.canvasPageHarness.viewport()
          return view.x === x && view.y === y && view.zoom === zoom
        },
        {},
        original,
      )
      expect(await page.$('[data-find-dimmed]')).toBeNull()

      await openGo.click()
      await page.mouse.move(width / 2, 660)
      await page.mouse.wheel({ deltaY: 45 })
      await page.waitForFunction((y) => window.canvasPageHarness.viewport().y !== y, {}, original.y)
      await page.keyboard.down('Control')
      await page.mouse.wheel({ deltaY: -80 })
      await page.keyboard.up('Control')
      await page.waitForFunction((zoom) => window.canvasPageHarness.viewport().zoom !== zoom, {}, original.zoom)
      await back.click()
      expect(await page.evaluate(() => window.canvasPageHarness.viewport())).toEqual(original)

      await openGo.click()
      await query.fill('billing')
      await page.locator('[role="search"] button[aria-label="Billing · Page"]').click()
      await page.waitForSelector('[data-frame-key="pay"]')
      await page.locator('[role="search"] button[title="Find screen"]').click()
      await query.fill('no such result')
      await page.waitForFunction(() => document.querySelector('[role="search"] [role="status"]')?.textContent)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-frame-key="cart"]')

      await page.keyboard.down('Meta')
      await page.keyboard.press('f')
      await page.keyboard.up('Meta')
      await page.locator('input[aria-label="Find"]').fill('findable')
      await page.waitForSelector('[role="search"] mark')
    },
    30_000,
  )
})
