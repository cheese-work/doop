import { appendFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { clickMount, focus, journeyFrames, settled, watchPaint, type PaintReport } from './mountOverview'

/* RC-301 Stage 2: whatever the zoom, a canvas of Compose screens holds at most 2 live pages, and a frame shows its
   picture until its page has painted, not merely said ready. The mount is the fixture's stand-in for the Compose
   runtime (`boot`); DOOP_RC301_REPORT names a file each run appends its numbers to, to compare a base and a head. */
const MAX_LIVE = 2

describe.skipIf(!findBrowserPath())('RC-301 live page budget', () => {
  const pages = pagePerTest()
  let page: Page

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(20_000)
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(page)
    await showCanvasPage(
      page,
      journeyFrames(25, (screen) => fixtureUrl(`neutralMountPage.html?screen=${screen}&boot=300`)),
    )
    await settled(page)
  })

  it('never shows a blank frame or holds more than 2 live pages through zoom, pan and focus', async () => {
    const steps: [string, () => Promise<unknown>][] = [
      ['14%', () => focus(page, 'Home', 0.14)],
      ['50%', () => focus(page, 'Home', 0.5)],
      ['pan at 50%', () => page.evaluate(() => window.canvasPageHarness.pan(-12, 60))],
      ['focus a screen', () => focus(page, 'Home', 0.5).then(() => clickMount(page, 'Home'))],
      ['focus the next one', () => clickMount(page, 'HomeConnecting')],
      ['focus a third', () => clickMount(page, 'Onboarding')],
      ['100%', () => focus(page, 'Home', 1)],
      ['back to 14%', () => focus(page, 'Home', 0.14)],
    ]
    const report: Record<string, PaintReport> = {}
    for (const [name, step] of steps) {
      const [seen] = await Promise.all([watchPaint(page, 2_000), step()])
      report[name] = seen
    }
    if (process.env.DOOP_RC301_REPORT) appendFileSync(process.env.DOOP_RC301_REPORT, `${JSON.stringify(report)}\n`)
    expect(Object.entries(report).filter(([, r]) => r.blankSamples > 0)).toEqual([])
    expect(Math.max(...Object.values(report).map((r) => r.maxIframes))).toBeLessThanOrEqual(MAX_LIVE)
  }, 90_000)

  it('takes a fresh picture of a page when it is let go, and shows it once the page is gone', async () => {
    const picture = () =>
      page.$eval('[data-mount-surface="Home"] [data-testid="mount-snapshot"]', (i) => (i as HTMLImageElement).src)
    await focus(page, 'Home', 0.5)
    await clickMount(page, 'Home')
    await page.waitForFunction(() => window.canvasPageHarness.readyMounts().includes('Home'))
    await new Promise((r) => setTimeout(r, 1_000))
    const before = await picture()
    await clickMount(page, 'HomeConnecting')
    await page.waitForFunction(
      (src) => document.querySelector<HTMLImageElement>('[data-mount-surface="Home"] img')?.src !== src,
      {},
      before,
    )
    await clickMount(page, 'Onboarding')
    await page.waitForFunction(() => !document.querySelector('[data-mount-surface="Home"] iframe'))
    expect((await watchPaint(page, 500)).blankIds).toEqual([])
  }, 60_000)

  it('an edit previewed on a page is there again once the page was closed and reopened', async () => {
    const title = () =>
      page.evaluate(() => {
        const f = document.querySelector<HTMLIFrameElement>('[data-mount-surface="Home"] iframe')
        return f?.contentDocument?.getElementById('title')?.style.padding ?? null
      })
    const live = (id: string) =>
      page.waitForFunction(
        (id) => window.canvasPageHarness.readyMounts().includes(id) && !!window.canvasPageHarness.mountNodes(id).length,
        {},
        id,
      )
    await focus(page, 'Home', 0.5)
    await clickMount(page, 'Home')
    await live('Home')
    await page.evaluate(() => window.canvasPageHarness.setProp('Home', 'title', 'padding', 21))
    await expect.poll(title).toBe('21px')
    for (const id of ['HomeConnecting', 'Onboarding']) await clickMount(page, id)
    await page.waitForFunction(() => !document.querySelector('[data-mount-surface="Home"] iframe'))
    await clickMount(page, 'Home')
    await live('Home')
    await expect.poll(title).toBe('21px')
  }, 60_000)

  it('a Hand click on a picture brings its live page, and the next click reaches it', async () => {
    await focus(page, 'Home', 0.5)
    await page.keyboard.press('h')
    await clickMount(page, 'Home')
    await page.waitForFunction(() => window.canvasPageHarness.readyMounts().includes('Home'))
    /* the fixture's own button, at (100, 144) of a frame drawn at 50% */
    const b = (await (await page.$('[data-mount-surface="Home"]'))!.boundingBox())!
    await page.mouse.click(b.x + 50, b.y + 72)
    await page.waitForFunction(() => {
      const f = document.querySelector<HTMLIFrameElement>('[data-mount-surface="Home"] iframe')
      return (f?.contentWindow as { ctaClicks?: number } | null)?.ctaClicks === 1
    })
  }, 60_000)
})
