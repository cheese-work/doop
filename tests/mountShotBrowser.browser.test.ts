import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { journeyFrames } from './mountOverview'

/* RC-715: the open canvas is what draws a mounted screen, so it sends the picture, and the frame's menu shows it. */
describe.skipIf(!findBrowserPath())('RC-715 before and after from the canvas', () => {
  const pages = pagePerTest()

  it('sends the picture of a ready mount, and opens before / after from its menu', async () => {
    const page = await pages.open()
    page.setDefaultTimeout(30_000)
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(page)
    const sent: string[] = []
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().includes('/mount-shots')) sent.push(r.url())
    })
    await showCanvasPage(
      page,
      journeyFrames(1, (screen) => fixtureUrl(`neutralMountPage.html?screen=${screen}&sized`)),
    )
    await page.click('[data-frame-title]')
    await expect.poll(() => sent.length, { timeout: 30_000 }).toBeGreaterThan(0)
    expect(new URL(sent[0]!).searchParams.get('mountUrl')).toContain('neutralMountPage.html')
    await page.click('[data-frame-title]', { button: 'right' })
    await page.locator('[role="menuitem"] ::-p-text(Before / after)').click()
    await page.waitForSelector('[role="dialog"] figure')
    expect(await page.$$('[role="dialog"] figure')).toHaveLength(2)
  }, 60_000)
})
