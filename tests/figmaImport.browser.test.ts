import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('Figma toolbar', { timeout: 30_000 }, () => {
  const pages = pagePerTest()

  it('opens the inline panel on the new canvas route from Home', async () => {
    const page = await pages.open()
    await page.evaluateOnNewDocument(() => localStorage.setItem('doop:onboarding', '{"dismissed":true}'))
    await prepareCanvasPage(page, { '/api/canvases/c/figma/jobs': null })
    await showCanvasPage(
      page,
      [canvasFrame({ id: 'fixture', name: 'Fixture', x: 0, y: 0, width: 320, height: 480 })],
      '?import=figma',
    )
    await page.waitForSelector('[data-figma-import]', { visible: true, timeout: 5000 })
    expect(await page.$('[role="dialog"]')).toBeNull()
    expect(new URL(page.url()).searchParams.has('import')).toBe(false)
  })

  it.each([0, 26])('reports an empty Figma frame list with %i skipped', async (skipped) => {
    const page = await pages.open()
    const job = {
      id: 'empty-import',
      state: 'done',
      total: skipped,
      frames: Array.from({ length: skipped }, (_, i) => ({
        figmaId: `1:${i}`,
        name: `Existing frame ${i}`,
        state: 'existing',
      })),
      retryAt: null,
      error: null,
      recovery: null,
    }
    let submitted = false
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path === '/api/canvases/c/figma' && request.method() === 'POST') submitted = true
      else if (path !== '/api/canvases/c/figma/jobs') return
      void request.respond({
        contentType: 'application/json',
        body: JSON.stringify(submitted ? job : null),
      })
    })
    await prepareCanvasPage(page)
    await showCanvasPage(
      page,
      [canvasFrame({ id: 'fixture', name: 'Fixture', x: 0, y: 0, width: 320, height: 480 })],
      '?import=figma',
    )
    const panel = '[data-figma-import]'
    await page.locator(`${panel} input`).fill('https://www.figma.com/design/NeutralFixture/Demo')
    await page.locator(`${panel} button[type="submit"]`).click()
    await page.waitForFunction(
      (message) => document.querySelector('[data-figma-job] [role="status"]')?.textContent === message,
      { timeout: 3000 },
      skipped ? 'All frames are already imported. Skipped 26.' : 'No importable frames found. Skipped 0.',
    )
  })

  it.each([
    { width: 390, recovery: 'offline', title: 'Offline' },
    { width: 1440, recovery: 'reconnect', title: 'Reconnect Figma' },
    { width: 390, recovery: 'access_denied', title: 'Access denied' },
  ])('keeps $title docked and reopens that attempt', async ({ width, recovery, title }) => {
    const page = await pages.open()
    await page.evaluateOnNewDocument(() => localStorage.setItem('doop:onboarding', '{"dismissed":true}'))
    await page.setViewport({ width, height: 820 })
    let attempts = 0
    page.on('request', (request) => {
      if (new URL(request.url()).pathname !== '/api/canvases/c/figma') return
      attempts++
      void request.respond({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Sample recovery instructions.', recovery }),
      })
    })
    await prepareCanvasPage(page, { '/api/canvases/c/figma/jobs': null })
    await showCanvasPage(
      page,
      [canvasFrame({ id: 'fixture', name: 'Fixture', x: 0, y: 0, width: 320, height: 480 })],
      '?import=figma',
    )
    if (recovery === 'offline') {
      await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { value: false }))
    }
    const link = 'https://www.figma.com/design/NeutralFixture/Demo'
    const panel = '[data-figma-import]'
    const strip = '[data-figma-job]'
    await page.locator(`${panel} input`).fill(link)
    await page.locator(`${panel} button[type="submit"]`).click()
    await page.waitForFunction(
      (title) => document.querySelector('[data-figma-job] [role="status"]')?.textContent === title,
      {},
      title,
    )
    await page.locator(`${panel} button ::-p-text(Close)`).click()
    await page.waitForSelector(panel, { hidden: true })
    expect(await page.$eval(`${strip} [role="status"]`, (node) => node.textContent)).toBe(title)
    await page.locator(`${strip} button`).click()
    await page.waitForSelector(panel, { visible: true })
    expect(await page.$eval(`${panel} input`, (node) => node.value)).toBe(link)
    expect(attempts).toBe(recovery === 'offline' ? 0 : 1)
  })

  for (const width of [1440, 390]) {
    it(`restores a finished Figma import after reload at ${width}px`, async () => {
      const page = await pages.open()
      await page.setViewport({ width, height: 820 })
      await page.evaluateOnNewDocument(() => localStorage.setItem('doop:onboarding', '{"dismissed":true}'))
      const bodies: Record<string, unknown>[] = []
      let receipt: object | null = null
      page.on('request', (request) => {
        const path = new URL(request.url()).pathname
        if (path === '/api/canvases/c/figma') {
          bodies.push(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>)
          receipt = {
            id: 'job',
            state: 'done',
            total: 1,
            url: bodies[0]?.url,
            frames: [{ figmaId: '1:2', state: 'imported', name: 'Example screen' }],
          }
        } else if (path !== '/api/canvases/c/figma/jobs') return
        void request.respond({ contentType: 'application/json', body: JSON.stringify(receipt) })
      })
      await prepareCanvasPage(page)
      await showCanvasPage(page, [
        {
          ...canvasFrame({ id: 'fixture', name: 'Fixture', x: 0, y: 0, width: 320, height: 480 }),
          html: '<main style="padding:24px"><h1>Canvas fixture</h1><p>Existing editable frame</p></main>',
        },
      ])
      const link = 'https://www.figma.com/design/NeutralFixture/Demo'
      const bar = '[data-slot="top-bar"]'
      const figma = '[data-figma-import]'
      expect(
        await page.$eval(bar, (element) =>
          [...element.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Figma'),
        ),
      ).toBe(false)
      if (width === 390) await page.locator(`${bar} button[aria-label="Canvas actions"]`).click()
      const trigger = await page.waitForFunction(() =>
        [...document.querySelectorAll('button')].find(
          (button) => button.getBoundingClientRect().width && button.textContent?.trim() === 'Import',
        ),
      )
      const button = await trigger.asElement()?.toElement('button')
      expect(button).toBeDefined()
      await button?.click()
      if (width === 1440) {
        await page.locator('[role="dialog"] button ::-p-text(Website)').click()
        await page.waitForSelector('#import-url', { visible: true })
        await page.locator('[role="dialog"] button ::-p-text(Back)').click()
      }
      await page.locator('[role="dialog"] button ::-p-text(Figma)').click()
      await page.waitForSelector(`${bar} ${figma}`, { visible: true })
      await page.waitForSelector('[role="dialog"]', { hidden: true })
      await page.locator(`${figma} input`).fill(link)
      await page.locator(`${figma} button[type="submit"]`).click()
      await page.waitForFunction(() =>
        document.querySelector('[data-figma-job] [role="status"]')?.textContent?.includes('1 of 1 imported'),
      )
      expect(bodies[0]).toMatchObject({ url: link })
      await page.reload()
      await page.waitForFunction(() =>
        document.querySelector('[data-figma-job] [role="status"]')?.textContent?.includes('1 of 1 imported'),
      )
      await page.locator('[data-figma-job] button').click()
      await page.locator(`${figma} button ::-p-text(Close)`).click()
      await page.waitForSelector(figma, { hidden: true })
      await page.locator('[data-figma-job] button').click()
      await page.waitForSelector(figma, { visible: true })
      expect(bodies).toHaveLength(1)
    })
  }
})
