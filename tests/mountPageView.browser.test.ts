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
  const ready = () => parent.postMessage({ protocol, type: 'mount:ready', screen }, '*')
  addEventListener('message', ({ data }) => {
    if (data?.protocol !== protocol) return
    if (data.type === 'host:init') ready()
    if (data.type === 'host:snapshot') {
      const canvas = document.createElement('canvas')
      parent.postMessage({ protocol, type: 'mount:snapshot', reqId: data.reqId, png: canvas.toDataURL(), width: canvas.width, height: canvas.height }, '*')
    }
  })
  ready()
</script></body>`

describe.skipIf(!findBrowserPath())('shared mounted page views', () => {
  const pages = pagePerTest()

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
})
