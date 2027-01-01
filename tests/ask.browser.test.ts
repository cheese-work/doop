import { expect, it } from 'vitest'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame, openCanvasPage, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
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
    const task = {
      id: 'ask',
      status: 'Pin it to the bottom',
      scope,
      startedAt: Date.now(),
      color: 'blue',
      agentName: 'Doop',
    }
    const answers: Record<string, unknown> = { '/api/canvases/c/cards': task }
    const url = '/api/canvases/c/cards/ask/pictures'
    page.on('request', (r) => {
      if (r.url().endsWith(url) && r.method() === 'POST') answers[url] = JSON.parse(r.postData()!)
    })
    await openCanvasPage(page, [frame], '', {}, answers)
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
        for (const ask of [
          row,
          reply,
          document.querySelector('[data-testid=mount-compare-overlay]'),
          document.querySelector('[data-ask-pictures]'),
        ]) {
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
      window.canvasPageHarness.setTasks([
        {
          ...t,
          endedAt: Date.now(),
          queuedBy: 'Tester',
          reply: 'Pinned Pay to the bottom',
          askRender: { frameId: 'pay', updatedAt: 2, rendered: 0 },
        },
      ])
    }, task)
    await page.waitForFunction(() => document.body.innerText.includes('Pinned Pay to the bottom'), { timeout: 3000 })
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await page.$('img[alt="After"]')).toBeNull()
    await snap('waiting')
    await page.evaluate(() => {
      window.canvasPageHarness.patchFrame('pay', {
        html: window.canvasPageHarness
          .frameHtml('pay')
          .replace('width:240px', 'position:fixed;bottom:24px;width:240px'),
        updatedAt: 2,
      })
    })
    await page.waitForSelector('img[alt="After"]', { timeout: 4000 })
    expect(await page.$eval('img[alt="Before"]', (img) => (img as HTMLImageElement).naturalWidth)).toBe(240)
    const positions = await page.evaluate(async () => {
      const read = async (side: string) => {
        const img = document.querySelector<HTMLImageElement>('img[alt="' + side + '"]')!
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.naturalWidth
        c.height = img.naturalHeight
        const ctx = c.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        return [c.height, ...[26, c.height - 26].map((y) => ctx.getImageData(40, y, 1, 1).data[0])]
      }
      return Promise.all(['Before', 'After'].map(read))
    })
    expect.soft(positions[0]![0]).toBeGreaterThan(180)
    expect.soft(positions).toEqual([
      [positions[0]![0], 34, 255],
      [positions[0]![0], 255, 34],
    ])
    await snap('reply')
    if (width === 1440) {
      const composer = 'textarea[aria-label="Ask the Doop Agent"]'
      await page.click(composer)
      await page.keyboard.type('Follow up')
      expect(await page.$eval(composer, (el) => (el as HTMLTextAreaElement).value)).toBe('Follow up')
      await page.$eval(composer, (el) => (el as HTMLTextAreaElement).select())
      await page.keyboard.press('Backspace')
    }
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
    await page.waitForFunction(
      async () => {
        const images = [...document.querySelectorAll<HTMLImageElement>('[data-testid=mount-compare-overlay] img')]
        if (images.length !== 2 || images.some((img) => !img.naturalWidth)) return false
        const rect = images[0]!.getBoundingClientRect()
        if (rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight || !rect.width)
          return false
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const next = images[0]!.getBoundingClientRect()
        return rect.x === next.x && rect.y === next.y && rect.width === next.width
      },
      { timeout: 4000 },
    )
    const stored = answers[url] as { before: { bounds: object; png: string }; after: { bounds: object; png: string } }
    expect(stored.before.bounds).toEqual(stored.after.bounds)
    expect(
      await page.$$eval('[data-testid=mount-compare-overlay] img', (images) =>
        images.map((i) => i.getAttribute('src')),
      ),
    ).toEqual([stored.after, stored.before].map((side) => 'data:image/png;base64,' + side.png))
    await snap('compare')
    await page.locator('button[aria-label="Back from comparison"]').setTimeout(3000).click()
    await page.waitForFunction(
      (v) => JSON.stringify(window.canvasPageHarness.viewport()) === JSON.stringify(v),
      { timeout: 3000 },
      original,
    )
    expect(await page.$('[data-testid=mount-compare-overlay]')).toBeNull()
    await snap('back')
    await page.click('[aria-label="Close request"]')
    if (width === 1440) {
      await page.evaluate(() => window.canvasPageHarness.patchFrame('pay', { html: '<h1>B3</h1>', updatedAt: 4 }))
      await page.locator('::-p-text(View change)').setTimeout(3000).click()
      await page.waitForSelector('img[alt="Before"]', { timeout: 3000 })
      await snap('reopened')
      expect(await page.$eval('img[alt="After"]', (el) => el.getAttribute('src'))).toBe(
        'data:image/png;base64,' + (answers[url] as { after: { png: string } }).after.png,
      )
    }
  },
  20000,
)

it.each(['stay', 'pan away', 'switch pages', 'retry from Activity', 'close early'])(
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
    if (mode === 'close early') await page.click('[aria-label="Close request"]')
    const saved = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/cards/ask/pictures'), {
      timeout: 10000,
    })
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
    const pair = JSON.parse((await saved).postData()!)
    expect(pair.after.png).toBeTruthy()
    expect(pair.before.png).not.toBe(pair.after.png)
    if (mode === 'close early') {
      expect(await page.$('[aria-label="Close request"]')).toBeNull()
      return
    }
    await page.waitForSelector('img[alt="After"]', { timeout: 6000 })
    expect(await page.$eval('img[alt="After"]', (el) => el.getAttribute('src'))).not.toBe(
      await page.$eval('img[alt="Before"]', (el) => el.getAttribute('src')),
    )
    if (mode === 'pan away') expect((await page.evaluate(() => window.canvasPageHarness.viewport())).zoom).toBe(0.05)
  },
  20000,
)

it('double-clicks the intended text when the Ask row opens with docked panels', async () => {
  const page = await pages.open()
  await page.setViewport({ width: 1280, height: 900 })
  await prepareCanvasPage(page)
  await page.goto(fixtureUrl('canvasPage.html'))
  await page.evaluate(() => localStorage.setItem('doop:panel-layout', 'docked'))
  const frame = {
    ...canvasFrame({ id: 'copy', name: 'Copy', x: 0, y: 0, width: 320, height: 360 }),
    html: '<body style="margin:0;font:24px/52px sans-serif"><p id="alpha" style="margin:0">Alpha line</p><p id="bravo" style="margin:0">Bravo line</p></body>',
  }
  await showCanvasPage(page, [frame])
  await page.evaluate(() => window.canvasPageHarness.connect())
  await page.waitForFunction(() => window.canvasPageHarness.viewport().x !== 0)
  await page.evaluate(() => {
    window.canvasPageHarness.setViewport(170, 180, 1)
  })
  await page.waitForFunction(
    () => document.querySelector('[data-frame-surface]')?.getBoundingClientRect().width === 320,
  )
  const iframe = await page.waitForSelector('iframe[title="Copy"]', { visible: true })
  const doc = (await iframe!.contentFrame())!
  const bravo = await doc.waitForSelector('#bravo', { visible: true })
  const before = (await iframe!.boundingBox())!
  const line = (await bravo!.boundingBox())!
  const x = line.x + 35
  const y = line.y + line.height / 2

  await page.mouse.click(x, y)
  const field = 'textarea[placeholder="Ask for a change"]'
  await page.waitForSelector(field, { visible: true })
  expect.soft((await iframe!.boundingBox())!.y).toBeCloseTo(before.y)
  // The second press lands at the same screen coordinates as the first.
  const session = await page.createCDPSession()
  const secondPress = { x, y, button: 'left' as const, clickCount: 2 }
  await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...secondPress })
  await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...secondPress })
  await session.detach()
  const editing = await doc.waitForSelector('[contenteditable="true"]', { visible: true, timeout: 3000 })
  if (process.env.ASK_PROOF) await page.screenshot({ path: `${process.env.ASK_PROOF}/docked-edit-1280.png` })
  await page.evaluate(() => localStorage.removeItem('doop:panel-layout'))
  expect(await editing!.evaluate((el) => el.textContent)).toBe('Bravo line')
})

async function openDockedTopStrip(width: number, rulers: boolean) {
  const page = await pages.open()
  await page.setViewport({ width, height: 900 })
  await prepareCanvasPage(page)
  await page.goto(fixtureUrl('canvasPage.html'))
  await page.evaluate((enabled) => {
    localStorage.setItem('doop:panel-layout', 'docked')
    localStorage.setItem('doop:rulers', enabled ? '1' : '0')
  }, rulers)
  await showCanvasPage(page, [
    {
      ...canvasFrame({ id: 'strip', name: 'Top strip', x: 0, y: 0, width: 320, height: 360 }),
      html: '<body style="margin:0;font:18px/28px sans-serif"><p id="strip" style="margin:0">Top strip text</p></body>',
    },
  ])
  await page.evaluate(() => window.canvasPageHarness.connect())
  await page.waitForFunction(() => window.canvasPageHarness.viewport().x !== 0)
  if (rulers) await page.waitForSelector('[data-ruler="top"]')
  await page.$eval('.stage', (stage) => {
    const inset = stage.querySelector('[data-ruler="top"]')?.getBoundingClientRect().height ?? 0
    window.canvasPageHarness.setViewport(72, inset + 8, 1)
  })
  const iframe = (await page.waitForSelector('iframe[title="Top strip"]', { visible: true }))!
  const doc = (await iframe.contentFrame())!
  const strip = (await doc.waitForSelector('#strip', { visible: true }))!
  await page.waitForFunction(() => {
    const stage = document.querySelector('.stage')!.getBoundingClientRect()
    const frame = document.querySelector('iframe[title="Top strip"]')!.getBoundingClientRect()
    return Math.abs(frame.left - (stage.left + 72)) < 1
  })
  return { page, iframe, doc, strip }
}

it.each([1023, 1280])('keeps the top ruler draggable with Ask open at %i px', async (width) => {
  const { page } = await openDockedTopStrip(width, true)
  await page.evaluate(() =>
    window.canvasPageHarness.pick({
      frameId: 'strip',
      selector: 'body > p',
    }),
  )
  await page.waitForSelector('[data-ask-row]', { visible: true })
  const ruler = '[data-ruler="top"]'
  const point = await page.$eval(ruler, (el) => {
    const rect = el.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })
  expect
    .soft(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-ruler'), point))
    .toBe('top')
  if (process.env.ASK_PROOF) {
    await page.screenshot({ path: `${process.env.ASK_PROOF}/docked-rulers-${width}.png` })
  }
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(point.x, point.y + 130, { steps: 6 })
  await page.mouse.up()
  await page.waitForSelector('[data-guide][data-axis="h"]', { timeout: 3000 })
})

it.each([
  [1023, true],
  [1023, false],
  [1280, true],
  [1280, false],
] as const)('double-clicks top-strip text at %i px with rulers %s', async (width, rulers) => {
  const { page, iframe, doc, strip } = await openDockedTopStrip(width, rulers)
  const before = (await iframe.boundingBox())!
  const line = (await strip.boundingBox())!
  const x = line.x + 45
  const y = line.y + line.height / 2
  await page.mouse.click(x, y)
  await page.waitForSelector('[data-ask-row]', { visible: true })
  const after = (await iframe.boundingBox())!
  expect.soft(after.x).toBeCloseTo(before.x)
  expect.soft(after.y).toBeCloseTo(before.y)
  const session = await page.createCDPSession()
  const secondPress = { x, y, button: 'left' as const, clickCount: 2 }
  await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...secondPress })
  await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...secondPress })
  await session.detach()
  const editing = await doc.waitForSelector('[contenteditable="true"]', { visible: true, timeout: 3000 })
  expect(await editing!.evaluate((el) => el.textContent)).toBe('Top strip text')
})
