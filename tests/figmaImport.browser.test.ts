import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('Figma toolbar', { timeout: 30_000 }, () => {
  const pages = pagePerTest()

  for (const width of [1440, 390]) {
    it(`selects Figma frames in the canvas navigation at ${width}px`, async () => {
      const page = await pages.open()
      await page.setViewport({ width, height: 820 })
      await page.evaluateOnNewDocument(() => localStorage.setItem('doop:onboarding', '{"dismissed":true}'))
      const bodies: Record<string, unknown>[] = []
      page.on('request', (request) => {
        if (new URL(request.url()).pathname !== '/api/canvases/c/figma') return
        bodies.push(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>)
        const result =
          bodies.length === 1
            ? { frames: [{ id: '1:2', name: 'Example screen' }] }
            : { imported: [{ id: 'example', name: 'Example screen' }], skipped: 0 }
        void request.respond({ contentType: 'application/json', body: JSON.stringify(result) })
      })
      await prepareCanvasPage(page)
      await showCanvasPage(page, [
        {
          ...canvasFrame({ id: 'fixture', name: 'Fixture', x: 0, y: 0, width: 320, height: 480 }),
          html: '<main style="padding:24px"><h1>Canvas fixture</h1><p>Existing editable frame</p></main>',
        },
      ])
      const link = 'https://www.figma.com/design/NeutralFixture/Demo'
      const bar = '[data-slot="top-bar"]'
      const figma = '[data-figma-import]'
      await page.locator(`${bar} button ::-p-text(Figma)`).click()
      await page.waitForSelector(`${bar} ${figma}`, { visible: true })
      expect(await page.$('[role="dialog"]')).toBeNull()
      await page.locator(`${figma} input`).fill(link)
      await page.locator(`${figma} button[type="submit"]`).click()
      await page.locator(`${figma} button ::-p-text(Example screen)`).click()
      expect(await page.$eval(`${figma} button[aria-pressed]`, (button) => button.getAttribute('aria-pressed'))).toBe(
        'true',
      )
      if (process.env.FIGMA_SHOT) await page.screenshot({ path: `${process.env.FIGMA_SHOT}-${width}.png` })
      await page.locator(`${figma} button[type="submit"]`).click()
      await page.waitForFunction(() =>
        document.querySelector('[data-figma-import] [role="status"]')?.textContent?.includes('Imported 1.'),
      )
      expect(bodies[1]).toMatchObject({ url: link, frame_ids: ['1:2'] })
      await page.locator(`${figma} button ::-p-text(Close)`).click()
      expect(await page.$(figma)).toBeNull()
    })
  }
})
