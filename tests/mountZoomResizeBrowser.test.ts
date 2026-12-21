import { beforeEach, describe, expect, it } from 'vitest'
import type { Frame as PageFrame, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

/* RC-249: fast zoom and pan on a cropped Compose mount stalled the whole canvas page for about a second at a time,
   and the panels around it painted in part. A Compose mount rebuilds its GPU context (every shader compiled again)
   on each `resize` of its window, on the page's main thread. Its window was resized at every 6% zoom step and at every
   pan crop clipped by the frame's edge (the iframe followed each crop's size), and Chromium also fired a `resize` that
   changed nothing at each layout zoom step (100-200-300%...), because a child's layout effect read layout between the
   iframe's new counter-zoom and the world's new zoom. Once a crop is live, its window must never see a resize. */
describe.skipIf(!findBrowserPath())(
  'RC-249 a cropped mount while the canvas zooms and pans',
  { timeout: 60_000 },
  () => {
    const pages = pagePerTest()
    let page: Page
    const ROUTE = '/api/mounts/fixture/'
    const frame = {
      ...canvasFrame({ id: 'home', name: 'Home', x: 0, y: 0, width: 360, height: 810 }),
      html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${ROUTE}?screen=Home&caps=viewportCrop&canvas=1"></head><body></body></html>`,
    }
    const iframe = '[data-testid="neutral-extension-mount"]'
    const mount = async (): Promise<PageFrame> => (await (await page.$(iframe))!.contentFrame())!
    const crop = () => page.$eval(iframe, (el) => el.getAttribute('data-mount-crop'))
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
    /** one fast Ctrl+wheel burst over the frame, then the camera settles (the layout zoom follows 250 ms later) */
    const zoomBurst = async (deltaY: number, steps = 5) => {
      await page.keyboard.down('Control')
      for (let i = 0; i < steps; i++) {
        await page.mouse.wheel({ deltaY })
        await pause(16)
      }
      await page.keyboard.up('Control')
      await pause(450)
    }

    beforeEach(async () => {
      const mountHtml = await (await fetch(fixtureUrl('neutralMountPage.html'))).text()
      page = await pages.open()
      page.setDefaultTimeout(10_000)
      await page.setViewport({ width: 1440, height: 900 })
      /* like Compose, the mount listens for resize from its first script, before the host touches its window */
      await page.evaluateOnNewDocument(() => {
        if (window.top === window) return
        const w = window as unknown as { rc249: string[] }
        w.rc249 = []
        addEventListener('resize', () => w.rc249.push(`${innerWidth}x${innerHeight}@${devicePixelRatio}`))
      })
      await prepareCanvasPage(page, {}, { [ROUTE]: mountHtml })
    })

    it('never resizes the mount window once the crop is live, across layout zoom steps and a pan', async () => {
      await showCanvasPage(page, [frame], '?frame=home')
      await page.waitForSelector(iframe)
      const m = await mount()
      await m.waitForFunction(() => Array.isArray((window as unknown as { wireLog?: unknown[] }).wireLog))
      const box = (await (await page.$(iframe))!.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await pause(300)
      /* into a crop of part of the frame (one of nearly the whole frame keeps a window of its own size): from here on
         the window should keep its size */
      const partial = () =>
        page.$eval(iframe, (el) => {
          const m = /^\d+,\d+,(\d+),(\d+)@/.exec(el.getAttribute('data-mount-crop') ?? '')
          return Boolean(m && (Number(m[1]) < 360 * 0.9 || Number(m[2]) < 810 * 0.9))
        })
      for (let i = 0; i < 6 && !(await partial()); i++) await zoomBurst(-6, 3)
      expect(await partial(), String(await crop())).toBe(true)
      await pause(400)
      await m.evaluate(() => void (window as unknown as { rc249: string[] }).rc249.splice(0))
      const scales: number[] = []
      for (let i = 0; i < 8; i++) {
        await zoomBurst(-6)
        scales.push(Number((await crop())?.split('@')[1]))
      }
      /* a fast pan both ways, then zoom back out above 100% */
      const pans: [number, number][] = [
        [120, 90],
        [-240, -180],
        [120, 90],
      ]
      for (const [dx, dy] of pans) {
        for (let i = 0; i < 4; i++) {
          await page.mouse.wheel({ deltaX: dx / 4, deltaY: dy / 4 })
          await pause(16)
        }
        await pause(300)
      }
      for (let i = 0; i < 3; i++) await zoomBurst(6)
      const resizes = await m.evaluate(() => (window as unknown as { rc249: string[] }).rc249)
      expect(await crop(), `${scales.join(' ')} | ${resizes.join(' ')}`).not.toBeNull()
      /* the camera went through several layout zoom steps */
      expect(Math.max(...scales), scales.join(' ')).toBeGreaterThan(3.2)
      expect(resizes, `${scales.join(' ')} | ${await crop()}`).toEqual([])
    })
  },
)
