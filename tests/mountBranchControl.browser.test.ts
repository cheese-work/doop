import { describe, expect, it } from 'vitest'
import { mountMarkerHtml } from '../shared/mountApps'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('mounted branch navigation', () => {
  const pages = pagePerTest()

  it('keeps the branch choices open while a pointer drag pans the canvas, without switching', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 900 })
    const url = '/api/mounts/apps/shop/main/?screen=Home'
    const frame = {
      ...canvasFrame({ id: 'home', name: 'Home', x: 0, y: 0, width: 390, height: 844 }),
      html: mountMarkerHtml(url),
    }
    await openCanvasPage(
      page,
      [frame],
      '',
      {},
      {
        '/api/mounts/apps/index.json': [
          { app: 'shop', branch: 'main', screens: ['Home'], meta: { sha: 'a'.repeat(40) } },
          { app: 'shop', branch: 'design', screens: ['Home'], meta: { sha: 'b'.repeat(40) } },
          { app: 'shop', branch: 'release', screens: ['Home'] },
          { app: 'shop', branch: 'alerts', screens: ['Home'] },
        ],
      },
    )
    const trigger = '[data-testid="mount-branch-trigger"]'
    const design = '[data-testid="mount-branch-option-design"]'
    const strip = '[data-testid="mount-branch-choices"]'
    await page.click(trigger)
    await page.waitForSelector(design, { visible: true })
    const wide = await page.$eval(strip, (el) => {
      const bar = el.closest('[data-slot="top-bar"]')!
      const pill = el.closest('[data-mount-branch-pill]')!
      const neighbors = bar.querySelector('[data-slot="bar-pill"]')!
      const selected = getComputedStyle(el.querySelector('[aria-current="true"]')!)
      return {
        clipped: el.scrollWidth > el.clientWidth,
        height: pill.getBoundingClientRect().height,
        neighborHeight: neighbors.getBoundingClientRect().height,
        radius: getComputedStyle(pill).borderRadius,
        neighborRadius: getComputedStyle(neighbors).borderRadius,
        selectedBackground: selected.backgroundColor,
        selectedText: selected.color,
      }
    })
    expect(wide.clipped).toBe(false)
    expect(wide.height).toBe(wide.neighborHeight)
    expect(wide.radius).toBe(wide.neighborRadius)
    expect(wide.selectedBackground).toBe('rgb(17, 17, 17)')
    expect(wide.selectedText).toBe('rgb(255, 255, 255)')

    const start = await page.evaluate(() => window.canvasPageHarness.viewport())
    await page.mouse.move(800, 475)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(943, 550, { steps: 8 })
    await page.mouse.up({ button: 'middle' })

    const end = await page.evaluate(() => window.canvasPageHarness.viewport())
    expect(end.x - start.x).toBeCloseTo(143)
    expect(end.y - start.y).toBeCloseTo(75)
    expect(await page.$(design)).not.toBeNull()
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('home'))).toContain(url)

    await page.keyboard.press('Escape')
    expect(await page.$(design)).toBeNull()
    expect(await page.$eval(trigger, (el) => el.getAttribute('aria-expanded'))).toBe('false')

    await page.setViewport({ width: 390, height: 844 })
    // The open desktop Activity panel becomes a modal sheet on mobile.
    await page.waitForSelector('[data-slot="sheet-content"][data-state="open"]', { visible: true })
    await page.keyboard.press('Escape')
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-slot="sheet-content"], [data-slot="sheet-overlay"]') &&
        getComputedStyle(document.body).pointerEvents !== 'none',
    )
    await page.locator(trigger).click()
    await page.waitForSelector(`${strip}[data-more-end]:not([data-more-start])`)
    const next = '[data-testid="mount-branch-scroll-next"]'
    const previous = '[data-testid="mount-branch-scroll-previous"]'
    expect(await page.$(next)).not.toBeNull()
    await page.waitForSelector(next, { visible: true })
    await page.click(next)
    await page.waitForFunction((selector) => document.querySelector(selector)!.scrollLeft > 0, {}, strip)
    const bounds = await page.$eval(strip, (el) => {
      const bar = el.closest('[data-slot="top-bar"]')!
      const right = bar.lastElementChild!.getBoundingClientRect()
      el.scrollLeft = el.scrollWidth
      return { width: el.clientWidth, scroll: el.scrollLeft, rightGap: right.left - el.getBoundingClientRect().right }
    })
    expect(bounds.width).toBeGreaterThan(0)
    expect(bounds.scroll).toBeGreaterThan(0)
    expect(bounds.rightGap).toBeGreaterThanOrEqual(0)
    await page.waitForSelector(`${strip}[data-more-start]:not([data-more-end])`)
    await page.waitForSelector(previous, { visible: true })
    await page.waitForSelector(next, { hidden: true })
  })

  it.each([1440, 390])('keeps the full branch beside Undo with no new screens at %d px', async (width) => {
    const page = await pages.open()
    await page.setViewport({ width, height: 844 })
    const source = '/api/mounts/apps/shop/main/?screen=Home'
    const target = '/api/mounts/apps/shop/design/?screen=Home'
    const frame = {
      ...canvasFrame({ id: 'home', name: 'Home', x: 0, y: 0, width: 390, height: 844 }),
      html: mountMarkerHtml(source),
    }
    await openCanvasPage(
      page,
      [frame],
      '',
      {},
      {
        '/api/mounts/apps/index.json': [
          { app: 'shop', branch: 'main', screens: ['Home'] },
          { app: 'shop', branch: 'design', screens: ['Home'] },
        ],
        '/api/frames/home': { ...frame, html: mountMarkerHtml(target), updatedAt: 1 },
      },
    )
    const trigger = '[data-testid="mount-branch-trigger"]'
    await page.keyboard.press('Escape')
    await page.locator(trigger).click()
    await page.locator('[data-testid="mount-branch-option-design"]').click()
    await page.waitForSelector('[data-testid="mount-branch-result"]', { visible: true })
    expect(await page.$('[data-testid="mount-branch-add"]')).toBeNull()
    const label = await page.$eval(`${trigger} > span`, (el) => ({
      text: el.textContent,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }))
    expect(label.text).toBe('shop / design')
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
  })
})
