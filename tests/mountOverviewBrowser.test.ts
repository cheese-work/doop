import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { MAX_LIVE_MOUNTS } from '../src/lib/frameCulling'
import { focus, journeyFrames, liveIframes, settled, surfaces, watch, type MountSource } from './mountOverview'

/* RC-290: a canvas of 25 mounted screens laid out as SA004's journey (411×826 phones, 711 px apart) opens fitted, at
   about 12%. There every screen must show its own picture, not a grey box, and zooming into one screen, out again and
   panning must never leave an on-screen frame blank or hold more live Compose pages than Chrome keeps GPU contexts for. */
describe.skipIf(!findBrowserPath())('RC-290 a journey of 25 mounted screens', () => {
  const pages = pagePerTest()
  let page: Page
  const fake: MountSource = (screen) => fixtureUrl(`neutralMountPage.html?screen=${screen}`)

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(20_000)
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(page)
  })

  it('shows every screen as a picture at the opening zoom of about 12%', async () => {
    await showCanvasPage(page, journeyFrames(25, fake))
    const zoom = (await page.evaluate(() => window.canvasPageHarness.viewport())).zoom
    expect(zoom).toBeLessThan(0.2)
    /* each screen boots once to have its picture taken; every one shows a picture or its live page in the end */
    await settled(page)
    const s = await surfaces(page)
    expect(s).toHaveLength(25)
    expect(s.filter((x) => x.state === 'blank').map((x) => x.id)).toEqual([])
    /* the pictures stand in for the pages: the overview keeps no more live pages than a focused view would */
    expect(await liveIframes(page)).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
  }, 60_000)

  it('keeps every on-screen frame painted through 14%, 50%, 100%, 4× and back, within the live-page cap', async () => {
    await showCanvasPage(page, journeyFrames(25, fake))
    const opening = await page.evaluate(() => window.canvasPageHarness.viewport())
    await settled(page)
    const steps: [string, () => Promise<void>][] = [
      ['14%', () => focus(page, 'Home', 0.14)],
      ['50%', () => focus(page, 'Home', 0.5)],
      ['100%', () => focus(page, 'Home', 1)],
      ['400%', () => focus(page, 'Home', 4)],
      [
        'back to the opening zoom',
        () => page.evaluate((v) => window.canvasPageHarness.setViewport(v.x, v.y, v.zoom), opening),
      ],
    ]
    for (const [name, step] of steps) {
      await step()
      const seen = await watch(page, 2_500)
      expect(seen.blankIds, `blank frames at ${name}`).toEqual([])
      expect(seen.maxIframes, `live pages at ${name}`).toBeLessThanOrEqual(MAX_LIVE_MOUNTS + 1)
    }
    /* the focused screen itself is live at 50%, not a picture */
    await focus(page, 'Home', 0.5)
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-mount-surface="Home"]')
      return !!el?.querySelector('iframe') && window.canvasPageHarness.readyMounts().includes('Home')
    })
  }, 90_000)
})
