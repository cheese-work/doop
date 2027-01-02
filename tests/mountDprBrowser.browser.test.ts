import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { clickMount, focus, journeyFrames, settled, watchPaint } from './mountOverview'

/* RC-449: the Compose runtime reads devicePixelRatio once, at boot (the fixture's `bootdpr`), so a tab moved between a
   1x and a 2x monitor needs each live page booted again, and the pictures taken at 1x taken again. */
const SCREENS = 5
/* served as a mount route: an `.html` URL is an HTML vector mount, which takes no live crop */
const ROUTE = '/api/mounts/fixture/'
/* not 1x: headless sends no media query change when its emulated ratio returns to the native one */
const LOW = 1.25

describe.skipIf(!findBrowserPath())('RC-449 devicePixelRatio change', () => {
  const pages = pagePerTest()
  let page: Page

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(20_000)
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: LOW })
    const mountHtml = await (await fetch(fixtureUrl('neutralMountPage.html'))).text()
    await prepareCanvasPage(page, {}, { [ROUTE]: mountHtml })
    await showCanvasPage(
      page,
      journeyFrames(SCREENS, (screen) => `${ROUTE}?screen=${screen}&canvas=1&bootdpr=1&caps=viewportCrop`),
    )
    await settled(page)
  })

  /* headless evaluates media queries only when it draws a frame, which a screenshot makes it do */
  const setDpr = async (deviceScaleFactor: number) => {
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor })
    await page.screenshot()
  }

  const HOME = '[data-mount-surface="Home"] iframe'
  /** whether the live page was booted after `mark`, and draws at least one canvas pixel per device pixel */
  const live = () =>
    page.evaluate((selector) => {
      const frame = document.querySelector<HTMLIFrameElement>(selector)
      const win = frame?.contentWindow as
        (Window & { __fixtureCanvas?: HTMLCanvasElement; __old?: boolean }) | null | undefined
      const canvas = win?.__fixtureCanvas
      if (!frame || !win || !canvas || !window.canvasPageHarness.readyMounts().includes('Home')) return null
      const screenPx = frame.getBoundingClientRect().width * devicePixelRatio
      return {
        reloaded: !win.__old,
        sharp: canvas.width >= screenPx * 0.99 || [canvas.width, Math.round(screenPx)],
      }
    }, HOME)
  const mark = () =>
    page.evaluate((selector) => {
      Object.assign(document.querySelector<HTMLIFrameElement>(selector)!.contentWindow!, { __old: true })
    }, HOME)

  const pictures = () =>
    page.$$eval('[data-testid="mount-snapshot"]', (imgs) =>
      Object.fromEntries(
        imgs.map((i) => [i.closest('[data-mount-surface]')!.getAttribute('data-mount-surface'), i.getAttribute('src')]),
      ),
    )

  for (const zoom of [0.5, 1.5]) {
    it(`boots the live page again at the new ratio, with no blank and its edits kept, at zoom ${zoom}`, async () => {
      const padding = () =>
        page.evaluate(
          () =>
            document
              .querySelector<HTMLIFrameElement>('[data-mount-surface="Home"] iframe')
              ?.contentDocument?.getElementById('title')?.style.padding,
        )
      await focus(page, 'Home', zoom)
      await clickMount(page, 'Home')
      await page.waitForFunction(() => !!window.canvasPageHarness.mountNodes('Home').length)
      await page.evaluate(() => window.canvasPageHarness.setProp('Home', 'title', 'padding', 21))
      await expect.poll(padding).toBe('21px')

      await expect.poll(live, { timeout: 10_000 }).toEqual({ reloaded: true, sharp: true })
      for (const dpr of [2, LOW]) {
        await mark()
        const [paint] = await Promise.all([watchPaint(page, 2_000), setDpr(dpr)])
        await expect.poll(live, { timeout: 10_000 }).toEqual({ reloaded: true, sharp: true })
        await expect.poll(padding).toBe('21px')
        expect(paint.blankIds).toEqual([])
        expect(paint.maxIframes).toBeLessThanOrEqual(2)
      }
    }, 60_000)
  }

  it('retakes the pictures taken at a lower ratio, in turn, and none on the way down', async () => {
    await focus(page, 'Home', 0.14)
    await expect.poll(async () => Object.keys(await pictures()).length, { timeout: 30_000 }).toBe(SCREENS)
    const at1x = await pictures()
    /* RC-720: culling takes the live page away as the new picture arrives, so a picture not yet decoded when it takes
       the old one's place leaves the frame blank. `watchPaint` sees that only when the decode outlasts a frame. */
    await page.evaluate(() => {
      const swaps: [string | null, boolean][] = []
      Object.assign(window, { __swaps: swaps })
      new MutationObserver((records) => {
        for (const { target } of records) {
          const img = target as HTMLImageElement
          if (img.dataset.testid !== 'mount-snapshot') continue
          swaps.push([img.closest('[data-mount-surface]')!.getAttribute('data-mount-surface'), img.complete])
        }
      }).observe(document.body, { subtree: true, attributeFilter: ['src'] })
    })

    const [paint] = await Promise.all([watchPaint(page, 8_000), setDpr(2)])
    await expect
      .poll(async () => Object.entries(await pictures()).filter(([id, src]) => src === at1x[id]), { timeout: 30_000 })
      .toEqual([])
    const swaps = await page.evaluate(() => (window as unknown as { __swaps: [string, boolean][] }).__swaps)
    expect(swaps).toHaveLength(SCREENS)
    expect(swaps.filter(([, decoded]) => !decoded)).toEqual([])
    expect(paint.blankIds).toEqual([])
    expect(paint.maxIframes).toBeLessThanOrEqual(2)

    await settled(page)
    await new Promise((r) => setTimeout(r, 2_000))
    const at2x = await pictures()
    await setDpr(LOW)
    await new Promise((r) => setTimeout(r, 4_000))
    expect(await pictures()).toEqual(at2x)
  }, 90_000)
})
