import { beforeEach, describe, expect, it } from 'vitest'
import type { Frame as PuppeteerFrame, Page } from 'puppeteer-core'
import sharp from 'sharp'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, frameBarrier, nextFrames, pagePerTest } from './browser'
import type { Canvas, ElementComment, Frame } from '../shared/types'

type Message = { type?: string; interaction?: { action?: string; target?: string } }
/* what tests/fixtures/prototype.html puts on window */
type Fixture = {
  messages: Message[]
  fixtureReady: boolean
  playerClosed: boolean
  seed: (canvas: Canvas) => void
  seedComments: (comments: ElementComment[]) => void
  play: (frameId: string) => void
  playSynced: (frameId: string) => void
  playScreenFlow: (frameId: string) => void
  editFrame: (id: string, html: string) => void
  addRawFrame: () => void
  mountStage: (prototypeMode: boolean) => void
  selectFrame: (id: string | null) => void
  pickElement: (el: { frameId: string; selector: string } | null) => void
  setViewport: (viewport: { x: number; y: number; zoom: number }) => void
}

const doc = (body: string) =>
  `<!doctype html><html><head><style>*{margin:0}button{display:block;width:160px;height:60px}</style></head><body>${body}</body></html>`

const frame = (id: string, body: string, x = 0): Frame => ({
  id,
  canvasId: 'c',
  pageId: 'p',
  name: id.toUpperCase(),
  x,
  y: 0,
  width: 400,
  height: 300,
  html: doc(body),
  createdAt: 0,
  updatedAt: 1,
  updatedBy: 'Test',
})

const CANVAS: Canvas = {
  id: 'c',
  name: 'Prototype',
  pages: [{ id: 'p', name: 'Flow' }],
  frames: [
    frame(
      'home',
      `<button id="go" data-doop-on="click" data-doop-action="navigate:detail" data-doop-transition="push-left" data-doop-duration="120">Open</button>
       <button id="help" data-doop-on="click" data-doop-action="overlay:menu">Help</button>
       <p id="blank" style="height:100px">Nothing here</p>`,
    ),
    frame('detail', `<button id="back" data-doop-on="click" data-doop-action="back">Back</button>`, 500),
    frame('menu', `<button id="close" data-doop-on="click" data-doop-action="close-overlay">Close</button>`, 1000),
  ],
  createdAt: 0,
  updatedAt: 0,
}

/* the review-fix regressions: repeated screens in the browser history, press
   releases, press scrolls, overlay-first Escape and live delay edits */
const FLOW: Canvas = {
  ...CANVAS,
  frames: [
    frame(
      'home',
      `<button id="go" data-doop-on="click" data-doop-action="navigate:detail">Open</button>
       <button id="hold" data-doop-on="press" data-doop-action="navigate:detail" data-doop-transition="dissolve" data-doop-duration="3000">Hold</button>
       <button id="help" data-doop-on="click" data-doop-action="overlay:menu">Help</button>
 <button id="peek" data-doop-on="press" data-doop-action="overlay:menu">Peek</button>
       <button id="jump" data-doop-on="press" data-doop-action="scroll-to:#end" data-doop-transition="instant">Jump</button>
       <div style="height:2000px"></div><p id="end">End</p>`,
    ),
    frame(
      'detail',
      `<button id="again" data-doop-on="click" data-doop-action="navigate:home">Home again</button>`,
      500,
    ),
    frame(
      'menu',
      `<button id="close" data-doop-on="click" data-doop-action="close-overlay">Close</button>
       <div data-doop-on="key:Escape" data-doop-action="navigate:detail"></div>
       <div data-doop-on="key:Enter" data-doop-action="navigate:gone"></div>`,
      1000,
    ),
  ],
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/* The first load transforms the app through a cold Vite dev server, which can
   take longer than the default test timeout on CI. */
/* the player's control bar above the screens, in px */
const BAR = 40
/* the pager's strip under them, on a page with frames to step to */
const PAGER = 56

describe.skipIf(!findBrowserPath())('prototype player', { timeout: 30_000 }, () => {
  const pages = pagePerTest()
  let page: Page

  beforeEach(async () => {
    page = await pages.open()
    await page.setViewport({ width: 1000, height: 700 })
    await page.goto(fixtureUrl('prototype.html'))
    await page.waitForFunction(() => (window as unknown as Fixture).fixtureReady)
  })

  async function screen(frameId: string): Promise<PuppeteerFrame> {
    /* the iframe is in the page before its document is: wait for a live one */
    for (let attempt = 0; attempt < 40; attempt++) {
      const handle = await page.waitForSelector(`iframe[data-doop-proto-frame="${frameId}"]`)
      const content = await handle?.contentFrame()
      if (content && !content.detached && (await content.$('button').catch(() => null))) return content
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`screen ${frameId} never rendered`)
  }

  async function current() {
    return page.$eval('[data-proto-current]', (el) => el.textContent)
  }

  /* a trigger is live once the player has switched the frame's runtime on,
     a moment after the HTML lands — retry the click until it takes. The
     click is dispatched in the frame: the player scales its iframes, which
     puppeteer's point clicks do not map through */
  async function clickUntil(frame: PuppeteerFrame, selector: string, done: () => Promise<boolean>) {
    for (let attempt = 0; attempt < 20; attempt++) {
      await frame.$eval(selector, (el) => (el as HTMLElement).click())
      for (let wait = 0; wait < 5; wait++) {
        if (await done()) return
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
    throw new Error(`clicking ${selector} never took effect`)
  }

  it('navigates on click, goes back, and opens and closes an overlay', async () => {
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), CANVAS)
    await page.evaluate(() => (window as unknown as Fixture).play('home'))
    const home = await screen('home')
    expect(await current()).toBe('HOME')

    await clickUntil(home, '#go', async () => (await current()) === 'DETAIL')
    const detail = await screen('detail')
    /* the push transition settles and the outgoing screen unmounts */
    await page.waitForFunction(() => !document.querySelector('iframe[data-doop-proto-frame="home"]'))
    expect(await page.$$('iframe[data-doop-proto-frame]')).toHaveLength(1)

    await clickUntil(detail, '#back', async () => (await current()) === 'HOME')
    await page.waitForFunction(() => !document.querySelector('iframe[data-doop-proto-frame="detail"]'))

    const back = await screen('home')
    await clickUntil(back, '#help', async () => !!(await page.$('[data-proto-overlay="menu"]')))
    const menu = await screen('menu')
    await clickUntil(menu, '#close', async () => !(await page.$('[data-proto-overlay="menu"]')))

    /* the scrim closes an overlay too */
    await clickUntil(back, '#help', async () => !!(await page.$('[data-proto-overlay="menu"]')))
    /* on the scrim, below the bar */
    await page.mouse.click(20, BAR + 20)
    await page.waitForFunction(() => !document.querySelector('[data-proto-overlay]'))
  })

  it('navigates from the keyboard and keeps the full Failed card tappable in screen flow', async () => {
    await page.setViewport({ width: 390, height: 844 })
    const failed = {
      ...frame(
        'failed',
        '<script type="application/json" data-doop-nav>{"group":"Generating and My Space","links":[{"to":"detail","label":"Tap Failed"}]}</script>',
      ),
      width: 393,
      height: 852,
      name: 'failed · My Space, failed item',
    }
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), {
      ...CANVAS,
      frames: [failed, ...CANVAS.frames],
    })
    await page.evaluate(() => (window as unknown as Fixture).playScreenFlow('failed'))
    const selector = '[data-screen-flow-tap]'
    await page.waitForSelector(selector)
    const size = await page.$eval(selector, (node) => {
      const { width, height } = node.getBoundingClientRect()
      return [width, height]
    })
    expect(size[0]).toBeGreaterThan(100)
    expect(size[1]).toBeGreaterThan(130)
    await page.focus(selector)
    await page.keyboard.press('Enter')
    await screen('detail')
    expect(await current()).toBe('DETAIL')
  })

  it('re-renders a frame edited live and flashes hotspots on a miss', async () => {
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), CANVAS)
    await page.evaluate(() => (window as unknown as Fixture).play('home'))
    const home = await screen('home')
    await page.evaluate(() =>
      (window as unknown as Fixture).editFrame(
        'home',
        '<!doctype html><html><head></head><body><button id="go" data-doop-on="click" data-doop-action="navigate:detail">Edited</button><p id="blank" style="height:100px">x</p></body></html>',
      ),
    )
    await home.waitForFunction(() => document.querySelector('#go')?.textContent === 'Edited')
    for (let attempt = 0; attempt < 20; attempt++) {
      await home.$eval('#blank', (el) => (el as HTMLElement).click())
      if (await home.$('[data-v-proto-flash]')) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(await home.$('#go[data-v-proto-flash]')).not.toBeNull()
  })

  it('flashes only requested mount targets, without intercepting their clicks', async () => {
    const url = fixtureUrl('hotspot-mount.html')
    const mount = frame('mount', `<meta name="doop-extension-mount" content="${url}">`)
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (request.url() !== url) return void request.continue()
      void request.respond({
        contentType: 'text/html',
        body: `<button id="tap" style="position:absolute;left:20px;top:40px;width:60px;height:30px">Tap</button>
          <p>Decorative text</p><script>
          const protocol = 'doop-mount/v1'
          const send = (data) => parent.postMessage({ protocol, ...data }, '*')
          const tap = document.querySelector('#tap')
          tap.onclick = () => { tap.disabled = true; tap.textContent = 'Tapped' }
          window.addEventListener('message', ({ data, source }) => {
            if (source !== parent || data?.type !== 'host:requestTapTargets') return
            const { reqId } = data
            const bounds = { x: 20, y: 40, width: 60, height: 30 }
            send({ type: 'mount:tapTargets', reqId: reqId + '-old', screen: 'Test', targets: [bounds, bounds] })
            send({ type: 'mount:tapTargets', reqId, screen: 'Other', targets: [bounds, bounds] })
            send({ type: 'mount:tapTargets', reqId, screen: 'Test', targets: tap.disabled ? [] : [bounds] })
          })
          send({ type: 'mount:ready', preview: 'Test', capabilities: ['tapTargets'] })
          </script>`,
      })
    })
    await page.evaluate(
      (canvas) => {
        ;(window as unknown as Fixture).seed(canvas)
        ;(window as unknown as Fixture).play('mount')
      },
      { ...CANVAS, frames: [mount] },
    )
    const iframe = await page.waitForSelector('[data-preview-status="ready"] iframe[data-preview-role="live"]')
    const child = await iframe!.contentFrame()
    const flash = () => page.click('[aria-label="Show hotspots"]')
    const marker = '[data-preview-hotspot]'
    await flash()
    await page.waitForSelector(marker, { timeout: 3000 })
    expect(await page.$$(marker)).toHaveLength(1)
    const target = await (await child!.waitForSelector('#tap'))!.boundingBox()
    const outline = await (await page.$(marker))!.boundingBox()
    expect(outline!.x).toBeCloseTo(target!.x, 0)
    expect(outline!.y).toBeCloseTo(target!.y, 0)
    expect(outline!.width).toBeCloseTo(target!.width, 0)
    expect(outline!.height).toBeCloseTo(target!.height, 0)
    await page.mouse.click(outline!.x + outline!.width / 2, outline!.y + outline!.height / 2)
    await child!.waitForSelector('#tap:disabled')
    await flash()
    await page.waitForFunction(() =>
      (window as unknown as Fixture).messages.some((message) => {
        const report = message as { type?: string; targets?: unknown[] }
        return report.type === 'mount:tapTargets' && report.targets?.length === 0
      }),
    )
    expect(await page.$(marker)).toBeNull()
  })

  it('keeps a restarted hotspot flash for its whole run', async () => {
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), CANVAS)
    await page.evaluate(() => (window as unknown as Fixture).play('home'))
    const home = await screen('home')
    /* a miss flashes once the runtime is in prototype mode; let that flash end */
    for (let attempt = 0; attempt < 20; attempt++) {
      await home.$eval('#blank', (el) => (el as HTMLElement).click())
      if (await home.$('[data-v-proto-flash]')) break
      await sleep(50)
    }
    await home.waitForFunction(() => !document.querySelector('[data-v-proto-flash]'), { timeout: 3000 })
    /* timed inside the frame, so no round trip stretches the gaps: the first
       miss's clear must not cut the second miss's flash short */
    const run = await home.evaluate(async () => {
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      const go = document.getElementById('go')!
      const alpha = () => Number(/rgba?\(([^)]+)\)/.exec(getComputedStyle(go).outlineColor)?.[1]?.split(',')[3] ?? 1)
      const blank = document.getElementById('blank')!
      blank.click()
      await wait(500)
      blank.click()
      await wait(100)
      const early = alpha()
      await wait(500)
      const late = alpha()
      await wait(200)
      return { early, late, lit: go.hasAttribute('data-v-proto-flash') }
    })
    expect(run.lit).toBe(true)
    /* and the ring fades over the run rather than holding until it is cleared */
    expect(run.late).toBeLessThan(run.early)
    await home.waitForFunction(() => !document.querySelector('[data-v-proto-flash]'), { timeout: 3000 })
  })

  it('sits below the app inset and rescales from its scaling menu', async () => {
    await page.evaluate(() => document.documentElement.style.setProperty('--app-inset', '40px'))
    /* the scaling pick is kept in storage, which the file's pages share */
    try {
      await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), CANVAS)
      await page.evaluate(() => (window as unknown as Fixture).play('home'))
      await screen('home')
      expect(await page.$eval('[data-prototype-player]', (el) => el.getBoundingClientRect().top)).toBe(40)
      const width = () => page.$eval('[data-proto-screen="home"] > div', (el) => el.getBoundingClientRect().width)
      /* the screens get 1000 × 660 less the bar and the pager, room for the 400 × 300 frame
         nearly twice over, and Fit (the default) draws it at its design size, not larger */
      expect(await width()).toBe(400)
      /* the bar sits above the screens and the pager below, never over them */
      const box = (selector: string) =>
        page.$eval(selector, (el) => {
          const { top, bottom, height } = el.getBoundingClientRect()
          return { top, bottom, height }
        })
      const bar = await box('[data-proto-bar]')
      expect((await box('[data-proto-stage]')).top).toBe(bar.bottom)
      expect(bar).toMatchObject({ top: 40, height: BAR })
      const pager = await box('[data-proto-pager]')
      expect((await box('[data-proto-stage]')).bottom).toBe(pager.top)
      expect(pager).toMatchObject({ bottom: 700, height: PAGER })

      const widthBecomes = (px: number) =>
        page.waitForFunction(
          (want) => document.querySelector('[data-proto-screen="home"] > div')?.getBoundingClientRect().width === want,
          {},
          px,
        )
      const pick = async (label: string) => {
        await page.click('[aria-label="Scaling"]')
        await page.waitForSelector('[data-proto-menu]')
        await page.$$eval(
          '[data-proto-menu] [role="menuitemradio"]',
          (items, text) => (items.find((item) => item.textContent === text) as HTMLElement | undefined)?.click(),
          label,
        )
      }

      /* Fit width fills the player's width, enlarging the screen */
      await pick('Fit width')
      await widthBecomes(1000)

      await page.click('[aria-label="Scaling"]')
      await page.waitForSelector('[data-proto-menu]')
      /* the first item, Actual size, by keyboard */
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => !document.querySelector('[data-proto-menu]'))
      /* the menu's keys stayed with the menu: the player is still up */
      expect(await page.evaluate(() => (window as unknown as Fixture).playerClosed)).toBe(false)
      /* and the keys are the screen's again: a keyboard user is not left nowhere */
      await page.waitForFunction(() => document.activeElement?.matches('iframe[data-doop-proto-frame="home"]'))
      await widthBecomes(400)

      await pick('Responsive')
      await widthBecomes(1000)
    } finally {
      await page.evaluate(() => localStorage.removeItem('doop:proto-scaling'))
    }
  })

  it('cuts a long frame name short on a phone instead of running it under the buttons', async () => {
    const long: Canvas = {
      ...CANVAS,
      frames: CANVAS.frames.map((f) => (f.id === 'home' ? { ...f, name: 'A very long frame name '.repeat(4) } : f)),
    }
    await page.setViewport({ width: 320, height: 700 })
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), long)
    await page.evaluate(() => (window as unknown as Fixture).play('home'))
    await screen('home')
    const edges = await page.evaluate(() => {
      /* the left group's last button: the name pushes it along */
      const left = document.querySelector('[aria-label="Restart prototype"]')!.getBoundingClientRect()
      const hotspots = document.querySelector('[aria-label="Show hotspots"]')!.getBoundingClientRect()
      return {
        leftEnd: left.right,
        buttonsLeft: hotspots.left,
        overflow: document.querySelector('[data-proto-bar]')!.scrollWidth,
      }
    })
    expect(edges.leftEnd).toBeLessThanOrEqual(edges.buttonsLeft)
    expect(edges.overflow).toBeLessThanOrEqual(320)
  })

  it('opens the scaling menu from the keyboard without driving the screen', async () => {
    const keyed: Canvas = {
      ...CANVAS,
      frames: CANVAS.frames.map((f) =>
        f.id === 'home'
          ? {
              ...f,
              html: f.html.replace(
                '</body>',
                '<div data-doop-on="key:ArrowDown" data-doop-action="navigate:detail"></div></body>',
              ),
            }
          : f,
      ),
    }
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), keyed)
    await page.evaluate(() => (window as unknown as Fixture).play('home'))
    await screen('home')
    await page.focus('[aria-label="Scaling"]')
    await page.keyboard.press('ArrowDown')
    await page.waitForSelector('[data-proto-menu]')
    /* had the player offered the key to the screen, the screen's answer, and
       the navigation it asks for, would have reached the page by now */
    await frameBarrier(page, 'iframe[data-doop-proto-frame="home"]')
    expect(await current()).toBe('HOME')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[data-proto-menu]'))
    expect(await page.evaluate(() => (window as unknown as Fixture).playerClosed)).toBe(false)
  })

  it('scrolls an oversized screen to its far corner, crops it under Fill and shrinks it under Fit', async () => {
    const big: Canvas = {
      ...CANVAS,
      frames: [{ ...frame('big', '<button>Big</button>'), width: 2000, height: 1400 }],
    }
    /* the screens' box (the player between its bar and its pager strip, kept
       even for this one-frame page), the screen's box,
       and how far its scroller can go */
    const measure = () =>
      page.$eval('[data-proto-screen="big"]', (scroller) => {
        const player = scroller.closest('[data-proto-stage]')!.getBoundingClientRect()
        scroller.scrollTo(scroller.scrollWidth, scroller.scrollHeight)
        const box = scroller.firstElementChild!.getBoundingClientRect()
        return {
          scrolled: scroller.scrollLeft > 0 || scroller.scrollTop > 0,
          right: box.right - player.right,
          bottom: box.bottom - player.bottom,
          left: box.left - player.left,
          top: box.top - player.top,
        }
      })
    const playAt = async (scaling: string) => {
      await page.evaluate((s) => localStorage.setItem('doop:proto-scaling', s), scaling)
      await page.evaluate(() => (window as unknown as Fixture).play('big'))
      await screen('big')
      return measure()
    }
    try {
      await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), big)
      await page.setViewport({ width: 1000, height: 700 + BAR + PAGER })
      /* 2000 × 1400 at 1× in a 1000 × 700 player: scrolled to the far corner */
      expect(await playAt('actual')).toMatchObject({ scrolled: true, right: 0, bottom: 0 })
      /* at 0.5×: 1000 × 700 fills the width exactly, no room to scroll */
      expect(await playAt('fit-width')).toMatchObject({ right: 0, bottom: 0, left: 0, top: 0 })
      await page.setViewport({ width: 1000, height: 600 + BAR + PAGER })
      /* 1000 × 700 in 1000 × 600: scrolls down to the bottom edge */
      expect(await playAt('fit-width')).toMatchObject({ scrolled: true, bottom: 0, left: 0 })
      /* 0.5× covers 1000 × 600: 100px cropped, 50 each side, nothing to scroll */
      expect(await playAt('fill')).toEqual({ scrolled: false, right: 0, bottom: 50, left: 0, top: -50 })
      /* Fit shrinks it whole, letterboxed: at 600 / 1400 it is 857 × 600, 71 spare each side */
      const fit = await playAt('fit')
      expect(fit.scrolled).toBe(false)
      for (const [edge, want] of [
        ['top', 0],
        ['bottom', 0],
        ['left', 500 / 7],
        ['right', -500 / 7],
      ] as const)
        expect(fit[edge]).toBeCloseTo(want, 0)
    } finally {
      await page.evaluate(() => localStorage.removeItem('doop:proto-scaling'))
    }
  })

  it('closes on Escape when presenting over the editor', async () => {
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), CANVAS)
    await page.evaluate(() => (window as unknown as Fixture).play('home'))
    await screen('home')
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => (window as unknown as Fixture).playerClosed)
  })

  it('draws connectors and the flow start in Prototype mode only', async () => {
    const pages = [{ id: 'p', name: 'Flow', startFrameId: 'home' }]
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), { ...CANVAS, pages })
    await page.evaluate(() => (window as unknown as Fixture).mountStage(false))
    await page.waitForSelector('iframe[data-doop-frame]')
    /* the overlay draws with the stage or not at all */
    await nextFrames(page)
    expect(await page.$('[data-prototype-overlay]')).toBeNull()

    await page.evaluate(() => (window as unknown as Fixture).mountStage(true))
    /* home → detail and home → menu; detail's Back and menu's Close are badges */
    await page.waitForFunction(() => document.querySelectorAll('[data-proto-connector]').length === 2)
    expect(await page.$eval('[data-flow-start]', (el) => (el as HTMLElement).dataset.flowStart)).toBe('home')

    /* a selected frame shows only the links into and out of it: connectors
       and the label-only links (detail's Back, menu's Close) alike */
    const shown = (connectors: number, labels: number) =>
      page.waitForFunction(
        (connectors, labels) =>
          document.querySelectorAll('[data-proto-connector]').length === connectors &&
          document.querySelectorAll('[data-proto-badge]').length === labels,
        {},
        connectors,
        labels,
      )
    await shown(2, 2)
    await page.evaluate(() => (window as unknown as Fixture).selectFrame('detail'))
    await shown(1, 1)
    await page.evaluate(() => (window as unknown as Fixture).selectFrame('home'))
    await shown(2, 0)
    await page.evaluate(() => (window as unknown as Fixture).selectFrame('menu'))
    await shown(1, 1)
    await page.evaluate(() => (window as unknown as Fixture).selectFrame(null))
    await shown(2, 2)
    /* a picked element counts as its frame being selected */
    await page.evaluate(() =>
      (window as unknown as Fixture).pickElement({ frameId: 'detail', selector: 'body > button' }),
    )
    await shown(1, 1)
    await page.evaluate(() => (window as unknown as Fixture).pickElement(null))
    await shown(2, 2)
  })

  it('lets a click on a badge reach the design beneath it', async () => {
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), CANVAS)
    await page.evaluate(() => (window as unknown as Fixture).mountStage(true))
    const shown = (connectors: number, badges: number) =>
      page.waitForFunction(
        (connectors, badges) =>
          document.querySelectorAll('[data-proto-connector]').length === connectors &&
          document.querySelectorAll('[data-proto-badge]').length === badges,
        {},
        connectors,
        badges,
      )
    await shown(2, 2)
    /* detail's Back badge sits over detail's own frame */
    const at = await page.$eval('[data-proto-label="Back"] [data-proto-badge] rect', (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    expect(
      await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-prototype-overlay]'), at),
    ).toBe(false)
    /* the click lands on the frame: detail comes into focus, so only its
       incoming connector and its own badge stay */
    await page.mouse.click(at.x, at.y)
    await shown(1, 1)
  })

  it('gives side-by-side close buttons one badge, clear of the other badges', async () => {
    /* a modal footer: Cancel and the primary button, both close-overlay,
       with a Back button right beside them */
    const modal = frame(
      'modal',
      `<div style="display:flex;gap:8px;padding-top:200px">
         <button id="cancel" style="width:100px;height:32px" data-doop-on="click" data-doop-action="close-overlay">Cancel</button>
         <button id="primary" style="width:140px;height:32px" data-doop-on="click" data-doop-action="close-overlay">Back up 3 files</button>
         <button id="prev" style="width:80px;height:32px" data-doop-on="click" data-doop-action="back">Back</button>
       </div>`,
    )
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), { ...CANVAS, frames: [modal] })
    await page.evaluate(() => (window as unknown as Fixture).mountStage(true))
    await page.waitForFunction(() => document.querySelectorAll('[data-proto-badge]').length === 2)
    const badges = await page.$$eval('[data-proto-badge]', (els) =>
      els.map((el) => {
        const r = el.querySelector('rect')!.getBoundingClientRect()
        return {
          label: el.getAttribute('aria-label'),
          title: el.querySelector('title')?.textContent,
          text: el.querySelectorAll('text').length,
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
        }
      }),
    )
    /* an icon each, no text on the canvas; what it does is its tooltip */
    expect(badges.map((b) => b.label).sort((x, y) => x!.localeCompare(y!))).toEqual(['Back', 'Close overlay'])
    for (const badge of badges) {
      expect(badge.title).toBe(badge.label)
      expect(badge.text).toBe(0)
    }
    const [a, b] = badges
    const apart = a!.right <= b!.left || b!.right <= a!.left || a!.bottom <= b!.top || b!.bottom <= a!.top
    expect(apart).toBe(true)
    /* each badge sits right of its hotspot, whose outline is dotted, not filled */
    const spots = await page.$$eval('[data-proto-hotspot]', (els) =>
      els.map((el) => ({
        right: el.getBoundingClientRect().right,
        dash: el.getAttribute('stroke-dasharray'),
        fill: el.getAttribute('fill'),
      })),
    )
    expect(spots).toHaveLength(3)
    for (const spot of spots) {
      expect(spot.dash).toBeTruthy()
      expect(spot.fill).toBe('none')
    }
    const close = badges.find((badge) => badge.label === 'Close overlay')!
    const back = badges.find((badge) => badge.label === 'Back')!
    expect(close.left).toBeGreaterThan(spots[1]!.right)
    expect(back.left).toBeGreaterThan(spots[2]!.right)
    /* a hollow node on each hotspot, and a curve from each into its badge:
       Cancel and the primary button each draw their own to the one they share */
    expect(await page.$$eval('[data-proto-node]', (els) => els.length)).toBe(3)
    const ends = (label: string) =>
      page.$$eval(`[data-proto-label="${label}"]`, ([group]) => {
        const badge = group!.querySelector('[data-proto-badge] rect')!
        const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((a) => Number(badge.getAttribute(a)))
        return [...group!.querySelectorAll<SVGPathElement>('[data-proto-leader]')].map((path) => {
          const end = path.getPointAtLength(path.getTotalLength())
          const slack = 0.01
          return end.x >= x! - slack && end.x <= x! + w! + slack && end.y >= y! - slack && end.y <= y! + h! + slack
        })
      })
    expect(await ends('Close overlay')).toEqual([true, true])
    expect(await ends('Back')).toEqual([true])
    /* Cancel's node fits the gap before the primary button, clear of its outline */
    const gap = await page.$$eval('[data-proto-node]', (nodes) =>
      nodes.map((n) => {
        const r = n.getBoundingClientRect()
        return { left: r.left, right: r.right }
      }),
    )
    const [cancelSpot, primarySpot] = await page.$$eval('[data-proto-hotspot]', (els) =>
      els.slice(0, 2).map((el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, right: r.right }
      }),
    )
    const cancelNode = gap.find((n) => n.left < primarySpot!.left && n.right > cancelSpot!.right - 4)!
    expect(cancelNode.right).toBeLessThanOrEqual(primarySpot!.left + 1)
  })

  /* a screen taller than the player sits in the player's scroller, and a
     document a little longer than its frame scrolls first: a real gesture
     stays with that document once it starts there, so what it leaves over has
     to be handed on, or the screen stops a few px down */
  it('scrolls a tall screen on with the wheel its own document has no use for', async () => {
    /* 2140px of content in a 2000px frame; the list keeps its scroll to itself */
    const tall: Canvas = {
      ...CANVAS,
      frames: [
        {
          ...frame(
            'home',
            `<button>Top</button>
             <div id="list" style="height:200px;overflow-y:auto;overscroll-behavior:contain"><div style="height:260px"></div></div>
             <div style="height:1840px"></div>`,
          ),
          height: 2000,
        },
      ],
    }
    const scrolled = () => page.$eval('[data-proto-screen="home"]', (el) => el.scrollTop)
    const relayed = () =>
      page.evaluate(() => (window as unknown as Fixture).messages.filter((m) => m.type === 'doop:proto-wheel').length)
    try {
      await page.evaluate(() => localStorage.setItem('doop:proto-scaling', 'actual'))
      await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), tall)
      await page.evaluate(() => (window as unknown as Fixture).play('home'))
      const home = await screen('home')
      const overflow = await home.evaluate(() => document.documentElement.scrollHeight - innerHeight)
      expect(overflow).toBe(100)
      /* below the list, on the page itself */
      await page.mouse.move(500, BAR + 400)
      /* the relay is on a moment after the HTML lands; until then the browser
         chains the wheel itself. The document takes what it can first, and a
         relayed wheel then moves the screen by its own distance, once (not
         again by the browser's chaining) */
      for (let attempt = 0; ; attempt++) {
        if (attempt === 40) throw new Error('no wheel was handed to the player')
        const [before, count] = [await scrolled(), await relayed()]
        await page.mouse.wheel({ deltaY: 60 })
        await sleep(50)
        if ((await relayed()) === count) continue
        expect((await relayed()) - count).toBe(1)
        expect(await home.evaluate(() => scrollY)).toBe(overflow)
        expect((await scrolled()) - before).toBe(60)
        break
      }

      /* over the contained list, at its end and past it: nothing is handed on */
      await page.evaluate(() => document.querySelector('[data-proto-screen="home"]')!.scrollTo(0, 0))
      await page.mouse.move(500, BAR + 60 + 100 - overflow)
      const [before, count] = [await scrolled(), await relayed()]
      for (let turn = 0; turn < 4; turn++) {
        await page.mouse.wheel({ deltaY: 60 })
        await sleep(50)
      }
      expect(await home.$eval('#list', (el) => el.scrollTop)).toBe(60)
      expect(await relayed()).toBe(count)
      expect(await scrolled()).toBe(before)
    } finally {
      await page.evaluate(() => localStorage.removeItem('doop:proto-scaling'))
    }
  })

  it("steps the prototype with a mouse's Back button and leaves the browser's history alone", async () => {
    /* presenting over the editor: the history behind the player is the app's
       (in the desktop shell, the tab opened before), not the prototype's */
    await page.evaluate(() => {
      history.pushState({}, '', '#opened')
      history.pushState({}, '', '#later')
      history.back()
    })
    await page.waitForFunction(() => location.hash === '#opened')
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), CANVAS)
    await page.evaluate(() => (window as unknown as Fixture).play('home'))

    /* over the screen, where its own document hears the button */
    await clickUntil(await screen('home'), '#go', async () => (await current()) === 'DETAIL')
    await screen('detail')
    await page.waitForFunction(() => !document.querySelector('iframe[data-doop-proto-frame="home"]'))
    for (let attempt = 0; (await current()) !== 'HOME'; attempt++) {
      if (attempt === 40) throw new Error('the Back button never stepped the prototype')
      await page.mouse.click(500, BAR + 300, { button: 'back' })
      await sleep(50)
    }
    expect(await page.evaluate(() => location.hash)).toBe('#opened')

    await clickUntil(await screen('home'), '#go', async () => (await current()) === 'DETAIL')
    await page.waitForFunction(() => !document.querySelector('iframe[data-doop-proto-frame="home"]'))
    /* the step travels on the runtime's private port: a design's own script
       cannot ask for one */
    await (
      await screen('detail')
    ).evaluate(() => parent.postMessage({ type: 'doop:proto-step', direction: 'back' }, '*'))
    await (await screen('detail')).evaluate(() => parent.postMessage({ event: 'side-button', direction: 'back' }, '*'))
    await sleep(150)
    expect(await current()).toBe('DETAIL')

    /* over the player's own bar */
    await page.mouse.click(500, BAR / 2, { button: 'back' })
    await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'HOME')

    /* on the first screen there is nowhere to go, and Forward has no step */
    await page.mouse.click(500, BAR / 2, { button: 'back' })
    await page.mouse.click(500, BAR / 2, { button: 'forward' })
    await sleep(100)
    expect(await current()).toBe('HOME')
    expect(await page.evaluate(() => location.hash)).toBe('#opened')
  })

  it('keeps interactions inert in a frame the editor drives', async () => {
    await page.evaluate(() => (window as unknown as Fixture).addRawFrame())
    const handle = await page.waitForSelector('iframe#raw')
    const raw = (await handle!.contentFrame())!
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'doop:frame-ready'))
    const html = doc('<button id="go" data-doop-on="click" data-doop-action="navigate:detail">Go</button>')
    await page.evaluate((html) => {
      ;(window as unknown as Fixture).messages = []
      ;(document.querySelector('iframe#raw') as HTMLIFrameElement).contentWindow!.postMessage(
        { type: 'doop:html', html },
        '*',
      )
    }, html)
    await raw.waitForSelector('#go')
    const actions = () =>
      page.evaluate(() => (window as unknown as Fixture).messages.filter((m) => m.type === 'doop:proto-action').length)

    /* canvas mode: the runtime never turned prototype mode on */
    await raw.click('#go')
    /* the click posts its action at once: it would be in before the answer */
    await frameBarrier(page, 'iframe#raw')
    expect(await actions()).toBe(0)

    /* text-edit mode wins over prototype mode */
    const post = (message: Record<string, unknown>) =>
      page.evaluate(
        (message) =>
          (document.querySelector('iframe#raw') as HTMLIFrameElement).contentWindow!.postMessage(message, '*'),
        message,
      )
    await post({ type: 'doop:proto', on: true })
    await post({ type: 'doop:edit', on: true })
    /* both switches are in before the click */
    await frameBarrier(page, 'iframe#raw')
    await raw.click('#go')
    await frameBarrier(page, 'iframe#raw')
    expect(await actions()).toBe(0)

    /* the player's mode: the same click navigates */
    await post({ type: 'doop:edit', on: false })
    await raw.click('#go')
    await page.waitForFunction(() =>
      (window as unknown as Fixture).messages.some((m) => m.type === 'doop:proto-action'),
    )
    expect(
      await page.evaluate(
        () => (window as unknown as Fixture).messages.find((m) => m.type === 'doop:proto-action')!.interaction,
      ),
    ).toMatchObject({ action: 'navigate', target: 'detail' })
  })

  it('fires no key or delay interaction on a hidden element and leaves it out of the scan', async () => {
    await page.evaluate(() => (window as unknown as Fixture).addRawFrame())
    const handle = await page.waitForSelector('iframe#raw')
    const raw = (await handle!.contentFrame())!
    await page.waitForFunction(() => (window as unknown as Fixture).messages.some((m) => m.type === 'doop:frame-ready'))
    /* a menu closed the way the real design closed it, wired items inside */
    const html = doc(
      `<button id="shown" data-doop-on="key:k" data-doop-action="navigate:detail">Shown</button>
       <div id="menu" style="opacity:0;pointer-events:none">
         <button id="pick" data-doop-on="key:j" data-doop-action="overlay:menu">Select file</button>
         <button id="later" data-doop-on="delay:150" data-doop-action="navigate:gone">Later</button>
       </div>
       <button id="gone" style="visibility:hidden" data-doop-on="key:g" data-doop-action="back">Gone</button>
       <button id="none" style="display:none" data-doop-on="key:n" data-doop-action="back">None</button>
       <div id="flat" style="height:0" data-doop-on="click" data-doop-action="back"></div>
       <div id="empty" data-doop-on="key:e" data-doop-action="navigate:home"></div>
       <button id="closing" data-doop-on="delay:300" data-doop-action="navigate:closed">Closing</button>`,
    )
    const post = (message: Record<string, unknown>) =>
      page.evaluate(
        (message) =>
          (document.querySelector('iframe#raw') as HTMLIFrameElement).contentWindow!.postMessage(message, '*'),
        message,
      )
    await post({ type: 'doop:html', html })
    await raw.waitForSelector('#closing')
    await page.evaluate(() => ((window as unknown as Fixture).messages = []))
    await post({ type: 'doop:proto', on: true })
    /* the scheduled delay's element hides before it comes due */
    await raw.$eval('#closing', (el) => ((el as HTMLElement).style.display = 'none'))

    type Reply = { type?: string; reqId?: string; handled?: boolean; items?: { selector: string }[] }
    const reply = async (message: Record<string, unknown>, type: string) => {
      await post(message)
      await page.waitForFunction(
        (type, reqId) =>
          (window as unknown as Fixture).messages.some((m) => m.type === type && (m as Reply).reqId === reqId),
        {},
        type,
        message.reqId,
      )
      return page.evaluate(
        (type, reqId) =>
          (window as unknown as Fixture).messages.find((m) => m.type === type && (m as Reply).reqId === reqId) as Reply,
        type,
        message.reqId,
      )
    }
    const key = async (k: string) =>
      (await reply({ type: 'doop:proto-key', reqId: `key-${k}`, key: k }, 'doop:proto-key-result')).handled
    expect(await key('j')).toBe(false)
    expect(await key('g')).toBe(false)
    expect(await key('n')).toBe(false)
    expect(await key('k')).toBe(true)
    /* an empty div still carries a key: it has no size, but nothing hides it */
    expect(await key('e')).toBe(true)

    const scan = await reply({ type: 'doop:proto-scan', reqId: 'scan' }, 'doop:proto-scan-result')
    /* only what can be seen is reported; the empty key carrier counts */
    expect(scan.items!.map((item) => item.selector).sort()).toEqual(['#empty', '#shown'])

    /* both delays come due and neither fires: only the keys' navigations went out */
    await sleep(500)
    const actions = await page.evaluate(() =>
      (window as unknown as Fixture).messages
        .filter((m) => m.type === 'doop:proto-action')
        .map((m) => m.interaction!.target),
    )
    expect(actions).toEqual(['detail', 'home'])
  })

  it('links to the frame under a quick release of the prototype handle', async () => {
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/frames/home') {
        void request.respond({ contentType: 'application/json', body: '{}' })
      } else {
        void request.continue()
      }
    })
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), CANVAS)
    await page.evaluate(() => (window as unknown as Fixture).mountStage(true))
    const target = await page.waitForSelector('iframe[data-doop-frame][title="DETAIL"]')
    await page.evaluate(() => (window as unknown as Fixture).pickElement({ frameId: 'home', selector: '#blank' }))
    const handle = await page.waitForSelector('[data-proto-handle]')
    const start = (await handle!.boundingBox())!
    const end = (await target!.boundingBox())!
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    const [request] = await Promise.all([
      page.waitForRequest(
        (request) => request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/frames/home',
      ),
      /* Release in the same task as the last move, before React can render the hover target. */
      handle!.evaluate(
        (el, x, y) => {
          const init = { bubbles: true, pointerId: 1, button: 0, clientX: x, clientY: y }
          el.dispatchEvent(new PointerEvent('pointermove', init))
          el.dispatchEvent(new PointerEvent('pointerup', init))
        },
        end.x + 20,
        end.y + 20,
      ),
    ])
    await page.mouse.up()
    expect(JSON.parse(request.postData()!).html).toMatch(/<p[^>]*id="blank"[^>]*data-doop-action="navigate:detail"/)
  })

  it('draws nothing for a hidden hotspot, whatever is in focus', async () => {
    const hiddenHome = frame(
      'home',
      `<button id="go" data-doop-on="click" data-doop-action="navigate:detail">Open</button>
       <div style="opacity:0;pointer-events:none">
         <button id="pick" data-doop-on="click" data-doop-action="overlay:menu">Select file</button>
       </div>
       <button id="none" style="display:none" data-doop-on="click" data-doop-action="back">None</button>`,
    )
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), {
      ...CANVAS,
      frames: [hiddenHome, ...CANVAS.frames.slice(1)],
    })
    await page.evaluate(() => (window as unknown as Fixture).mountStage(true))
    /* count the hotspot boxes: wait for the count, then hold it a moment, so
       a late scan of the hidden ones would show */
    const counts = () =>
      page.evaluate(() => [
        document.querySelectorAll('[data-proto-hotspot]').length,
        document.querySelectorAll('[data-proto-connector]').length,
      ])
    const drawn = async (rects: number, connectors: number) => {
      await expect.poll(counts).toEqual([rects, connectors])
      await sleep(300)
      expect(await counts()).toEqual([rects, connectors])
    }
    /* nothing selected: Open → detail, detail's Back and menu's Close; no
       box or connector for the closed menu's item or the display:none one */
    await drawn(3, 1)
    /* its own frame selected: still only Open */
    await page.evaluate(() => (window as unknown as Fixture).selectFrame('home'))
    await drawn(1, 1)
    /* the frame it would open selected: only menu's Close */
    await page.evaluate(() => (window as unknown as Fixture).selectFrame('menu'))
    await drawn(1, 0)
    /* the hidden element picked: no hotspot of its own either */
    await page.evaluate(() => (window as unknown as Fixture).pickElement({ frameId: 'home', selector: '#pick' }))
    await drawn(1, 1)
  })

  describe('overlay settings', () => {
    const sized = (id: string, body: string, width: number, height: number, x: number): Frame => ({
      ...frame(id, body, x),
      width,
      height,
    })
    /* a dropdown under its button, one that stays open on an outside click,
       a centred modal with no settings, and a menu item that swaps */
    const DROPDOWN: Canvas = {
      ...CANVAS,
      frames: [
        frame(
          'home',
          `<button id="drop" data-doop-on="click" data-doop-action="overlay:dropmenu" data-doop-overlay-position="anchor" data-doop-overlay-offset="0,64">Menu</button>
           <button id="sticky" data-doop-on="click" data-doop-action="overlay:dropmenu" data-doop-overlay-position="anchor" data-doop-overlay-offset="170,0" data-doop-overlay-close-outside="false">Sticky</button>
           <button id="modal" data-doop-on="click" data-doop-action="overlay:dropmenu">Modal</button>`,
        ),
        sized(
          'dropmenu',
          `<button id="swap" data-doop-on="click" data-doop-action="swap-overlay:other" data-doop-overlay-position="top-right">Swap</button>
           <button id="close" data-doop-on="click" data-doop-action="close-overlay">Close</button>`,
          160,
          120,
          500,
        ),
        sized(
          'other',
          `<button id="done" data-doop-on="click" data-doop-action="close-overlay">Done</button>`,
          200,
          100,
          1000,
        ),
      ],
    }

    type Box = { left: number; top: number; width: number; height: number }
    const box = (selector: string) =>
      page.$eval(selector, (el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top, width: r.width, height: r.height }
      }) as Promise<Box>
    const overlays = () =>
      page.$$eval('[data-proto-overlay]', (els) => els.map((el) => el.getAttribute('data-proto-overlay')))

    beforeEach(async () => {
      await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), DROPDOWN)
      await page.evaluate(() => (window as unknown as Fixture).play('home'))
    })

    it('opens an anchored overlay at the trigger plus its offset, bare, and closes it on an outside click', async () => {
      const home = await screen('home')
      await clickUntil(home, '#drop', async () => !!(await page.$('[data-proto-overlay="dropmenu"]')))
      await screen('dropmenu')
      const base = await box('iframe[data-doop-proto-frame="home"]')
      const menu = await box('[data-proto-overlay="dropmenu"]')
      /* #drop is the screen's first element, at its top-left: the menu opens 64px below that */
      expect(menu.left).toBeCloseTo(base.left, 0)
      expect(menu.top).toBeCloseTo(base.top + 64, 0)
      expect(menu.width).toBeCloseTo(160, 0)
      expect(await page.$('[data-proto-backdrop]')).toBeNull()
      expect(await page.$eval('[data-proto-scrim]', (el) => getComputedStyle(el).backgroundColor)).toBe(
        'rgba(0, 0, 0, 0)',
      )

      /* outside the menu, on the covered screen: it closes and the screen's own Modal never opens */
      const modal = await home.$eval('#modal', (el) => {
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })
      await page.mouse.click(base.left + modal.x, base.top + modal.y)
      await page.waitForFunction(() => !document.querySelector('[data-proto-overlay]'))
      await sleep(300)
      expect(await overlays()).toEqual([])
    })

    it('keeps an overlay that does not close outside open on an outside click', async () => {
      const home = await screen('home')
      await clickUntil(home, '#sticky', async () => !!(await page.$('[data-proto-overlay="dropmenu"]')))
      await screen('dropmenu')
      const base = await box('iframe[data-doop-proto-frame="home"]')
      const menu = await box('[data-proto-overlay="dropmenu"]')
      /* #sticky is the second button: 60px down, and the offset runs it past the screen's right half */
      expect(menu.left).toBeCloseTo(base.left + 170, 0)
      expect(menu.top).toBeCloseTo(base.top + 60, 0)
      await page.mouse.click(20, BAR + 20)
      await sleep(400)
      expect(await overlays()).toEqual(['dropmenu'])
      /* Escape still closes it */
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('[data-proto-overlay]'))
    })

    it('swaps the top overlay instead of stacking another', async () => {
      const home = await screen('home')
      await clickUntil(home, '#drop', async () => !!(await page.$('[data-proto-overlay="dropmenu"]')))
      const menu = await screen('dropmenu')
      await clickUntil(menu, '#swap', async () => !!(await page.$('[data-proto-overlay="other"]')))
      await page.waitForFunction(() => !document.querySelector('[data-proto-overlay="dropmenu"]'))
      expect(await overlays()).toEqual(['other'])
      /* top-right: against the screen's top and right edges */
      const base = await box('iframe[data-doop-proto-frame="home"]')
      const other = await box('[data-proto-overlay="other"]')
      expect(other.left + other.width).toBeCloseTo(base.left + base.width, 0)
      expect(other.top).toBeCloseTo(base.top, 0)
      /* one close leaves the base screen: nothing was stacked under it */
      const swapped = await screen('other')
      await clickUntil(swapped, '#done', async () => !(await page.$('[data-proto-overlay]')))
    })

    it('previews where an anchored overlay opens on the canvas, and a drag moves it', async () => {
      await page.evaluate(() => (window as unknown as Fixture).mountStage(true))
      await page.waitForSelector('iframe[data-doop-frame]')
      await page.evaluate(() => (window as unknown as Fixture).pickElement({ frameId: 'home', selector: '#drop' }))
      const preview = await page.waitForSelector('[data-proto-anchor-preview="dropmenu"]')
      /* world px: home sits at 0,0 and #drop at its top-left, so the box is at the offset */
      const style = () =>
        preview!.evaluate((el) => {
          const s = (el as HTMLElement).style
          return [s.left, s.top, s.width, s.height]
        })
      expect(await style()).toEqual(['0px', '64px', '160px', '120px'])
      expect(await preview!.evaluate((el) => el.textContent)).toContain('0, 64')

      const at = await box('[data-proto-anchor-preview="dropmenu"]')
      const zoom = at.width / 160
      await page.mouse.move(at.left + 20, at.top + 20)
      await page.mouse.down()
      await page.mouse.move(at.left + 20 + 30 * zoom, at.top + 20 + 10 * zoom, { steps: 4 })
      await page.mouse.up()
      await page.waitForFunction(() =>
        (document.querySelector('[data-proto-anchor-preview="dropmenu"]')?.textContent ?? '').includes('30, 74'),
      )
      /* the anchored overlay of another button shows nothing for this one */
      expect(await page.$$('[data-proto-anchor-preview]')).toHaveLength(1)
    })

    /* the preview's label and the connect handle are sized in screen px
       through --zoom, so they keep their size at any zoom without a render */
    it('keeps the anchor preview label and the connect handle at their screen size at 25%, 100% and 400%', async () => {
      await page.evaluate(() => (window as unknown as Fixture).mountStage(true))
      const source = await page.waitForSelector('iframe[data-doop-frame][title="HOME"]')
      await page.evaluate(() => {
        const fixture = window as unknown as Fixture
        // The editor selects the frame before picking a layer. This keeps its iframe mounted below the culling threshold.
        fixture.selectFrame('home')
        fixture.pickElement({ frameId: 'home', selector: '#drop' })
      })
      await page.waitForSelector('[data-proto-handle]')
      await page.waitForSelector('[data-proto-anchor-preview="dropmenu"]')
      const labels: number[] = []
      for (const zoom of [0.25, 1, 4]) {
        await page.evaluate((zoom) => (window as unknown as Fixture).setViewport({ x: 40, y: 40, zoom }), zoom)
        await nextFrames(page)
        expect(await source?.evaluate((el) => el.isConnected), `source iframe at ${zoom * 100}% zoom`).toBe(true)
        const preview = await box('[data-proto-anchor-preview="dropmenu"]')
        const handle = await box('[data-proto-handle]')
        labels.push((await box('[data-proto-anchor-preview="dropmenu"] > span')).height)
        expect(preview.width).toBeCloseTo(160 * zoom, 0)
        expect(handle.width).toBeCloseTo(14, 0)
        expect(handle.height).toBeCloseTo(14, 0)
        /* centred on #drop's right edge, half way down it (160 and 30 world px
           from the frame's corner); the preview's box starts 64 below that corner */
        expect(Math.abs(handle.left + 7 - preview.left - 160 * zoom)).toBeLessThan(1 + zoom)
        expect(Math.abs(handle.top + 7 - preview.top - (30 - 64) * zoom)).toBeLessThan(1 + zoom)
      }
      expect(Math.max(...labels) - Math.min(...labels)).toBeLessThan(0.5)
    })

    /* a move renders after its event, so a quick release can arrive first */
    it('keeps a drag released before the last move has rendered', async () => {
      await page.evaluate(() => (window as unknown as Fixture).mountStage(true))
      await page.waitForSelector('iframe[data-doop-frame]')
      await page.evaluate(() => (window as unknown as Fixture).pickElement({ frameId: 'home', selector: '#drop' }))
      await page.waitForSelector('[data-proto-anchor-preview="dropmenu"]')
      const at = await box('[data-proto-anchor-preview="dropmenu"]')
      const zoom = at.width / 160
      await page.mouse.move(at.left + 20, at.top + 20)
      await page.mouse.down()
      /* move and release in one task, as a busy machine delivers them */
      await page.$eval(
        '[data-proto-anchor-preview="dropmenu"]',
        (el, x, y) => {
          const init = { bubbles: true, pointerId: 1, button: 0, clientX: x, clientY: y }
          el.dispatchEvent(new PointerEvent('pointermove', init))
          el.dispatchEvent(new PointerEvent('pointerup', init))
        },
        at.left + 20 + 30 * zoom,
        at.top + 20 + 10 * zoom,
      )
      await page.mouse.up()
      await page.waitForFunction(() =>
        (document.querySelector('[data-proto-anchor-preview="dropmenu"]')?.textContent ?? '').includes('30, 74'),
      )
    })

    it('opens an overlay with no settings centred over a scrim that closes it, as before', async () => {
      const home = await screen('home')
      await clickUntil(home, '#modal', async () => !!(await page.$('[data-proto-overlay="dropmenu"]')))
      await screen('dropmenu')
      expect(await page.$('[data-proto-backdrop]')).not.toBeNull()
      const stage = await box('[data-proto-stage]')
      const menu = await box('[data-proto-overlay="dropmenu"]')
      expect(menu.left + menu.width / 2).toBeCloseTo(stage.left + stage.width / 2, 0)
      expect(menu.top + menu.height / 2).toBeCloseTo(stage.top + stage.height / 2, 0)
      await page.mouse.click(20, BAR + 20)
      await page.waitForFunction(() => !document.querySelector('[data-proto-overlay]'))
    })
  })

  describe('review fixes', () => {
    async function start(synced = false) {
      await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), FLOW)
      await page.evaluate(
        (synced) =>
          synced ? (window as unknown as Fixture).playSynced('home') : (window as unknown as Fixture).play('home'),
        synced,
      )
      return screen('home')
    }

    /* a press fires on pointerdown, so retry it until the screen's runtime is on */
    async function pressUntil(frame: PuppeteerFrame, selector: string, done: () => Promise<boolean>) {
      for (let attempt = 0; attempt < 20; attempt++) {
        await frame.$eval(selector, (el) =>
          el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })),
        )
        for (let wait = 0; wait < 5; wait++) {
          if (await done()) return
          await sleep(50)
        }
      }
      throw new Error(`pressing ${selector} never took effect`)
    }

    it('walks repeated screens back to the start and forward again with the browser history', async () => {
      const home = await start(true)
      expect(await page.$eval('[aria-label="Back"]', (el) => (el as HTMLButtonElement).disabled)).toBe(true)
      await clickUntil(home, '#go', async () => (await current()) === 'DETAIL')
      const detail = await screen('detail')
      await clickUntil(detail, '#again', async () => (await current()) === 'HOME')

      const walk = async (step: 'back' | 'forward', expected: string) => {
        await page.evaluate((step) => (step === 'back' ? history.back() : history.forward()), step)
        await page.waitForFunction(
          (expected) => document.querySelector('[data-proto-current]')?.textContent === expected,
          {},
          expected,
        )
      }
      await walk('back', 'DETAIL')
      await walk('back', 'HOME')
      expect(await page.$eval('[aria-label="Back"]', (el) => (el as HTMLButtonElement).disabled)).toBe(true)
      await walk('forward', 'DETAIL')
      await walk('forward', 'HOME')
      expect(await page.$eval('[aria-label="Back"]', (el) => (el as HTMLButtonElement).disabled)).toBe(false)
    })

    it("goes back with a mouse's Back button after Restart in the desktop app, where the screens are still behind", async () => {
      await page.evaluate(() => {
        ;(window as unknown as { __DOOP_DESKTOP__: string }).__DOOP_DESKTOP__ = '1.0.0'
      })
      const home = await start(true)
      await clickUntil(home, '#go', async () => (await current()) === 'DETAIL')
      await clickUntil(await screen('detail'), '#again', async () => (await current()) === 'HOME')
      await page.click('[aria-label="Restart prototype"]')
      await page.waitForSelector('[aria-label="Back"]:disabled')
      await page.mouse.click(500, BAR / 2, { button: 'back' })
      await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'DETAIL')
      /* and on the first screen it stays: Back there would switch tabs */
      await page.mouse.click(500, BAR / 2, { button: 'back' })
      await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'HOME')
      const path = await page.evaluate(() => location.href)
      await page.mouse.click(500, BAR / 2, { button: 'back' })
      await sleep(150)
      expect(await page.evaluate(() => location.href)).toBe(path)
      expect(await current()).toBe('HOME')
    })

    it('reverts a press navigation released on the outgoing screen', async () => {
      const home = await start()
      await pressUntil(home, '#hold', async () => (await current()) === 'DETAIL')
      /* the dissolve keeps home mounted, switched off, while the pointer comes up there */
      await home.evaluate(() => document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })))
      await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'HOME')
    })

    it('keeps a held press pending through another interaction', async () => {
      const home = await start()
      await pressUntil(home, '#peek', async () => !!(await page.$('[data-proto-overlay="menu"]')))
      await screen('menu')
      /* the overlay's key:Enter runs (its target is gone, so only a notice shows) */
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => document.body.textContent?.includes('no longer on the canvas'))
      await home.evaluate(() => document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })))
      await page.waitForFunction(() => !document.querySelector('[data-proto-overlay]'))
    })

    it('scrolls on a press scroll-to', async () => {
      const home = await start()
      await pressUntil(home, '#jump', () => home.evaluate(() => window.scrollY > 0))
      expect(await current()).toBe('HOME')
    })

    it('closes an overlay on Escape before the overlay screen runs its own key:Escape', async () => {
      const home = await start()
      await clickUntil(home, '#help', async () => !!(await page.$('[data-proto-overlay="menu"]')))
      const menu = await screen('menu')
      await menu.$eval('#close', (el) => (el as HTMLElement).focus())
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('[data-proto-overlay]'))
      /* a key offered to the screen left uncovered would have been answered by now */
      await frameBarrier(page, 'iframe[data-doop-proto-frame="home"]')
      expect(await current()).toBe('HOME')
    })

    /* a design whose own script listens for Escape, as an in-frame dropdown
       does: registered after the runtime's listeners, on document or window */
    const withEscapeScript = (script: string): Canvas => ({
      ...FLOW,
      frames: FLOW.frames.map((f) =>
        f.id === 'menu' ? { ...f, html: f.html.replace('</body>', `<script>${script}</script></body>`) } : f,
      ),
    })
    const escSeen = (menu: PuppeteerFrame) => menu.evaluate(() => (window as unknown as { escSeen?: number }).escSeen)
    const openMenu = async (canvas: Canvas) => {
      await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), canvas)
      await page.evaluate(() => (window as unknown as Fixture).play('home'))
      const home = await screen('home')
      await clickUntil(home, '#help', async () => !!(await page.$('[data-proto-overlay="menu"]')))
      const menu = await screen('menu')
      expect(await escSeen(menu)).toBe(0)
      await menu.$eval('#close', (el) => (el as HTMLElement).focus())
      return menu
    }

    for (const target of ['document', 'window'])
      it(`leaves Escape to a screen whose script prevents it on ${target}`, async () => {
        const menu = await openMenu(
          withEscapeScript(
            `window.escSeen = 0; ${target}.addEventListener('keydown', (e) => { if (e.key === 'Escape') { window.escSeen++; e.preventDefault() } })`,
          ),
        )
        await page.keyboard.press('Escape')
        await menu.waitForFunction(() => (window as unknown as { escSeen?: number }).escSeen === 1)
        await sleep(300)
        /* the overlay stays open, its key:Escape does not run, the player stays */
        expect(await page.$('[data-proto-overlay="menu"]')).not.toBeNull()
        expect(await current()).toBe('HOME')
        expect(await page.evaluate(() => (window as unknown as Fixture).playerClosed)).toBe(false)
      })

    it('still closes the overlay when a screen script sees Escape but leaves it', async () => {
      await openMenu(
        withEscapeScript(
          `window.escSeen = 0; document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.escSeen++ })`,
        ),
      )
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('[data-proto-overlay]'))
      await sleep(300)
      expect(await current()).toBe('HOME')
    })

    /* only the top screen takes input: the screen an overlay covers stays put */
    const COVERED: Canvas = {
      ...CANVAS,
      frames: [
        frame(
          'home',
          `<button id="help" data-doop-on="click" data-doop-action="overlay:menu">Help</button>
           <div data-doop-on="delay:800" data-doop-action="navigate:detail"></div>
           <div data-doop-on="key:k" data-doop-action="navigate:detail"></div>`,
        ),
        frame('detail', `<button id="back" data-doop-on="click" data-doop-action="back">Back</button>`, 500),
        frame(
          'menu',
          `<button id="close" data-doop-on="click" data-doop-action="close-overlay">Close</button>
           <button id="more" data-doop-on="click" data-doop-action="overlay:sheet">More</button>
           <div data-doop-on="key:k" data-doop-action="close-overlay"></div>`,
          1000,
        ),
        frame(
          'sheet',
          `<button id="done" data-doop-on="click" data-doop-action="close-overlay">Done</button>
           <div data-doop-on="key:k" data-doop-action="close-overlay"></div>`,
          1500,
        ),
      ],
    }
    const focusedScreen = () =>
      page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.doopProtoFrame)
    /* a wait that, when it never comes true, says where the focus and the overlays are */
    async function waitFor(label: string, check: () => boolean) {
      try {
        await page.waitForFunction(check)
      } catch (error) {
        const state = await page
          .evaluate(() => ({
            active: (document.activeElement as HTMLElement | null)?.outerHTML.slice(0, 120),
            overlays: [...document.querySelectorAll('[data-proto-overlay]')].map((el) =>
              el.getAttribute('data-proto-overlay'),
            ),
            current: document.querySelector('[data-proto-current]')?.textContent,
            messages: (window as unknown as Fixture).messages.map((m) => m.type).slice(-40),
          }))
          .catch(() => 'unavailable')
        throw new Error(`${label}: ${String(error)}\n${JSON.stringify(state)}`, { cause: error })
      }
    }

    it('runs only the top screen’s delays and keys while an overlay is open', async () => {
      await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), COVERED)
      await page.evaluate(() => (window as unknown as Fixture).play('home'))
      const home = await screen('home')
      /* a real click focuses the screen that opens the overlay */
      await home.$eval('#help', (el) => (el as HTMLElement).focus())
      await clickUntil(home, '#help', async () => !!(await page.$('[data-proto-overlay="menu"]')))
      await screen('menu')
      /* home's delay comes due under the overlay and does nothing */
      await sleep(1000)
      expect(await current()).toBe('HOME')
      expect(await page.$('[data-proto-overlay="menu"]')).not.toBeNull()

      /* the key goes to the menu on top, not to home, which held the focus */
      await page.keyboard.press('k')
      await page.waitForFunction(() => !document.querySelector('[data-proto-overlay]'))
      /* had home taken the key too, its navigation would have reached the page by now */
      await frameBarrier(page, 'iframe[data-doop-proto-frame="home"]')
      expect(await current()).toBe('HOME')
    })

    it('hands the focus back to the uncovered screen as nested overlays close', async () => {
      await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), COVERED)
      await page.evaluate(() => (window as unknown as Fixture).play('home'))
      const home = await screen('home')
      await home.$eval('#help', (el) => (el as HTMLElement).focus())
      await clickUntil(home, '#help', async () => !!(await page.$('[data-proto-overlay="menu"]')))
      const menu = await screen('menu')
      await waitFor(
        'menu focused',
        () => (document.activeElement as HTMLElement | null)?.dataset.doopProtoFrame === 'menu',
      )
      await clickUntil(menu, '#more', async () => !!(await page.$('[data-proto-overlay="sheet"]')))
      await screen('sheet')
      await waitFor(
        'sheet focused',
        () => (document.activeElement as HTMLElement | null)?.dataset.doopProtoFrame === 'sheet',
      )
      await page.keyboard.press('k')
      await waitFor('sheet closed', () => !document.querySelector('[data-proto-overlay="sheet"]'))
      await expect.poll(focusedScreen).toBe('menu')
      await page.keyboard.press('k')
      await waitFor('menu closed', () => !document.querySelector('[data-proto-overlay]'))
      await expect.poll(focusedScreen).toBe('home')
      expect(await current()).toBe('HOME')
    })

    it('starts the delays of a live edit', async () => {
      const home = await start()
      /* the runtime is on once a click takes: an overlay opens */
      await clickUntil(home, '#help', async () => !!(await page.$('[data-proto-overlay="menu"]')))
      await page.$eval('[data-proto-scrim]', (el) => (el as HTMLElement).click())
      await page.waitForFunction(() => !document.querySelector('[data-proto-overlay]'))
      await page.evaluate(() =>
        (window as unknown as Fixture).editFrame(
          'home',
          '<!doctype html><html><head></head><body><button id="wait" data-doop-on="delay:100" data-doop-action="navigate:detail">Wait</button></body></html>',
        ),
      )
      await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'DETAIL')
    })
  })

  it('plays a neutral mount at crisp native density, not a stretched 1× bitmap (CHE-12365)', async () => {
    const mountFrame: Frame = {
      ...frame('live', ''),
      html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${fixtureUrl('neutralMountPage.html')}"></head><body></body></html>`,
    }
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), {
      ...CANVAS,
      frames: [mountFrame],
    } as never)
    /* Fit never enlarges a screen past its design size (upstream #717): Fit width scales it up */
    await page.evaluate(() => {
      localStorage.setItem('doop:proto-scaling', 'fit-width')
      ;(window as unknown as Fixture).play('live')
    })
    const handle = await page.waitForSelector('[data-prototype-player] iframe[data-testid="neutral-extension-mount"]')
    const info = await handle!.evaluate((el) => {
      const cs = getComputedStyle(el)
      return { transform: cs.transform, zoom: cs.zoom, width: el.getBoundingClientRect().width }
    })
    await page.evaluate(() => localStorage.removeItem('doop:proto-scaling'))
    /* Fit width lays a 400×300 frame across the 1000px player: it must be scaled up */
    expect(info.width).toBeGreaterThan(400)
    expect(info.transform).toBe('none')
    expect(Number(info.zoom)).toBeGreaterThan(1)
    expect(Math.abs(Number(info.zoom) * 400 - info.width)).toBeLessThan(2)
  })

  it('previews a mounted screen: Ready on mount:ready, taps reach it in Interact, Inspect picks a layer and its line, samples and Reset drive its session', async () => {
    const mountFrame: Frame = {
      ...frame('live', ''),
      html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${fixtureUrl('neutralMountPage.html')}?caps=session"></head><body></body></html>`,
    }
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), {
      ...CANVAS,
      frames: [mountFrame],
    } as never)
    await page.evaluate(() => (window as unknown as Fixture).play('live'))
    await page.waitForSelector('[data-mount-preview][data-preview-status="ready"]')
    const handle = await page.waitForSelector('[data-preview-role="live"]')
    const mount = (await handle!.contentFrame())!
    const status = () => page.$eval('[data-preview-statusline]', (el) => el.getAttribute('aria-label') ?? '')
    const buttons = () =>
      page.$$eval('[data-preview-controls] button', (els) => els.map((el) => el.textContent?.trim() ?? ''))
    const press = (label: string) =>
      page.$$eval(
        '[data-preview-controls] button',
        (els, l) => (els.find((el) => el.textContent?.trim() === l) as HTMLElement).click(),
        label,
      )
    /* the centre of the page's button, in the player's coordinates */
    const cta = async () => {
      const box = (await handle!.boundingBox())!
      const r = await mount.$eval('#cta', (el) => el.getBoundingClientRect().toJSON() as DOMRect)
      const scale = box.width / 400
      return { x: box.x + (r.x + r.width / 2) * scale, y: box.y + (r.y + r.height / 2) * scale }
    }
    const clicks = () => mount.evaluate(() => (window as unknown as { ctaClicks?: number }).ctaClicks ?? 0)
    const sessions = () => mount.evaluate(() => (window as unknown as { sessionLog: (string | null)[] }).sessionLog)

    expect(await status()).toContain('Ready')
    expect(await page.$eval('[data-mount-preview]', (el) => (el as HTMLElement).dataset.previewMode)).toBe('interact')
    expect(await page.$('[data-preview-shield]')).toBeNull()
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[data-preview-controls] button')].some((b) => b.textContent === 'Not claimed'),
    )

    /* Interact: nothing over the screen, the tap is the page's own, and the sample picker follows its session */
    let at = await cta()
    await page.mouse.click(at.x, at.y)
    await mount.waitForFunction(() => (window as unknown as { ctaClicks?: number }).ctaClicks === 1)
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[data-preview-controls] button')].some((b) => b.textContent === 'Claimed'),
    )

    /* Reset: the first state, through the session channel */
    await press('Reset')
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[data-preview-controls] button')].some((b) => b.textContent === 'Not claimed'),
    )
    expect(await sessions()).toEqual([null])

    /* a sample: the menu names the screen's own states and sends the one picked */
    /* a Radix menu opens on a real pointer press */
    const trigger = (await page.$$('[data-preview-controls] button')).at(2)!
    expect(await trigger.evaluate((el) => el.textContent)).toBe('Not claimed')
    await trigger.click()
    const claimed = await page.waitForSelector('[role="menuitemradio"]::-p-text(Claimed)')
    await claimed!.click()
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[data-preview-controls] button')].some((b) => b.textContent === 'Claimed'),
    )
    expect(await sessions()).toEqual([null, '{"claimed":true}'])

    /* Inspect: a shield takes the click, picks the layer under it and shows its line; the screen gets no tap */
    await press('Inspect')
    await page.waitForSelector('[data-preview-shield]')
    at = await cta()
    await page.mouse.click(at.x, at.y)
    await page.waitForSelector('[data-preview-selected="cta"]')
    await page.waitForSelector('[data-preview-hit]')
    expect(await page.$eval('[data-preview-hit]', (el) => el.textContent)).toContain('Button line')
    expect(await clicks()).toBe(1)

    /* back to Interact: the shield is gone and the screen takes taps again */
    await press('Interact')
    expect(await page.$('[data-preview-shield]')).toBeNull()
    /* the Inspect column closed, so the screen moved back: aim at the button where it is now */
    await page.waitForFunction(() => !document.querySelector('[data-proto-side] *'))
    at = await cta()
    await page.mouse.click(at.x, at.y)
    await mount.waitForFunction(() => (window as unknown as { ctaClicks?: number }).ctaClicks === 2)
    expect(await buttons()).toContain('Reset')
  })

  it('opens and closes Comments from one button, and hands the focus back to it', async () => {
    await page.evaluate((canvas) => (window as unknown as Fixture).seed(canvas), CANVAS as never)
    await page.evaluate(() => (window as unknown as Fixture).play('a'))
    const toggle = (await page.waitForSelector('[data-proto-comments-toggle]'))!
    expect(await page.$('[data-proto-comments-panel]')).toBeNull()
    await toggle.click()
    await page.waitForSelector('[data-proto-comments-panel]')
    expect(await toggle.evaluate((el) => el.getAttribute('aria-pressed'))).toBe('true')
    await toggle.click()
    expect(await page.$('[data-proto-comments-panel]')).toBeNull()
    await toggle.click()
    const close = (await page.waitForSelector('[data-proto-comments-panel] button'))!
    await close.click()
    expect(await page.$('[data-proto-comments-panel]')).toBeNull()
    expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-proto-comments-toggle'))).toBe(true)
  })

  const mountSel = '[data-prototype-player] iframe[data-testid="neutral-extension-mount"]'
  const navDetail = {
    type: 'doop:proto-action',
    interaction: { action: 'navigate', target: 'detail', transition: 'instant', duration: 0 },
  }
  const deskVp = { width: 1440, height: 813, deviceScaleFactor: 2 }
  /* the room a mounted screen gets: the stage between the player's bar and its pager (upstream #695, #714),
     less its control bar below (64), the corner pill above (16) and 16 a side */
  const mountRoom = () =>
    page.$eval('[data-proto-stage]', (s) => ({ width: s.clientWidth - 32, height: s.clientHeight - 16 - 64 }))
  const startDailyMount = async (query = '') => {
    const html = `<!doctype html><html><head><meta name="doop-extension-mount" content="${fixtureUrl('neutralMountPage.html')}${query}"></head><body></body></html>`
    const detailHtml =
      '<div style="height:100vh;background:#1d3557"><button id="back" data-doop-on="click" data-doop-action="back">Back</button></div>'
    const canvas = {
      ...CANVAS,
      frames: [
        { ...frame('daily', ''), name: 'Daily Check-in', width: 375, height: 810, html },
        { ...frame('detail', detailHtml, 500), width: 375, height: 810 },
      ],
    } as never
    await page.setViewport(deskVp)
    await page.evaluate((c) => {
      localStorage.setItem('doop:proto-scaling', 'fit')
      ;(window as unknown as Fixture).seed(c)
      ;(window as unknown as Fixture).play('daily')
    }, canvas)
  }
  const reopenDaily = async () => {
    await page.waitForFunction(() => (window as unknown as Fixture).playerClosed)
    await page.evaluate(
      () => (((window as unknown as Fixture).playerClosed = false), (window as unknown as Fixture).play('daily')),
    )
  }
  const wireMount = async (styled: boolean) => {
    const mount = (await (await page.waitForSelector(mountSel))!.contentFrame())!
    await mount.waitForSelector('#cta')
    await mount.evaluate(
      (msg, paint) => {
        if (paint) {
          document.documentElement.style.cssText = document.body.style.cssText =
            'margin:0;width:100%;height:100%;overflow:hidden;background:#1e3a5f'
          document.getElementById('root')!.style.cssText =
            'position:relative;width:100%;height:100%;background:linear-gradient(#2b2448,#1d3557,#264653);box-sizing:border-box;border:6px solid #e63946'
          document.getElementById('cta')!.style.cssText =
            'position:absolute;left:16px;right:16px;bottom:20px;top:auto;width:auto;height:52px;background:#f4a261;border:0'
        }
        document.getElementById('cta')!.onclick = () => window.parent.postMessage(msg, '*')
      },
      navDetail,
      styled,
    )
    return mount
  }
  async function pickScaling(label: string) {
    await page.click('[aria-label="Scaling"]')
    await page.waitForSelector('[data-proto-menu]')
    await page.$$eval(
      '[data-proto-menu] [role="menuitemradio"]',
      (items, target) => (items.find((item) => item.textContent === target) as HTMLElement | undefined)?.click(),
      label,
    )
    await page.waitForFunction(() => !document.querySelector('[data-proto-menu]'))
    await sleep(60)
  }

  /* the screen's part of the player, as the person sees it. The clip lies inside the viewport, so it is
     captured as it is: capturing beyond the viewport (puppeteer's default for a clip) makes Chromium emulate
     other device metrics for the capture, and a click sent before it puts them back lands at device-pixel
     scale, half the point at deviceScaleFactor 2, off the control it aims at (RC-239) */
  async function screenShot(frameId = 'daily') {
    const clip = await page.$eval(`[data-proto-screen="${frameId}"]`, (s) => {
      const p = s.closest('[data-proto-stage]')!.getBoundingClientRect()
      const r = s.firstElementChild!.getBoundingClientRect()
      const x = Math.max(0, Math.round(Math.max(p.left, r.left)))
      const y = Math.max(0, Math.round(Math.max(p.top, r.top)))
      const width = Math.round(Math.min(p.right, r.right)) - x
      const height = Math.round(Math.min(p.bottom, r.bottom)) - y
      return { x, y, width, height }
    })
    return page.screenshot({ clip, captureBeyondViewport: false })
  }
  /* Fit width, scrolled to the end: where Daily Check-in's bottom control sits */
  const scrollDailyToEnd = () =>
    page.$eval('[data-proto-screen="daily"]', (s) => {
      s.scrollTo(0, s.scrollHeight)
      const b = s.firstElementChild!.getBoundingClientRect()
      const p = s.closest('[data-proto-stage]')!.getBoundingClientRect()
      /* scrolled to its end, the screen's bottom sits on the control bar's room, not under the bar */
      const roomBottom = p.bottom - parseFloat(getComputedStyle(s).paddingBottom)
      const ok = s.scrollTop > 0 && Math.abs(b.bottom - roomBottom) <= 2
      return { ok, x: b.left + b.width / 2, y: b.top + b.height * ((810 - 46) / 810) }
    })

  /* Fit width: the screen's layout settles (no size or scroll room change for 10 frames), it is scrolled to its end
     once, and later read back without scrolling again, so a scroll reset in between fails the check instead of being
     scrolled away (RC-53, RC-196) */
  const daily = '[data-proto-screen="daily"]'
  const settleScreen = () =>
    page.$eval(
      daily,
      (s) =>
        new Promise<void>((resolve) => {
          const size = () =>
            `${s.scrollHeight} ${s.clientHeight} ${s.firstElementChild!.getBoundingClientRect().height}`
          let last = ''
          let still = 0
          const tick = () => {
            const now = size()
            still = now === last ? still + 1 : 0
            last = now
            if (still >= 10) resolve()
            else requestAnimationFrame(tick)
          }
          tick()
        }),
    )
  const scrollToEndOnce = () => page.$eval(daily, (s) => (s.scrollTo(0, s.scrollHeight), s.scrollTop))
  const ctaAtEnd = () =>
    page.$eval(daily, (s) => {
      const b = s.firstElementChild!.getBoundingClientRect()
      const p = s.closest('[data-proto-stage]')!.getBoundingClientRect()
      /* scrolled to its end, the screen's bottom sits on the control bar's room, not under the bar */
      const roomBottom = p.bottom - parseFloat(getComputedStyle(s).paddingBottom)
      const y = b.top + b.height * ((810 - 46) / 810)
      const atEnd = s.scrollTop > 0 && Math.abs(b.bottom - roomBottom) <= 2
      return { ok: atEnd && y > p.top && y < roomBottom, top: s.scrollTop, x: b.left + b.width / 2, y }
    })

  it('catches a Fit width scroll reset after the one scroll: the RC-53 check fails (negative control)', async () => {
    try {
      await startDailyMount()
      await wireMount(true)
      await pickScaling('Fit width')
      await settleScreen()
      /* the first scroll to the end is thrown back to the top, as a reset would */
      await page.$eval(daily, (s) => {
        const reset = () => {
          if (s.scrollTop === 0) return
          s.removeEventListener('scroll', reset)
          requestAnimationFrame(() => (s.scrollTop = 0))
        }
        s.addEventListener('scroll', reset)
      })
      expect(await scrollToEndOnce()).toBeGreaterThan(0)
      await sleep(50)
      await page.screenshot()
      const cta = await ctaAtEnd()
      expect(cta.top).toBe(0)
      expect(cta.ok).toBe(false)
    } finally {
      await page.evaluate(() => localStorage.removeItem('doop:proto-scaling'))
    }
  })

  it('renders a 375×810 mounted screen without blank clipping across 3 full cycles of modes, navigation, resize and reopen (RC-53)', async () => {
    const expectPainted = async (frameId = 'daily') => {
      const png = await screenShot(frameId)
      const raw = await sharp(png).ensureAlpha().raw().toBuffer()
      let white = 0
      for (let i = 0; i < raw.length; i += 36) if (raw[i]! >= 250 && raw[i + 1]! >= 250 && raw[i + 2]! >= 250) white++
      expect(raw.length ? white / Math.ceil(raw.length / 36) : 1).toBeLessThan(0.05)
    }

    try {
      await startDailyMount()
      await wireMount(true)
      for (let cycle = 0; cycle < 3; cycle++) {
        await pickScaling('Fit width and height')
        const fit = await page.$eval('[data-proto-screen="daily"]', (s) => {
          const p = s.closest('[data-prototype-player]')!.getBoundingClientRect()
          const b = s.firstElementChild!.getBoundingClientRect()
          const f = s.querySelector('iframe')!.getBoundingClientRect()
          const inside = b.left >= p.left && b.top >= p.top && b.right <= p.right + 1 && b.bottom <= p.bottom + 1
          return inside && Math.abs(f.width - b.width) <= 2 && Math.abs(f.height - b.height) <= 2
        })
        expect(fit).toBe(true)
        await expectPainted()

        await pickScaling('Fit width')
        await expectPainted()
        await settleScreen()
        expect(await scrollToEndOnce()).toBeGreaterThan(0)
        await sleep(50)
        await expectPainted()
        /* still at its end after the screenshot, CTA in view: click it where it is, without scrolling again */
        const cta = await ctaAtEnd()
        expect(cta).toMatchObject({ ok: true })

        await page.mouse.click(cta.x, cta.y)
        await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'DETAIL')
        const detail = await screen('detail')
        await expectPainted('detail')
        await clickUntil(detail, '#back', async () => (await current()) === 'Daily Check-in')
        await wireMount(true)
        await sleep(50)
        await expectPainted()

        await pickScaling('Fill screen')
        const fill = await page.$eval(
          '[data-proto-screen="daily"]',
          (s, room) => {
            const p = s.closest('[data-prototype-player]')!.getBoundingClientRect()
            const b = s.firstElementChild!.getBoundingClientRect()
            return b.width >= room.width && b.height >= room.height && b.top < p.top
          },
          await mountRoom(),
        )
        expect(fill).toBe(true)
        await expectPainted()
        const room = await mountRoom()
        const fixed = [
          ['Actual size (100%)', [375, 810]],
          ['Responsive', [room.width, room.height]],
        ] as const
        for (const [mode, box] of fixed) {
          await pickScaling(mode)
          const got = await page.$eval('[data-proto-screen="daily"] > div', (el) => {
            const r = el.getBoundingClientRect()
            return [Math.round(r.width), Math.round(r.height)]
          })
          expect(got).toEqual(box)
          await expectPainted()
        }
        await pickScaling('Fill screen')
        for (const vp of [{ width: 375, height: 810, deviceScaleFactor: 2 }, deskVp]) {
          await page.setViewport(vp)
          await sleep(60)
          await expectPainted()
        }
        await page.click('[aria-label="Exit prototype"]')
        await reopenDaily()
        await wireMount(true)
        await sleep(50)
        await expectPainted()
      }
    } finally {
      await page.evaluate(() => localStorage.removeItem('doop:proto-scaling'))
    }
  })

  it('takes one Fit-width click to Detail straight after a screenshot of the 375×810 screen (RC-239)', async () => {
    try {
      await startDailyMount()
      await wireMount(true)
      await pickScaling('Fit width')
      const cta = await scrollDailyToEnd()
      expect(cta.ok).toBe(true)
      /* two checks of the scrolled screen in a row, as a cycle takes them: two captures beyond the viewport
         left the next click landing at half its point on #root, every time; CI's timing did it with fewer */
      await screenShot()
      await screenShot()
      await page.mouse.click(cta.x, cta.y)
      await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'DETAIL')
    } finally {
      await page.evaluate(() => localStorage.removeItem('doop:proto-scaling'))
    }
  })

  it('keeps hidden booting mounts inert and loading feedback centered until mount:ready (RC-53)', async () => {
    try {
      await startDailyMount('?neverReady=1')
      const firstMount = await wireMount(false)
      const ctaPt = await page.$eval('[data-proto-screen="daily"] > div', (el) => {
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width * (100 / 375), y: r.top + r.height * (144 / 810) }
      })
      /* hidden control clicks and premature mount actions must not navigate before mount:ready */
      expect(await page.$eval(mountSel, (el) => (el as HTMLIFrameElement).inert)).toBe(true)
      await page.mouse.click(ctaPt.x, ctaPt.y)
      await firstMount.evaluate((msg) => window.parent.postMessage(msg, '*'), navDetail)
      await sleep(80)
      expect(await current()).toBe('Daily Check-in')
      for (const mode of [null, 'Fit width', 'Fill screen', 'Fit width and height'] as const) {
        if (mode) await pickScaling(mode)
        const centered = await page.$eval('[data-testid="proto-mount-loading"]', (el) => {
          const l = (el.firstElementChild ?? el).getBoundingClientRect()
          const vp = el.closest('[data-prototype-player]')!.getBoundingClientRect()
          const ok = l.width > 0 && l.left >= vp.left && l.top >= vp.top && l.right <= vp.right && l.bottom <= vp.bottom
          return (
            ok &&
            (el.textContent ?? '').includes('Loading') &&
            Math.abs(l.top + l.height / 2 - (vp.top + vp.height / 2)) < 20
          )
        })
        expect(centered).toBe(true)
      }
      /* Escape still closes the player while a mount is loading; reopening stays inert until mount:ready */
      await page.keyboard.press('Escape')
      await reopenDaily()
      const mount = await wireMount(false)
      const readyMsg = {
        protocol: 'doop-mount/v1',
        type: 'mount:ready',
        preview: 'fixture',
        viewport: { width: 375, height: 810 },
      }
      await mount.evaluate((m) => window.parent.postMessage(m, '*'), readyMsg)
      await page.waitForFunction(() => !document.querySelector('[data-testid="proto-mount-loading"]'))
      const ready = await page.$eval(mountSel, (el) => [(el as HTMLIFrameElement).inert, getComputedStyle(el).opacity])
      expect(ready).toEqual([false, '1'])
      await page.mouse.click(ctaPt.x, ctaPt.y)
      await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'DETAIL')
    } finally {
      await page.evaluate(() => localStorage.removeItem('doop:proto-scaling'))
    }
  })

  it('keeps viewportCrop canvas mounts at 1:1 native backing pixels across Fit, Fit width, Fill, DPR 1/2, resize and scroll (RC-194)', async () => {
    const readMetrics = () =>
      page.$eval('[data-proto-screen="daily"]', (s) => {
        const box = s.querySelector<HTMLElement>('[data-mount-preview="daily"]')!
        const iframe = s.querySelector<HTMLIFrameElement>('iframe[data-preview-role="live"]')!
        const win = iframe.contentWindow as
          | (Window & {
              __fixtureCanvas?: HTMLCanvasElement
              cropLog?: Array<{
                crop: { x: number; y: number; scale: number; baseWidth?: number; baseHeight?: number } | null
              }>
            })
          | null
        const canvas = win?.__fixtureCanvas
        const cs = getComputedStyle(iframe)
        const bR = box.getBoundingClientRect()
        const iR = iframe.getBoundingClientRect()
        const pR = s.closest('[data-proto-stage]')!.getBoundingClientRect()
        const visLeft = Math.max(bR.left, pR.left)
        const visTop = Math.max(bR.top, pR.top)
        const visRight = Math.min(bR.right, pR.right)
        const visBottom = Math.min(bR.bottom, pR.bottom)
        return {
          dpr: window.devicePixelRatio,
          zoom: cs.zoom,
          transform: cs.transform,
          box: { w: bR.width, h: bR.height },
          iframe: { left: iR.left - bR.left, top: iR.top - bR.top, w: iR.width, h: iR.height },
          coversVisible:
            iR.left <= visLeft + 1 && iR.top <= visTop + 1 && iR.right >= visRight - 1 && iR.bottom >= visBottom - 1,
          canvas: canvas ? { w: canvas.width, h: canvas.height } : null,
          lastCrop: win?.cropLog?.at(-1)?.crop ?? null,
        }
      })

    const waitSharp = async (expectedScale: number) => {
      await page.waitForFunction(
        (scale) => {
          const iframe = document.querySelector<HTMLIFrameElement>(
            '[data-proto-screen="daily"] iframe[data-preview-role="live"]',
          )
          const win = iframe?.contentWindow as
            (Window & { __fixtureCanvas?: HTMLCanvasElement; drawnCrop?: { scale: number } | null }) | null
          const c = win?.__fixtureCanvas
          if (!iframe || !c) return false
          const r = iframe.getBoundingClientRect()
          const dpr = window.devicePixelRatio || 1
          const ratioW = c.width / (r.width * dpr)
          const ratioH = c.height / (r.height * dpr)
          const cropOk = Math.abs(scale - 1) < 1e-4 ? win.drawnCrop === null : !!win.drawnCrop
          return cropOk && Math.abs(ratioW - 1) < 0.03 && Math.abs(ratioH - 1) < 0.03
        },
        { timeout: 6000 },
        expectedScale,
      )
    }

    try {
      for (const vp of [
        { width: 1440, height: 813, deviceScaleFactor: 1 },
        { width: 1440, height: 813, deviceScaleFactor: 2 },
      ]) {
        await startDailyMount('?canvas=1&caps=viewportCrop,session')
        await page.setViewport(vp)
        await page.waitForSelector('[data-mount-preview][data-preview-status="ready"]')

        /* Fit width and height (downscale < 1) */
        await pickScaling('Fit width and height')
        const fitScale = (await mountRoom()).height / 810
        await waitSharp(fitScale)
        const fit = await readMetrics()
        expect(fit.zoom).toBe('1')
        expect(fit.transform).toBe('none')
        expect(fit.coversVisible).toBe(true)
        expect(fit.canvas!.w).toBeCloseTo(fit.iframe.w * vp.deviceScaleFactor, -1)
        expect(fit.canvas!.h).toBeCloseTo(fit.iframe.h * vp.deviceScaleFactor, -1)
        expect(fit.lastCrop?.scale).toBeCloseTo(fitScale, 3)

        /* Fit width (upscale ~3.75×): top and scrolled bottom both 1:1 native backing pixels within 4096 px */
        await pickScaling('Fit width')
        await waitSharp(1408 / 375)
        const fwTop = await readMetrics()
        expect(fwTop.zoom).toBe('1')
        expect(fwTop.transform).toBe('none')
        expect(fwTop.coversVisible).toBe(true)
        expect(fwTop.canvas!.w).toBeLessThanOrEqual(4096)
        expect(fwTop.canvas!.h).toBeLessThanOrEqual(4096)
        expect(Math.abs(fwTop.canvas!.w / (fwTop.iframe.w * vp.deviceScaleFactor) - 1)).toBeLessThan(0.03)
        expect(Math.abs(fwTop.canvas!.h / (fwTop.iframe.h * vp.deviceScaleFactor) - 1)).toBeLessThan(0.03)

        await page.$eval('[data-proto-screen="daily"]', (s) => s.scrollTo(0, s.scrollHeight))
        await sleep(150)
        await waitSharp(1408 / 375)
        const fwBottom = await readMetrics()
        expect(fwBottom.coversVisible).toBe(true)
        expect(fwBottom.canvas!.h).toBeLessThanOrEqual(4096)
        expect(Math.abs(fwBottom.canvas!.h / (fwBottom.iframe.h * vp.deviceScaleFactor) - 1)).toBeLessThan(0.03)

        /* Fill screen (intentional centred crop, 1:1 native backing pixels) */
        await pickScaling('Fill screen')
        await waitSharp(1408 / 375)
        const fill = await readMetrics()
        expect(fill.zoom).toBe('1')
        expect(fill.transform).toBe('none')
        expect(fill.coversVisible).toBe(true)
        expect(fill.canvas!.w).toBeLessThanOrEqual(4096)
        expect(fill.canvas!.h).toBeLessThanOrEqual(4096)
        expect(Math.abs(fill.canvas!.w / (fill.iframe.w * vp.deviceScaleFactor) - 1)).toBeLessThan(0.03)
        expect(Math.abs(fill.canvas!.h / (fill.iframe.h * vp.deviceScaleFactor) - 1)).toBeLessThan(0.03)
        expect(fill.lastCrop!.y).toBeGreaterThan(0)

        /* Narrow resize and back to Actual size (100%) clears the crop cleanly */
        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: vp.deviceScaleFactor })
        await sleep(120)
        const narrow = await readMetrics()
        expect(narrow.coversVisible).toBe(true)
        await pickScaling('Actual size (100%)')
        await waitSharp(1)
        const actual = await readMetrics()
        expect(actual.lastCrop).toBeNull()
        expect(actual.canvas).toEqual({ w: 375 * vp.deviceScaleFactor, h: 810 * vp.deviceScaleFactor })
      }
    } finally {
      await page.evaluate(() => localStorage.removeItem('doop:proto-scaling'))
    }
  })

  describe('frame menu and comments', () => {
    const current = () => page.$eval('[data-proto-current]', (el) => el.textContent)

    it('jumps to any frame from the menu, and Back returns', async () => {
      await page.evaluate((canvas) => {
        const w = window as unknown as Fixture
        w.seed(canvas)
        w.play('home')
      }, CANVAS)
      await screen('home')
      await page.click('[data-proto-frame-menu]')
      await page.waitForSelector('[data-proto-jump="detail"]')
      const listed = await page.$$eval('[data-proto-jump]', (items) => items.map((i) => i.textContent))
      expect(listed).toEqual(['HOME', 'DETAIL', 'MENU'])
      await page.click('[data-proto-jump="detail"]')
      await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'DETAIL')
      await screen('detail')
      await page.click('[aria-label="Back"]')
      await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'HOME')
      expect(await current()).toBe('HOME')
    })

    it('steps through the page with the pager, and a click around the screen hides the UI', async () => {
      await page.evaluate((canvas) => {
        const w = window as unknown as Fixture
        w.seed(canvas)
        w.play('home')
      }, CANVAS)
      await screen('home')
      const count = () => page.$eval('[data-proto-count]', (el) => el.textContent)
      expect(await count()).toBe('1 / 3')
      expect(await page.$eval('[aria-label="Previous frame"]', (el) => (el as HTMLButtonElement).disabled)).toBe(true)
      await page.click('[aria-label="Next frame"]')
      await page.waitForFunction(() => document.querySelector('[data-proto-count]')?.textContent === '2 / 3')
      expect(await current()).toBe('DETAIL')
      await page.click('[aria-label="Next frame"]')
      await page.waitForFunction(() => document.querySelector('[data-proto-count]')?.textContent === '3 / 3')
      expect(await page.$eval('[aria-label="Next frame"]', (el) => (el as HTMLButtonElement).disabled)).toBe(true)
      await page.click('[aria-label="Previous frame"]')
      await page.waitForFunction(() => document.querySelector('[data-proto-count]')?.textContent === '2 / 3')
      /* the screen stepped to takes the keys, not the pager's button */
      await page.waitForFunction(() => document.activeElement?.matches('iframe[data-doop-proto-frame="detail"]'))

      /* the letterbox around the 400x300 screen, then back */
      const stage = (await page.$eval('[data-proto-stage]', (el) => {
        const r = el.getBoundingClientRect()
        return { x: r.left + 5, y: r.top + r.height / 2 }
      }))!
      const screenBox = () =>
        page.$eval('[data-proto-screen="detail"] > div', (el) => JSON.stringify(el.getBoundingClientRect()))
      const before = await screenBox()
      const shown = () =>
        page.$$eval('[data-proto-bar], [data-proto-pager]', (els) =>
          els.map((el) => getComputedStyle(el).visibility === 'visible'),
        )
      await page.mouse.click(stage.x, stage.y)
      await page.waitForFunction(() =>
        [...document.querySelectorAll('[data-proto-bar], [data-proto-pager]')].every(
          (el) => getComputedStyle(el).visibility === 'hidden',
        ),
      )
      /* the UI keeps its room: the screen neither moves nor rescales */
      expect(await screenBox()).toBe(before)
      /* where the bar was brings it back, for a screen with no space around it */
      await page.mouse.click(500, BAR / 2)
      await page.waitForFunction(() =>
        [...document.querySelectorAll('[data-proto-bar], [data-proto-pager]')].every(
          (el) => getComputedStyle(el).visibility === 'visible',
        ),
      )
      expect(await shown()).toEqual([true, true])
    })

    it('hands the keys to the screen stepped to when the step is pressed as the last screen appears', async () => {
      await page.evaluate((canvas) => {
        const w = window as unknown as Fixture
        w.seed(canvas)
        w.play('home')
      }, CANVAS)
      await screen('home')
      await page.click('[aria-label="Next frame"]')
      await page.waitForFunction(() => document.activeElement?.matches('iframe[data-doop-proto-frame="detail"]'))
      /* Previous is pressed in the turn MENU is put on screen, which is before
         the player has switched MENU on: a mutation observer answers the render
         that shows it, ahead of that render's effects. MENU's switch then ran
         as the screen being left and took the step's hand-off with it, so no
         screen took the keys. */
      await page.evaluate(() => {
        const stage = document.querySelector('[data-proto-stage]')!
        const shown = new MutationObserver(() => {
          if (document.querySelector('[data-proto-screen="menu"]')?.getAttribute('data-proto-role') !== 'still') return
          shown.disconnect()
          document.querySelector<HTMLElement>('[aria-label="Previous frame"]')!.click()
          document.body.setAttribute('data-stepped-back', '')
        })
        shown.observe(stage, { subtree: true, attributes: true, attributeFilter: ['data-proto-role'] })
      })
      await page.click('[aria-label="Next frame"]')
      await page.waitForSelector('body[data-stepped-back]')
      await page.waitForFunction(() => document.querySelector('[data-proto-count]')?.textContent === '2 / 3')
      await page.waitForFunction(() => document.activeElement?.matches('iframe[data-doop-proto-frame="detail"]'))
    })

    it('pins a comment to the element clicked in comment mode, without playing it', async () => {
      await page.evaluate((canvas) => {
        const w = window as unknown as Fixture & { posted: { url: string; body: Record<string, unknown> }[] }
        w.posted = []
        const real = window.fetch.bind(window)
        window.fetch = (input, init) => {
          const url = String(input)
          if (url.includes('/comments') && init?.method === 'POST') {
            w.posted.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> })
            return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
          }
          return real(input, init)
        }
        w.seed(canvas)
        w.play('home')
      }, CANVAS)
      const home = await screen('home')
      await page.click('[data-proto-comments]')
      await page.waitForSelector('[data-proto-comment-surface]')
      const box = (await (await page.$('iframe[data-doop-proto-frame="home"]'))!.boundingBox())!
      const help = (await home.$eval('#help', (el) => {
        const r = el.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      })) as { x: number; y: number }
      /* the screen is drawn scaled: design px to the page's */
      const scale = box.width / 400
      await page.mouse.click(box.x + help.x * scale, box.y + help.y * scale)
      await page.waitForSelector('[data-proto-composer] textarea')
      /* "c" types into the comment; it does not leave comment mode */
      await page.type('[data-proto-composer] textarea', 'Nice copy')
      await page.keyboard.down('Control')
      await page.keyboard.press('Enter')
      await page.keyboard.up('Control')
      await page.waitForFunction(() => (window as unknown as { posted: unknown[] }).posted.length === 1)
      const [posted] = await page.evaluate(
        () => (window as unknown as { posted: { url: string; body: Record<string, unknown> }[] }).posted,
      )
      expect(posted!.url).toContain('/api/frames/home/comments')
      expect(posted!.body.text).toBe('Nice copy')
      expect(String(posted!.body.snippet)).toContain('Help')
      expect(await page.$('[data-proto-composer]')).toBeNull()
      /* the click commented: the Help overlay never opened */
      expect(await page.$('[data-proto-overlay]')).toBeNull()
      expect(await page.$('[data-proto-comment-surface]')).not.toBeNull()
      /* Esc leaves comment mode before it closes the player */
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('[data-proto-comment-surface]'))
      expect(await page.evaluate(() => (window as unknown as Fixture).playerClosed)).toBe(false)
    })

    it("leaves C to a screen's own key:c interaction, and switches comment mode otherwise", async () => {
      const keyed: Canvas = {
        ...CANVAS,
        frames: [
          frame(
            'home',
            `<button id="go">Go</button><div data-doop-on="key:c" data-doop-action="navigate:detail"></div>`,
          ),
          ...CANVAS.frames.slice(1),
        ],
      }
      await page.evaluate((canvas) => {
        const w = window as unknown as Fixture
        w.seed(canvas)
        w.play('home')
      }, keyed)
      await screen('home')
      await page.keyboard.press('c')
      await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'DETAIL')
      expect(await page.$('[data-proto-comment-surface]')).toBeNull()
      /* DETAIL has no key:c: C is comment mode */
      await screen('detail')
      await page.keyboard.press('c')
      await page.waitForSelector('[data-proto-comment-surface]')
    })

    it('scrolls a long screen under the comment cover', async () => {
      await page.evaluate((canvas) => {
        const w = window as unknown as Fixture
        w.seed(canvas)
        w.play('home')
      }, FLOW)
      const home = await screen('home')
      await page.click('[data-proto-comments]')
      const surface = (await (await page.waitForSelector('[data-proto-comment-surface]'))!.boundingBox())!
      await page.mouse.move(surface.x + 50, surface.y + 50)
      await page.mouse.wheel({ deltaY: 400 })
      await home.waitForFunction(() => window.scrollY > 0)
    })

    it('picking the screen under an open overlay closes the overlay', async () => {
      await page.evaluate((canvas) => {
        const w = window as unknown as Fixture
        w.seed(canvas)
        w.play('home')
      }, CANVAS)
      const home = await screen('home')
      await clickUntil(home, '#help', async () => !!(await page.$('[data-proto-overlay]')))
      await page.click('[data-proto-frame-menu]')
      await page.waitForSelector('[data-proto-jump="home"]')
      await page.click('[data-proto-jump="home"]')
      await page.waitForFunction(() => !document.querySelector('[data-proto-overlay]'))
      /* nothing was pushed: Back has nowhere to go */
      expect(await page.$eval('[aria-label="Back"]', (b) => (b as HTMLButtonElement).disabled)).toBe(true)
    })

    it("shows the screen's threads as pins in comment mode", async () => {
      const comment: ElementComment = {
        id: 'k1',
        canvasId: 'c',
        frameId: 'home',
        snippet: '',
        x: 200,
        y: 150,
        from: 'Ana',
        text: 'Too tight',
        at: 1,
      }
      await page.evaluate(
        (canvas, c) => {
          const w = window as unknown as Fixture
          w.seed(canvas)
          w.seedComments([c])
          w.play('home')
        },
        CANVAS,
        comment,
      )
      await screen('home')
      expect(await page.$('[title^="Ana: Too tight"]')).toBeNull()
      await page.click('[data-proto-comments]')
      const pin = await page.waitForSelector('[title^="Ana: Too tight"]')
      await pin!.click()
      await page.waitForFunction(() => document.body.textContent?.includes('Too tight'))
      expect(await page.$('[data-comment-popover]')).not.toBeNull()
    })
  })
})
