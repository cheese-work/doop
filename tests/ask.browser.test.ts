import { expect, it } from 'vitest'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'
const pages = pagePerTest()
it.each([1440, 390, 901, 1023, 1024, 1152, 1280, 1366])(
  'keeps the original Ask at %i',
  async (width) => {
    const page = await pages.open()
    await page.setViewport({ width, height: width === 390 ? 844 : 900 })
    const frame = {
      ...canvasFrame({ id: 'pay', name: 'Payment', x: 0, y: 0, width: 320, height: 440 }),
      html: '<body style="background:white;padding:20px;font:20px sans-serif"><h2>Payment</h2><p>Order total · $264</p><button style="width:240px;height:52px;border-radius:26px;background:#222;color:white">Pay $264</button></body>',
    }
    const scope = { frameId: 'pay', selector: 'body:nth-of-type(1) > button:nth-of-type(1)' }
    const task = { id: 'ask', status: 'Pin it to the bottom', scope, startedAt: 1, color: 'blue', agentName: 'Doop' }
    await openCanvasPage(page, [frame], '', {}, { '/api/canvases/c/cards': task })
    await page.evaluate(() => window.canvasPageHarness.connect())
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('header button[aria-label="Dismiss"]')?.click())
    await page.waitForFunction(() => window.canvasPageHarness.viewport().x !== 0)
    // At the smallest desktop width the initial fit can put Pay behind a panel.
    if (width === 901) {
      await page.evaluate(() => window.canvasPageHarness.setViewport(280, 200, 0.8))
      await page.waitForFunction(
        () => document.querySelector('[data-frame-key="pay"]')!.getBoundingClientRect().width > 250,
      )
    }
    const { x, y } = await page.$eval('[data-frame-key="pay"]', (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height * 0.41 }
    })
    const start = Date.now()
    await page.mouse.click(x, y)
    const field = 'textarea[placeholder="Ask for a change"]'
    await page.waitForSelector(field, { visible: true, timeout: 4500 })
    await page.evaluate(() => document.fonts.ready.then(() => true))
    const fieldWidth = await page.$eval(field, (el) => el.getBoundingClientRect().width)
    expect.soft(fieldWidth, 'Ask field at ' + width).toBeGreaterThanOrEqual(160)
    if (process.env.ASK_PROOF)
      (await import('node:fs')).writeFileSync(process.env.ASK_PROOF + '/width' + width, String(fieldWidth))
    await page.click(field)
    await page.type(field, task.status)
    const elapsed = Date.now() - start
    if (process.env.ASK_PROOF)
      (await import('node:fs')).writeFileSync(process.env.ASK_PROOF + '/time' + width, String(elapsed))
    const snap = async (name: string) => {
      const conflicts = await page.evaluate(() => {
        const row =
          document.querySelector('[aria-label="Back from comparison"]') ??
          document.querySelector('[aria-label="Close request"],textarea[placeholder="Ask for a change"]')?.parentElement
        const reply = document.querySelector('section[aria-live="polite"]')
        const errors: string[] = []
        for (const ask of [row, reply]) {
          if (!ask) continue
          const a = ask.getBoundingClientRect()
          for (const control of document.querySelectorAll(
            'button,textarea,input,[role="button"],[data-page-id],[role="treeitem"],[role="tab"],[contenteditable="true"]',
          )) {
            if (ask.contains(control) || control.contains(ask)) continue
            const b = control.getBoundingClientRect()
            const x = Math.max(a.left, b.left),
              y = Math.max(a.top, b.top)
            const r = Math.min(a.right, b.right),
              bottom = Math.min(a.bottom, b.bottom)
            if (r <= x || bottom <= y) continue
            const stack = document.elementsFromPoint((x + r) / 2, (y + bottom) / 2)
            if (ask.contains(stack[0]!) && stack.includes(control)) errors.push(control.outerHTML.slice(0, 140))
          }
        }
        if (innerWidth === 1440 && reply && !reply.closest('[role="tabpanel"]')) errors.push('outside Agents')
        return errors
      })
      expect.soft(conflicts, name).toEqual([])
      if (process.env.ASK_PROOF) await page.screenshot({ path: `${process.env.ASK_PROOF}/${name}-${width}.png` })
    }
    await snap('draft')
    const request = page.waitForRequest((r) => r.url().endsWith('/cards'))
    await page.keyboard.press('Enter')
    expect(JSON.parse((await request).postData()!).scope).toEqual(scope)
    await page.waitForSelector('[aria-label="Close request"]', { timeout: 3500 })
    await snap('working')
    const bar = await page.$eval('[aria-label="Close request"]', (el) => el.parentElement!.innerText)
    expect.soft(bar).toMatch(/Working|Waiting/)
    expect.soft(bar).toContain('Stop')
    await page.evaluate(
      (t) => window.canvasPageHarness.setTasks([{ ...t, failedAt: Date.now(), failureReason: 'Try again' }]),
      task,
    )
    await page.waitForFunction(() =>
      document.querySelector('[aria-label="Close request"]')?.parentElement?.innerText.includes('Retry'),
    )
    await snap('failed')
    await page.evaluate((t) => window.canvasPageHarness.setTasks([t]), task)
    await snap('retry')
    await page.evaluate((t) => {
      window.canvasPageHarness.pick(null)
      window.canvasPageHarness.patchFrame('pay', {
        html: window.canvasPageHarness
          .frameHtml('pay')
          .replace('width:240px', 'position:fixed;bottom:24px;width:240px'),
        updatedAt: 2,
      })
      window.canvasPageHarness.setTasks([
        {
          ...t,
          endedAt: 3,
          reply: 'Pinned Pay to the bottom',
          askRender: { frameId: 'pay', updatedAt: 2, rendered: 0 },
        },
      ])
    }, task)
    await page.waitForFunction(() => document.body.innerText.includes('Pinned Pay to the bottom'), { timeout: 3000 })
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await snap('reply')
    await page.click('[aria-label="Close request"]')
  },
  20000,
)
