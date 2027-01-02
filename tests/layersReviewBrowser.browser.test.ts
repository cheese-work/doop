import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

/* What a reviewer opening one frame from a link met in the Layers panel and the bar: the search under everything, a
   long frame name cut short, a setup notice above the tree, and a renderer button taking room beside a screen that
   already renders. */
describe.skipIf(!findBrowserPath())('the Layers panel and the bar while reviewing a frame', () => {
  const pages = pagePerTest()
  let page: Page
  const LONG = 'demo-sandbox / design-onboarding / Onboarding welcome, after the review rounds'
  const PAGES = { pages: [{ id: 'first', name: 'Main' }] }
  const plain = (id: string, name: string, x = 0) => canvasFrame({ id, name, x, y: 0, width: 360, height: 780 })
  const mount = (id: string, x = 0) => ({
    ...plain(id, id, x),
    html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${fixtureUrl('neutralMountPage.html')}"></head><body></body></html>`,
  })
  const visible = (selector: string) =>
    page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return false
      const box = el.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    }, selector)

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1440, height: 900 })
    /* a desk with a mouse: headless Chromium reports no hover, which hides every hover-only control */
    const cdp = await page.createCDPSession()
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'hover', value: 'hover' },
        { name: 'pointer', value: 'fine' },
      ],
    })
    await prepareCanvasPage(page)
  })

  it('puts the search at the top of the tree', async () => {
    await showCanvasPage(page, [plain('a', 'Alpha'), plain('b', 'Beta', 420)], '', PAGES)
    await page.waitForSelector('[role="tree"] [role="treeitem"]')
    const tops = await page.evaluate(() => ({
      search: document.querySelector('[data-slot="panel-search"]')!.getBoundingClientRect().top,
      heading: document.querySelector('[data-slot="frame-section-heading"]')!.getBoundingClientRect().top,
      firstRow: document.querySelector('[role="tree"] [role="treeitem"]')!.getBoundingClientRect().top,
    }))
    expect(tops.search).toBeGreaterThan(tops.heading)
    expect(tops.search).toBeLessThan(tops.firstRow)
  })

  it('shows a cut-short frame name in full on hover and on the focused row, and leaves a short one alone', async () => {
    await showCanvasPage(page, [plain('long', LONG), plain('short', 'Home', 420)], '', PAGES)
    const longRow = '[data-row-key="long"]'
    await page.waitForSelector(longRow)
    expect(await visible(`${longRow} [data-row-fullname]`)).toBe(false)

    await page.hover(longRow)
    await page.waitForFunction(
      (s) => {
        const el = document.querySelector(s) as HTMLElement | null
        return !!el && el.getBoundingClientRect().height > 0
      },
      {},
      `${longRow} [data-row-fullname]`,
    )
    expect(await page.$eval(`${longRow} [data-row-fullname]`, (el) => (el as HTMLElement).innerText)).toBe(LONG)

    await page.hover('[data-row-key="short"]')
    expect(await visible('[data-row-key="short"] [data-row-fullname]')).toBe(false)

    /* the keyboard: the tree has focus and the long row is the current one */
    await page.mouse.move(900, 600)
    await page.click(longRow)
    await page.mouse.move(900, 600)
    await page.focus('[role="tree"]')
    /* the tree lists front first, so the short frame is above: up to it and back down */
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowDown')
    await page.waitForFunction(
      (s) => (document.querySelector(s)?.getBoundingClientRect().height ?? 0) > 0,
      {},
      `${longRow} [data-row-fullname]`,
    )
  }, 20_000)

  it('puts no ledger notice above the tree on a canvas with no ledger page', async () => {
    await showCanvasPage(page, [plain('a', 'Alpha')], '', PAGES)
    await page.waitForSelector('[data-row-key="a"]')
    expect(await page.$eval('[data-slot="pages-panel"]', (el) => (el as HTMLElement).innerText)).not.toContain('ledger')
  })

  it('keeps the tree the same height when a row is picked, so nothing appears under the pointer', async () => {
    await showCanvasPage(page, [plain('a', 'Alpha'), plain('b', 'Beta', 420)], '', PAGES)
    await page.evaluate(() =>
      (window as unknown as { canvasPageHarness: { connect: () => void } }).canvasPageHarness.connect(),
    )
    const archive = 'button[aria-label="Archive selected"]'
    await page.waitForSelector(`${archive}:disabled`)
    await new Promise((r) => setTimeout(r, 300))
    const height = () => page.$eval('[role="tree"]', (el) => el.getBoundingClientRect().height)
    const before = await height()
    await page.click('[data-row-key="a"]')
    await page.waitForSelector(`${archive}:not(:disabled)`)
    await new Promise((r) => setTimeout(r, 300))
    expect(await height()).toBe(before)
  })

  it('leaves the tree where it is when a row is picked, so a double-click renames the row it started on', async () => {
    await showCanvasPage(page, [plain('a', 'Alpha'), plain('b', 'Beta', 420)], '', PAGES)
    const row = '[data-row-key="a"]'
    await page.waitForSelector(row)
    const top = () => page.$eval(row, (el) => el.getBoundingClientRect().top)
    const before = await top()
    await page.click(row)
    await new Promise((r) => setTimeout(r, 300))
    expect(await top()).toBe(before)
  })

  it('keeps the tree still on a canvas with several pages, where a pick can be moved to another page', async () => {
    const twoPages = {
      pages: [
        { id: 'first', name: 'Main' },
        { id: 'second', name: 'Other' },
      ],
    }
    await showCanvasPage(page, [plain('a', 'Alpha'), plain('b', 'Beta', 420)], '', twoPages)
    await page.evaluate(() =>
      (window as unknown as { canvasPageHarness: { connect: () => void } }).canvasPageHarness.connect(),
    )
    const row = '[data-row-key="a"]'
    await page.waitForSelector(row)
    const top = () => page.$eval(row, (el) => el.getBoundingClientRect().top)
    const before = await top()
    await page.click(`${row} > span:nth-of-type(3)`, { count: 2 })
    await page.waitForSelector('input[aria-label="Item name"]')
    expect(await top()).toBe(before)
    await page.keyboard.press('Escape')
    /* the pick can still go to another page */
    await page.waitForSelector('[aria-label="Move selection to page"]:not([disabled])')
  })

  it('moves External Renderer off the bar beside a mounted screen, into the frame’s render source', async () => {
    await showCanvasPage(page, [mount('home')], '?frame=home', PAGES)
    await page.waitForSelector('[data-testid="mount-preset-trigger"]')
    expect(await page.$('[data-testid="external-renderer-trigger"]')).toBeNull()

    await page.waitForSelector('[data-testid="render-source-external"]')
    const row = await page.$eval('[data-render-source]', (el) => (el as HTMLElement).innerText)
    expect(row).toContain('Built-in')
    await page.click('[data-testid="render-source-external"]')
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[role="dialog"]')].some((d) => /external renderer/i.test(d.textContent ?? '')),
    )
  })

  it('keeps External Renderer on the bar on a page with no mounted screen', async () => {
    await showCanvasPage(page, [plain('a', 'Alpha')], '', PAGES)
    await page.waitForSelector('[data-testid="external-renderer-trigger"]')
  })
})
