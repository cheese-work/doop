import { expect, it } from 'vitest'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'
const pages = pagePerTest()
it.each([1440, 390])(
  'keeps the original Ask at %i',
  async (width) => {
    const page = await pages.open()
    await page.setViewport({ width, height: width === 390 ? 844 : 900 })
    const frame = {
      ...canvasFrame({ id: 'pay', name: 'Payment', x: 0, y: 0, width: 320, height: 440 }),
      html: '<body style="background:white;padding:20px;font:20px sans-serif"><h2>Payment</h2><p>Order total · $264</p><button style="width:240px;height:52px;border-radius:26px;background:#222;color:white">Pay $264</button></body>',
    }
    const scope = { frameId: 'pay', selector: 'body:nth-of-type(1) > button:nth-of-type(1)' }
    const task = { id: 'ask', status: 'Make Pay blue', scope, startedAt: 1, color: 'blue', agentName: 'Doop' }
    await openCanvasPage(page, [frame], '', {}, { '/api/canvases/c/cards': task })
    await page.evaluate(() => window.canvasPageHarness.connect())
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('header button[aria-label="Dismiss"]')?.click())
    const start = Date.now()
    await page.evaluate((s) => window.canvasPageHarness.pick(s), scope)
    const field = 'textarea[placeholder="Ask for a change"]'
    await page.waitForSelector(field, { visible: true, timeout: 4500 })
    await page.click(field)
    await page.type(field, task.status)
    console.log('draft', width, Date.now() - start)
    const snap = async (name: string) => {
      if (process.env.ASK_PROOF) await page.screenshot({ path: `${process.env.ASK_PROOF}/${name}-${width}.png` })
    }
    await snap('draft')
    const request = page.waitForRequest((r) => r.url().endsWith('/cards'))
    await page.keyboard.press('Enter')
    expect(JSON.parse((await request).postData()!).scope).toEqual(scope)
    await page.waitForSelector('[aria-label="Close request"]', { timeout: 3500 })
    await page.evaluate((t) => {
      window.canvasPageHarness.pick(null)
      window.canvasPageHarness.setTasks([
        { ...t, endedAt: 3, reply: 'Made Pay blue', askRender: { frameId: 'pay', updatedAt: 2, rendered: 0 } },
      ])
    }, task)
    await page.waitForFunction(() => document.body.innerText.includes('Made Pay blue'), { timeout: 3000 })
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await page.$('img[alt="After"]')).toBeNull()
    await page.evaluate(() => {
      window.canvasPageHarness.patchFrame('pay', {
        html: window.canvasPageHarness.frameHtml('pay').replace('#222', 'blue'),
        updatedAt: 2,
      })
    })
    await page.waitForSelector('img[alt="After"]', { timeout: 4000 })
    expect(await page.$eval('img[alt="Before"]', (img) => (img as HTMLImageElement).naturalWidth)).toBe(240)
    await snap('reply')
    await page.click('[aria-label="Close request"]')
  },
  20000,
)
