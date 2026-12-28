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
    /* the comment composer reads these as lists */
    await prepareCanvasPage(page, { '/api/canvases/c/people': [], '/api/canvases/c/skills': { skills: [] } })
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

  const zoomTo = (zoom: number) => page.evaluate((z) => window.canvasPageHarness.setViewport(400, 400, z), zoom)

  it('counts the links of a screen too small to read them', async () => {
    await zoomTo(0.16)
    await page.waitForSelector('[data-nav-count]')
    expect(await count('[data-nav-chip]')).toBe(0)
    expect(await page.$eval('[data-nav-count]', (el) => el.textContent)).toBe('→ 1')
    /* screen-sized, not frame-sized */
    expect(await page.$eval('[data-nav-count]', (el) => el.getBoundingClientRect().height)).toBeGreaterThan(14)
    if (process.env.SCREEN_NAV_SHOT) await page.screenshot({ path: `${process.env.SCREEN_NAV_SHOT}-far.png` })
  })

  it('keeps counts inside screens narrower than them and off the title below', async () => {
    const below = screen('mine', 'My space', 0, 1200, { group: 'Browse and create', links: [{ to: 'home' }] })
    await showCanvasPage(page, [...frames, below])
    await zoomTo(0.09)
    await page.waitForFunction(() => document.querySelectorAll('[data-nav-group]').length === 2)
    await page.waitForSelector('[data-nav-count]')
    const rects = (selector: string) =>
      page.$$eval(selector, (els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))
    const [counts, titles, screens] = await Promise.all(
      ['[data-nav-count]', '[data-nav-group]', '[data-frame-surface]'].map(rects),
    )
    const meets = (a: DOMRect, b: DOMRect) => a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom
    expect(counts!.filter((c) => titles!.some((t) => meets(c, t)))).toEqual([])
    const inside = (c: DOMRect) =>
      screens!.some((s) => c.x >= s.x && c.right <= s.right && c.y >= s.y && c.bottom <= s.bottom)
    expect(counts!.filter((c) => !inside(c))).toEqual([])
  })

  it('gives every node a line that shows beside it at the opening zoom', async () => {
    const asks = (to: string, main: boolean) => ({
      links: [],
      choices: [{ question: 'Ready?', options: [{ to, main }] }],
    })
    await showCanvasPage(page, [
      screen('up', 'Up', 0, 0, asks('down', true)),
      screen('down', 'Down', 0, 1200, asks('up', false)),
      screen('near', 'Near', 480, 1200, asks('down', true)),
    ])
    await zoomTo(0.116)
    await page.waitForFunction(() => document.querySelectorAll('[data-nav-node]').length === 3)
    const bare = await page.$$eval('[data-nav-node]', (nodes) => {
      const lines = [...document.querySelectorAll<SVGGeometryElement>('[data-nav-stem], [data-nav-main] path')]
      return nodes.filter((node) => {
        const box = node.getBoundingClientRect()
        const gap = (p: DOMPoint) =>
          Math.hypot(Math.max(box.left - p.x, 0, p.x - box.right), Math.max(box.top - p.y, 0, p.y - box.bottom))
        return !lines.some((line) => {
          const gaps = Array.from({ length: 41 }, (_, i) =>
            gap(line.getPointAtLength((line.getTotalLength() * i) / 40).matrixTransform(line.getScreenCTM()!)),
          )
          return gaps.includes(0) && Math.max(...gaps) >= 4
        })
      }).length
    })
    expect(bare).toBe(0)
  })

  it.each([0.5, 1])('keeps chips clear of a node on a stem inside the same screen at zoom %s', async (zoom) => {
    const links = ['one', 'two', 'three'].map((label) => ({ to: 'other', label: `Tap the ${label} item` }))
    await showCanvasPage(page, [
      screen('busy', 'Busy', 0, 0, { links, choices: [{ question: 'Job failed?', options: [{ to: 'other' }] }] }),
      screen('other', 'Other', 1200, 0, { links: [] }),
    ])
    await zoomTo(zoom)
    await page.waitForFunction(() => document.querySelectorAll('[data-nav-chip]').length === 3)
    const covered = await page.evaluate(() => {
      const node = document.querySelector('[data-nav-node]')!.getBoundingClientRect()
      return [...document.querySelectorAll('[data-nav-chip]')].filter((chip) => {
        const c = chip.getBoundingClientRect()
        return node.x < c.right && c.x < node.right && node.y < c.bottom && c.y < node.bottom
      }).length
    })
    expect(covered).toBe(0)
  })

  it('keeps a group title readable on a dark page', async () => {
    await showCanvasPage(page, frames, '', { pages: [{ id: 'c:page1', name: 'Map', background: '#17171b' }] })
    await page.waitForFunction(() => {
      const title = document.querySelector('[data-nav-group]')
      return !!title && getComputedStyle(title).color === 'rgb(255, 255, 255)'
    })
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

  const centre = (selector: string) =>
    page.$eval(selector, (el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x: x + width / 2, y: y + height / 2 }
    })
  const viewport = () => page.evaluate(() => window.canvasPageHarness.viewport())
  const drag = async (selector: string, button: 'left' | 'middle' = 'left') => {
    const from = await centre(selector)
    const before = await viewport()
    await page.mouse.move(from.x, from.y)
    await page.mouse.down({ button })
    await page.mouse.move(from.x + 90, from.y, { steps: 5 })
    await page.mouse.up({ button })
    return (await viewport()).x - before.x
  }

  it.each(['[data-nav-chip]', '[data-nav-node]'])('leaves a Comment click on %s to the canvas', async (control) => {
    await page.keyboard.press('c')
    const at = await centre(control)
    const before = await viewport()
    await page.mouse.click(at.x, at.y)
    await page.waitForSelector('textarea[placeholder^="Leave a comment"]')
    expect(await viewport()).toEqual(before)
  })

  it.each(['[data-nav-chip]', '[data-nav-node]'])('pans from %s with Hand, Space and middle drag', async (control) => {
    expect(await drag(control, 'middle')).toBeCloseTo(90)
    await page.keyboard.down('Space')
    expect(await drag(control)).toBeCloseTo(90)
    await page.keyboard.up('Space')
    await page.keyboard.press('h')
    expect(await drag(control)).toBeCloseTo(90)
  })

  it('still navigates on a Select click of a chip', async () => {
    const before = await viewport()
    await page.click('[data-nav-chip]')
    await page.waitForFunction((x) => Math.abs(window.canvasPageHarness.viewport().x - x) > 50, {}, before.x)
  })
})
