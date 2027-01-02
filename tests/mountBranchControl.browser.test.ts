import { describe, expect, it } from 'vitest'
import { mountMarkerHtml } from '../shared/mountApps'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('mounted branch navigation', () => {
  const pages = pagePerTest()

  it.each([1440, 390])('keeps branch navigation inside Pages at %d px', async (width) => {
    const page = await pages.open()
    await page.setViewport({ width, height: 844 })
    const frame = {
      ...canvasFrame({ id: 'home', name: 'Home', x: 0, y: 0, width: 390, height: 844 }),
      html: mountMarkerHtml('/api/mounts/apps/sa004/main/?screen=Home'),
    }
    let pageWrites = 0
    let screenWrites = 0
    page.on('request', (request) => {
      if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/canvases/c/pages') {
        pageWrites++
        const { pages } = JSON.parse(request.postData()!)
        void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(pages) })
      }
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/canvases/c/frames') screenWrites++
    })
    await prepareCanvasPage(page, {
      '/api/mounts/apps/index.json': [
        { app: 'sa004', branch: 'main', screens: ['Home'] },
        { app: 'sa004', branch: 'release/1.2.1', screens: ['Home'] },
      ],
    })
    const unopened = {
      ...canvasFrame({ id: 'release-home', name: 'Home', x: 30, y: 20, width: 390, height: 844 }),
      pageId: 'release',
      html: '',
      mountSource: { app: 'sa004', branch: 'release/1.2.1' },
    }
    await showCanvasPage(page, [frame, unopened], '', {
      pages: [
        { id: 'main', name: 'SA004 / main' },
        { id: 'release', name: 'Existing release' },
      ],
    })
    const controls = '[data-mount-branch-pill], [data-testid^="mount-branch-"], [data-branch-navigation]'
    const assertScoped = async () => {
      const offenders = await page.$$eval(controls, (elements) =>
        elements.filter((element) => !element.closest('[data-slot="pages-panel"]')).map((element) => element.outerHTML),
      )
      expect(offenders).toEqual([])
    }
    await assertScoped()
    await page.evaluate(() => window.canvasPageHarness.connect())
    if (width === 390) {
      await page.keyboard.press('Escape')
      await page.locator('::-p-aria(Canvas actions)').click()
      await page.locator('::-p-aria(Layers)').click()
      await page.waitForSelector('[data-slot="sheet-overlay"]', { hidden: true })
    }
    await page.locator('[data-slot="pages-panel"] button[aria-label="Add page"]').click()
    await assertScoped()
    await page.locator('::-p-aria(Branch page)').click()
    await page.locator('::-p-aria(release/1.2.1)').click()
    await page.locator('::-p-aria(Open branch page)').click()
    await page.waitForSelector('[data-page-id="release"] [aria-current="page"]')
    expect(pageWrites).toBe(0)
    expect(screenWrites).toBe(0)
    await page.locator('[data-slot="pages-panel"] button[aria-label="Add page"]').click()
    await page.locator('::-p-aria(Custom flow)').click()
    await page.type('input[aria-label="Page name"]', 'Connection review')
    await page.locator('::-p-aria(release/1.2.1)').click()
    await page.locator('::-p-aria(Create flow)').click()
    await page.waitForFunction(() =>
      document
        .querySelector('[data-page-id]:last-child [aria-current="page"]')
        ?.textContent?.includes('Connection review'),
    )
    expect(await page.$eval('[data-page-id]:last-child', (row) => row.textContent)).toContain('SA004 / release/1.2.1')
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('home'))).toContain('/sa004/main/')
    await assertScoped()
  })
})
