import { describe, expect, it } from 'vitest'
import { mountMarkerHtml } from '../shared/mountApps'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

const build = '/api/mounts/apps/sa004/main/'
const mount = `<!doctype html><body><script>
  const params = new URLSearchParams(location.search)
  const [, locale = 'en'] = (params.get('view') || '').split('.')
  const screen = params.get('screen')
  const protocol = 'doop-mount/v1'
  document.body.textContent = [screen, locale, innerWidth].join(':')
  const bounds = { x: 311, y: 100, width: 35, height: 30 }
  const node = { id: 'cta', name: 'Button', kind: 'button', bounds, sourceRef: 'Home.kt:12' }
  const box = document.createElement('div')
  box.style.cssText = 'position:absolute;left:311px;top:100px;width:35px;height:30px;background:red'
  document.body.append(box)
  const post = (message) => parent.postMessage({ protocol, ...message }, '*')
  const ready = () => post({ type: 'mount:ready', screen })
  addEventListener('message', ({ data }) => {
    if (data?.protocol !== protocol) return
    if (data.type === 'host:init') ready()
    if (data.type === 'host:requestTree') post({ type: 'mount:tree', revision: 1, nodes: [node] })
    if (data.type === 'host:hitTest' && data.mode === 'hover') {
      const inside = data.x >= 311 && data.x < 346 && data.y >= 100 && data.y < 130
      post({ type: 'mount:hover', nodeId: inside ? 'cta' : null, bounds: inside ? bounds : null })
    }
    if (data.type === 'host:snapshot') {
      const canvas = document.createElement('canvas')
      parent.postMessage({ protocol, type: 'mount:snapshot', reqId: data.reqId, png: canvas.toDataURL(), width: canvas.width, height: canvas.height }, '*')
    }
  })
  ready()
</script></body>`

describe.skipIf(!findBrowserPath())('shared mounted page views', () => {
  const pages = pagePerTest()

  const home = {
    ...canvasFrame({ id: 'Home', name: 'Home', x: 0, y: 0, width: 360, height: 600 }),
    html: mountMarkerHtml(`${build}?screen=Home`),
  }

  it('marks a size missing if it cannot render the current language', async () => {
    const page = await pages.open()
    await prepareCanvasPage(
      page,
      { [build + 'meta.json']: { views: ['411.de', '411.en', '320.en'] } },
      { [build]: mount },
    )
    await showCanvasPage(page, [home], '?view=411.de')
    await page.locator('::-p-aria(Preview variants)').click()
    const row = await page.waitForSelector('::-p-text(Small phone 320)')
    expect(await row!.evaluate((el) => el.closest('[role="menuitem"]')?.getAttribute('aria-disabled'))).toBe('true')
    expect(await row!.evaluate((el) => el.closest('[role="menuitem"]')?.textContent)).toContain('Missing')
    expect(new URL(page.url()).searchParams.get('view')).toBe('411.de')
  })

  it('aligns the hover and selection overlays with a wider mount', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(page, { [build + 'meta.json']: { views: ['411.en'] } }, { [build]: mount })
    await showCanvasPage(page, [home], '?view=411.en')
    await page.waitForFunction(() => window.canvasPageHarness.mountNodes('Home').length > 0)
    await page.evaluate(() => window.canvasPageHarness.setViewport(260, 120, 1))
    const surface = await page.waitForSelector('[data-mount-surface="Home"]')
    const bounds = (await surface!.boundingBox())!
    const x = bounds.x + (325 * 360) / 411
    const y = bounds.y + (110 * 360) / 411
    await page.mouse.move(x, y)
    const hover = await page.waitForSelector('[data-testid="mount-hover-outline"]')
    expect((await hover!.boundingBox())!.x - bounds.x).toBeCloseTo((311 * 360) / 411, 0)
    await page.mouse.click(x, y)
    const selected = await page.waitForSelector('[data-testid="mount-selection-box"][data-node-id="cta"]')
    expect((await selected!.boundingBox())!.x - bounds.x).toBeCloseTo((311 * 360) / 411, 0)
  })

  it.each([1440, 390])('copies and opens the selected size and language at %d px', async (width) => {
    const page = await pages.open()
    await page.setViewport({ width, height: 844 })
    let copied = ''
    await page.exposeFunction('recordPageLink', (url: string) => {
      copied = url
    })
    await page.evaluateOnNewDocument(() => {
      const host = window as unknown as Window & { recordPageLink: (url: string) => Promise<void> }
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: host.recordPageLink } })
    })
    await prepareCanvasPage(
      page,
      { [build + 'meta.json']: { views: ['411.en', '320.en', '320.fr'] } },
      { [build]: mount },
    )
    const frames = ['Home', 'Settings'].map((name, i) => ({
      ...canvasFrame({ id: name, name, x: i * 440, y: 0, width: 411, height: 600 }),
      html: mountMarkerHtml(`${build}?screen=${name}`),
    }))
    await showCanvasPage(page, frames)
    if (width === 390) await page.keyboard.press('Escape')

    const menu = page.locator('::-p-aria(Preview variants)')
    await menu.click()
    const targets = await page.$$eval(
      '[aria-label="Preview variants"], [role="menuitem"]:not([data-disabled])',
      (rows) =>
        rows.map((row) => {
          const { offsetWidth, offsetHeight } = row as HTMLElement
          return Math.min(offsetWidth, offsetHeight)
        }),
    )
    expect(targets.length).toBeGreaterThan(1)
    expect(Math.min(...targets)).toBeGreaterThanOrEqual(44)
    await page.locator('::-p-aria(Small phone 320)').click()
    await menu.click()
    await page.locator('::-p-aria(French)').click()
    expect(new URL(page.url()).searchParams.get('view')).toBe('320.fr')

    const checkScreens = async (locale: string, screenWidth: number) => {
      for (const { name } of frames) {
        const iframe = await page.waitForSelector(`iframe[data-mount-frame="${name}"]`)
        const preview = await iframe!.contentFrame()
        await preview!.waitForFunction(
          (text) => document.body?.textContent === text,
          {},
          `${name}:${locale}:${screenWidth}`,
        )
      }
    }
    await checkScreens('fr', 320)
    if (width === 390) {
      await page.locator('::-p-aria(Canvas actions)').click()
      await page.locator('::-p-aria(Layers)').click()
      await page.waitForSelector('[data-slot="sheet-overlay"]', { hidden: true })
    }
    const currentPage = await page.waitForSelector('[data-page-id] [aria-current="page"]')
    await currentPage!.click({ button: 'right' })
    await page.locator('::-p-aria(Copy link to page)').click()
    expect(new URL(copied).searchParams.get('view')).toBe('320.fr')

    await showCanvasPage(page, frames, new URL(copied).search)
    await checkScreens('fr', 320)
    expect(await page.evaluate(() => window.canvasPageHarness.frames())).toEqual([
      { id: 'Home', width: 411, x: 0 },
      { id: 'Settings', width: 411, x: 440 },
    ])
    await showCanvasPage(page, frames, '?view=320.de')
    await page.waitForFunction(() => document.querySelectorAll('[data-mount-view-missing="320.de"]').length === 2)
    expect(await page.$$('iframe[data-mount-frame]')).toHaveLength(0)
  })

  it('opens the recorded preview variant from a comment', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(
      page,
      { [build + 'meta.json']: { views: ['411.en', '320.fr'] }, '/api/canvases/c/people': [] },
      { [build]: mount },
    )
    await showCanvasPage(page, [home], '?view=411.en', {}, [
      {
        id: 'note',
        canvasId: 'c',
        frameId: 'Home',
        x: 160,
        y: 150,
        snippet: '',
        from: 'Reviewer',
        text: 'Check the compact header',
        at: 1,
        mountView: '320.fr',
        mountSource: { app: 'sa004', branch: 'main' },
      },
    ])
    await page.waitForSelector('iframe[data-mount-frame="Home"]')
    await page.locator('[role="tab"][data-slot="panel-icon-tab"][title^="Comments"]').click()
    const label = 'button[aria-label="Open Small phone 320 · French"]'
    const button = await page.waitForSelector(`[role="tabpanel"] ${label}`)
    expect(await button!.evaluate((el) => el.textContent)).toBe('SA004 / main · Small phone 320 · French')
    await page.locator(`[role="tabpanel"] ${label}`).click()
    expect(new URL(page.url()).searchParams.get('view')).toBe('320.fr')
    await page.waitForSelector('iframe[data-mount-frame="Home"][src*="view=320.fr"]')
    const threadLabel = await page.waitForSelector(`[data-comment-popover] ${label}`)
    expect(await threadLabel!.evaluate((el) => el.textContent)).toBe('SA004 / main · Small phone 320 · French')
  })
})
