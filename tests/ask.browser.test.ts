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

it.each(['stay', 'pan away', 'switch pages', 'retry from Activity'])(
  'captures the matching render when users %s during Ask',
  async (mode) => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 900 })
    const frame = {
      ...canvasFrame({ id: 'pay', name: 'Payment', x: 0, y: 0, width: 320, height: 440 }),
      html: '<body><button style="background:black;width:160px">Pay</button></body>',
    }
    const scope = { frameId: 'pay', selector: 'body:nth-of-type(1) > button:nth-of-type(1)' }
    const task = {
      id: 'ask',
      status: 'Make Pay blue',
      scope,
      startedAt: 1,
      color: 'blue',
      agentName: 'Doop',
      queuedBy: 'Tester',
    }
    await openCanvasPage(
      page,
      [frame],
      '',
      {
        pages: [
          { id: 'shop', name: 'Shop' },
          { id: 'billing', name: 'Billing' },
        ],
      },
      { '/api/canvases/c/cards': task },
    )
    await page.evaluate((s) => {
      const h = window.canvasPageHarness
      h.connect()
      h.pick(s)
    }, scope)
    await page.locator('textarea[placeholder="Ask for a change"]').fill(task.status)
    await page.keyboard.press('Enter')
    await page.waitForSelector('[aria-label="Close request"]', { timeout: 4000 })
    await page.evaluate((away) => {
      const h = window.canvasPageHarness
      h.pick(null)
      if (away) h.setViewport(-8000, -8000, 0.05)
    }, mode === 'pan away')
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (mode === 'switch pages') {
      await page.evaluate(() => window.canvasPageHarness.setActivePage('billing'))
      await page.waitForSelector('[data-frame-key="pay"]', { hidden: true, timeout: 3000 })
    }
    if (mode === 'retry from Activity') {
      await page.evaluate((t) => window.canvasPageHarness.setTasks([{ ...t, failedAt: Date.now() }]), task)
      await page.waitForFunction(() => document.body.innerText.includes('Retry'), { timeout: 3000 })
      // The room broadcasts the reset even when another control initiated retry.
      await page.evaluate((t) => window.canvasPageHarness.setTasks([t]), task)
    }
    await page.evaluate((t) => {
      const h = window.canvasPageHarness
      h.patchFrame('pay', { html: h.frameHtml('pay').replace('black', 'blue'), updatedAt: 2 })
      h.setTasks([
        { ...t, endedAt: Date.now(), reply: 'Blue', askRender: { frameId: 'pay', updatedAt: 2, rendered: 0 } },
      ])
    }, task)
    if (mode === 'switch pages') {
      // Stay away past the bridge's two-second reply deadline.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 2300)))
      expect(await page.$('[data-frame-key="pay"]')).toBeNull()
      await page.evaluate(() => window.canvasPageHarness.setActivePage('shop'))
    }
    await page.waitForSelector('img[alt="After"]', { timeout: 6000 })
    expect(await page.$eval('img[alt="After"]', (el) => el.getAttribute('src'))).not.toBe(
      await page.$eval('img[alt="Before"]', (el) => el.getAttribute('src')),
    )
    if (mode === 'pan away') expect((await page.evaluate(() => window.canvasPageHarness.viewport())).zoom).toBe(0.05)
  },
  20000,
)
