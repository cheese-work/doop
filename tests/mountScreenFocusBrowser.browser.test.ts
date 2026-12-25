import { beforeEach, describe, expect, it } from 'vitest'
import type { Frame as PageFrame, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { clickMount } from './mountOverview'

/* A tap inside one mounted screen that reaches the screen another frame shows offers a way there, and only that:
   the camera stays put until Focus, glides there on Focus, and Back brings it to where it was. */
describe.skipIf(!findBrowserPath())('a mounted screen that reaches another frame’s screen', () => {
  const pages = pagePerTest()
  let page: Page
  const mount = (id: string, x: number, screen: string) => ({
    ...canvasFrame({ id, name: id, x, y: 0, width: 360, height: 780 }),
    html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${fixtureUrl(`neutralMountPage.html?screen=${screen}`)}"></head><body></body></html>`,
  })
  const frames = [
    mount('home', 0, '04-home'),
    /* beside it, on the stage: a frame nobody has seen has booted no page, so its screen is not known (RC-549) */
    mount('private', 500, '13-private-home'),
    canvasFrame({ id: 'plain', name: 'plain', x: 2800, y: 0, width: 360, height: 780 }),
  ]
  const camera = () => page.$eval('.world', (el) => getComputedStyle(el).transform)
  const mountFrame = async (screen: string): Promise<PageFrame> => {
    for (let i = 0; i < 100; i++) {
      const f = page.frames().find((x) => x.url().includes(`screen=${screen}`))
      if (f) {
        await f.waitForFunction(() => typeof (window as unknown as { goScreen?: unknown }).goScreen === 'function')
        return f
      }
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error(`no mount for ${screen}`)
  }
  const go = (f: PageFrame, screen: string) =>
    f.evaluate((s) => (window as unknown as { goScreen: (s: string) => void }).goScreen(s), screen)

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(page)
    /* opened on the home frame, as a reviewer arrives from a link: the camera is on it, and a click makes it live */
    await showCanvasPage(page, frames, '?frame=home')
    await clickMount(page, 'home')
  })

  it('offers Focus with an outline, glides only on Focus, and Back returns the camera', async () => {
    const home = await mountFrame('04-home')
    await mountFrame('13-private-home')
    const before = await camera()
    expect(await page.$('[data-same-screen-chip]')).toBeNull()

    await go(home, '13-private-home')
    await page.waitForSelector('[data-same-screen-chip]')
    const chip = await page.$eval('[data-same-screen-chip]', (el) => (el as HTMLElement).innerText)
    expect(chip).toContain('Same as 13-private-home')
    expect(chip).toContain('Focus')
    await page.waitForSelector('[data-same-screen-target="private"]')
    /* the tap itself never moves the camera */
    await new Promise((r) => setTimeout(r, 600))
    expect(await camera()).toBe(before)

    await page.click('[data-same-screen-focus]')
    await page.waitForSelector('[data-screen-focus-back]')
    await page.waitForFunction((b) => getComputedStyle(document.querySelector('.world')!).transform !== b, {}, before)
    await new Promise((r) => setTimeout(r, 900))
    /* the frame showing that screen is now in the middle of the stage */
    const centred = await page.evaluate(() => {
      const t = [...document.querySelectorAll('[data-frame-title]')].find((e) => e.textContent?.includes('private'))!
      const r = t.parentElement!.getBoundingClientRect()
      const s = document.querySelector('.stage')!.getBoundingClientRect()
      return Math.abs(r.x + r.width / 2 - (s.x + s.width / 2)) < s.width / 4
    })
    expect(centred).toBe(true)

    await page.click('[data-screen-focus-back]')
    await page.waitForFunction(() => !document.querySelector('[data-screen-focus-back]'))
    await page.waitForFunction((b) => getComputedStyle(document.querySelector('.world')!).transform === b, {}, before)
  }, 30_000)

  it('drops the offer when the screen goes back to its own', async () => {
    const home = await mountFrame('04-home')
    await mountFrame('13-private-home')
    await go(home, '13-private-home')
    await page.waitForSelector('[data-same-screen-chip]')
    await go(home, '04-home')
    await page.waitForFunction(() => !document.querySelector('[data-same-screen-chip]'))
    expect(await page.$('[data-same-screen-target]')).toBeNull()
  }, 30_000)
})
