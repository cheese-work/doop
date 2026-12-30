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
    const answers: Record<string, unknown> = { '/api/canvases/c/cards': task }
    const url = '/api/canvases/c/cards/ask/pictures'
    page.on('request', (r) => {
      if (r.url().endsWith(url) && r.method() === 'POST') answers[url] = JSON.parse(r.postData()!)
    })
    await openCanvasPage(page, [frame], '', {}, answers)
    await page.evaluate(() => window.canvasPageHarness.connect())
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('header button[aria-label="Dismiss"]')?.click())
    await page.waitForFunction(() => window.canvasPageHarness.viewport().x !== 0)
    const { x, y } = await page.$eval('[data-frame-key="pay"]', (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height * 0.41 }
    })
    const start = Date.now()
    await page.mouse.click(x, y)
    const field = 'textarea[placeholder="Ask for a change"]'
    await page.waitForSelector(field, { visible: true, timeout: 4500 })
    await page.click(field)
    await page.type(field, task.status)
    const elapsed = Date.now() - start
    if (process.env.ASK_PROOF)
      (await import('node:fs')).writeFileSync(process.env.ASK_PROOF + '/time' + width, String(elapsed))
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
        {
          ...t,
          endedAt: Date.now(),
          queuedBy: 'Tester',
          reply: 'Made Pay blue',
          askRender: { frameId: 'pay', updatedAt: 2, rendered: 0 },
        },
      ])
    }, task)
    await page.waitForFunction(() => document.body.innerText.includes('Made Pay blue'), { timeout: 3000 })
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await page.$('img[alt="After"]')).toBeNull()
    await snap('waiting')
    await page.evaluate(() => {
      window.canvasPageHarness.patchFrame('pay', {
        html: window.canvasPageHarness.frameHtml('pay').replace('#222', 'blue'),
        updatedAt: 2,
      })
    })
    await page.waitForSelector('img[alt="After"]', { timeout: 4000 })
    expect(await page.$eval('img[alt="Before"]', (img) => (img as HTMLImageElement).naturalWidth)).toBe(240)
    await snap('reply')
    await page.evaluate(() => window.canvasPageHarness.setViewport(31, 87, 0.8))
    const original = await page.evaluate(() => window.canvasPageHarness.viewport())
    await page.locator('::-p-text(Compare on canvas)').setTimeout(3000).click()
    await page.waitForSelector('[data-testid=mount-compare-overlay] input', { timeout: 3000 })
    await page.waitForFunction((x) => window.canvasPageHarness.viewport().x !== x, { timeout: 3000 }, original.x)
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(
      () => {
        const b = document.querySelector('[aria-label="Back from comparison"]')!
        const { left, right, top } = b.getBoundingClientRect()
        return [left + 4, right - 4].every((x) => b.contains(document.elementFromPoint(x, top + 12)))
      },
      { timeout: 2000 },
    )
    await snap('compare')
    await page.locator('button[aria-label="Back from comparison"]').setTimeout(3000).click()
    await page.waitForFunction(
      (v) => JSON.stringify(window.canvasPageHarness.viewport()) === JSON.stringify(v),
      { timeout: 3000 },
      original,
    )
    expect(await page.$('[data-testid=mount-compare-overlay]')).toBeNull()
    await page.click('[aria-label="Close request"]')
    if (width === 1440) {
      await page.evaluate(() => window.canvasPageHarness.patchFrame('pay', { html: '<h1>B3</h1>', updatedAt: 4 }))
      await page.locator('::-p-text(View change)').setTimeout(3000).click()
      await page.waitForSelector('img[alt="Before"]', { timeout: 3000 })
      expect(await page.$eval('img[alt="After"]', (el) => el.getAttribute('src'))).toBe(
        'data:image/png;base64,' + (answers[url] as { after: { png: string } }).after.png,
      )
    }
  },
  20000,
)
