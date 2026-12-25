import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

/* a page of mounted screens draws its navigation over the canvas */
describe.skipIf(!findBrowserPath())('screen navigation overlay', () => {
  const pages = pagePerTest()
  let page: Page

  const screen = (id: string, name: string, x: number, y: number, nav: object) => ({
    ...canvasFrame({
      id,
      name,
      x,
      y,
      width: 390,
      height: 844,
    }),
    html: `<body style="margin:0;background:#dbe7ff;font:40px sans-serif;padding:24px">${name}<script type="application/json" data-doop-nav>${JSON.stringify(nav)}</script></body>`,
  })
  const frames = [
    screen('home', 'Home', 0, 0, {
      group: 'Face swap',
      links: [{ to: 'pick', label: 'Upload', main: true }],
    }),
    screen('pick', 'Pick a face', 480, 0, {
      group: 'Face swap',
      links: [{ to: 'home', label: 'Back' }],
      choices: [
        {
          question: 'Face found?',
          options: [
            { to: 'result', label: 'Yes', main: true },
            { to: 'home', label: 'No' },
          ],
        },
      ],
    }),
    screen('result', 'Result', 960, 0, { group: 'Face swap', links: [] }),
  ]

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1600, height: 1000 })
    await prepareCanvasPage(page)
    await page.goto(fixtureUrl('canvasPage.html'))
    await showCanvasPage(page, frames)
    await page.waitForSelector('[data-nav-main] path')
  })

  const count = (selector: string) => page.$$eval(selector, (els) => els.length)

  it('shows the main path, the group title, a chip and a node, and adds no frame', async () => {
    expect(await count('[data-nav-main] path')).toBe(2)
    expect(await count('[data-nav-chip]')).toBe(1)
    expect(await count('[data-nav-node]')).toBe(1)
    expect(await page.$eval('[data-nav-group]', (el) => el.textContent)).toBe('Face swap')
    expect(await count('[data-frame-surface]')).toBe(3)
    if (process.env.SCREEN_NAV_SHOT) await page.screenshot({ path: `${process.env.SCREEN_NAV_SHOT}-rest.png` })
  })

  it('shows every link of a hovered screen', async () => {
    const box = (await page.$$eval('[data-frame-surface]', (els) =>
      els[1]!.getBoundingClientRect().toJSON(),
    )) as DOMRect
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3)
    await page.waitForFunction(() => document.querySelectorAll('[data-nav-focus] path').length === 4)
    if (process.env.SCREEN_NAV_SHOT) await page.screenshot({ path: `${process.env.SCREEN_NAV_SHOT}-hover.png` })
  })

  it('opens a node and pans to the screen chosen', async () => {
    await page.click('[data-nav-node]')
    await page.waitForSelector('[data-nav-option]')
    if (process.env.SCREEN_NAV_SHOT) await page.screenshot({ path: `${process.env.SCREEN_NAV_SHOT}-node.png` })
    const before = await page.$eval('[data-nav-group]', (el) => el.getBoundingClientRect().x)
    await page.click('[data-nav-option]')
    await page.waitForFunction(
      (x) => Math.abs(document.querySelector('[data-nav-group]')!.getBoundingClientRect().x - x) > 50,
      {},
      before,
    )
    expect(await count('[data-nav-option]')).toBe(0)
  })
})
