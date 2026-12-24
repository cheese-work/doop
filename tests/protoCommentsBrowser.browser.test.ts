import { beforeEach, describe, expect, it } from 'vitest'
import type { Frame as PuppeteerFrame, HTTPRequest, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import type { Canvas, ElementComment, Frame } from '../shared/types'

/* what tests/fixtures/prototype.html puts on window */
type Fixture = {
  fixtureReady: boolean
  playerClosed: boolean
  seed: (canvas: Canvas) => void
  play: (frameId: string) => void
  addComment: (c: ElementComment) => void
}
type Posted = { frameId: string; body: Record<string, unknown> }

const htmlFrame = (id: string, body: string, x = 0): Frame => ({
  id,
  canvasId: 'c',
  pageId: 'p',
  name: id.toUpperCase(),
  x,
  y: 0,
  width: 400,
  height: 300,
  html: `<!doctype html><html><head><style>*{margin:0}button{display:block;width:160px;height:60px}</style></head><body>${body}</body></html>`,
  createdAt: 0,
  updatedAt: 1,
  updatedBy: 'Test',
})

const canvasWith = (frames: Frame[], role?: Canvas['role']): Canvas => ({
  id: 'c',
  name: 'Prototype',
  pages: [{ id: 'p', name: 'Flow' }],
  frames,
  createdAt: 0,
  updatedAt: 0,
  ...(role ? { role } : {}),
})

const HOME = htmlFrame('home', `<button id="go" data-doop-on="click" data-doop-action="navigate:detail">Open</button>`)
const DETAIL = htmlFrame('detail', `<p>Detail</p>`, 500)
const SHOP = htmlFrame(
  'shop',
  `<button id="buy" data-doop-on="click" data-doop-action="navigate:detail">Buy</button>
   <button id="help" data-doop-on="click" data-doop-action="overlay:sheet">Help</button>`,
)
const SHEET = htmlFrame(
  'sheet',
  `<button id="pay" data-doop-on="click" data-doop-action="navigate:detail">Pay</button>`,
  1000,
)
const LIVE: Frame = {
  ...htmlFrame('live', ''),
  html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${fixtureUrl('neutralMountPage.html')}"></head><body></body></html>`,
}

/* RC-196: a comment is placed during playback, on the layer or element under one click that never reaches the screen */
describe.skipIf(!findBrowserPath())('prototype player comments', { timeout: 30_000 }, () => {
  const pages = pagePerTest()
  let page: Page
  let posted: Posted[]
  /* how the next comment POST is answered: held open, failed, or answered at once */
  let answer: 'ok' | 'fail' | 'hold'
  let held: HTTPRequest[]
  /* comments in Present are off until a browser opts in: every case here opts in but the one that proves it off */
  let optIn: { identifier: string }

  beforeEach(async () => {
    posted = []
    answer = 'ok'
    held = []
    page = await pages.open()
    await page.setViewport({ width: 1000, height: 700 })
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      const m = /\/api\/frames\/([^/]+)\/comments$/.exec(new URL(request.url()).pathname)
      if (!m || request.method() !== 'POST') return void request.continue()
      posted.push({ frameId: m[1]!, body: JSON.parse(request.postData() ?? '{}') as Record<string, unknown> })
      if (answer === 'hold') return void held.push(request)
      void request.respond({
        status: answer === 'ok' ? 200 : 500,
        contentType: 'application/json',
        body: JSON.stringify(answer === 'ok' ? { id: `c${posted.length}` } : { error: 'nope' }),
      })
    })
    optIn = await page.evaluateOnNewDocument(() => localStorage.setItem('doop:present-comments', 'on'))
    await page.goto(fixtureUrl('prototype.html'))
    await page.waitForFunction(() => (window as unknown as Fixture).fixtureReady)
  })

  async function play(canvas: Canvas, start: string) {
    await page.evaluate(
      (c, s) => {
        ;(window as unknown as Fixture).seed(c)
        ;(window as unknown as Fixture).play(s)
      },
      canvas as never,
      start,
    )
    await (await page.waitForSelector('[data-proto-comments-toggle]'))!.click()
    await page.waitForSelector('[data-proto-comments-panel]')
  }

  /* the screen's own runtime may take a click a moment before the player's hit test sees the shield */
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
  const current = () => page.$eval('[data-proto-current]', (el) => el.textContent)
  const screen = async (id: string) =>
    (await (await page.waitForSelector(`iframe[data-doop-proto-frame="${id}"]`))!.contentFrame())!

  const composer = () => page.waitForSelector('[data-proto-comments-panel] textarea')
  const post = () => page.waitForSelector('[data-proto-comments-panel] button::-p-text(Post)')

  it('pins a comment to the Compose layer under the click: the tap never reaches the screen, and its pin shows', async () => {
    await play(canvasWith([LIVE]), 'live')
    await page.waitForSelector('[data-mount-preview][data-preview-status="ready"]')
    const mount = (await (await page.waitForSelector('[data-preview-role="live"]'))!.contentFrame())!
    await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
    const shield = (await page.waitForSelector('[data-proto-comment-shield]'))!

    /* the CTA's centre, in the player's coordinates */
    const box = (await shield.boundingBox())!
    const r = await mount.$eval('#cta', (el) => el.getBoundingClientRect().toJSON() as DOMRect)
    const scale = box.width / 400
    await page.mouse.click(box.x + (r.x + r.width / 2) * scale, box.y + (r.y + r.height / 2) * scale)
    expect(await mount.evaluate(() => (window as unknown as { ctaClicks?: number }).ctaClicks ?? 0)).toBe(0)
    expect(await page.$('[data-proto-comment-shield]')).toBeNull()

    /* blank text sends nothing */
    await composer()
    expect(await (await post())!.evaluate((b) => (b as HTMLButtonElement).disabled)).toBe(true)
    await (await composer())!.type('Make the CTA louder')
    await (await post())!.click()
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments-panel] textarea'))
    expect(posted).toHaveLength(1)
    expect(posted[0]!.frameId).toBe('live')
    expect(posted[0]!.body).toMatchObject({ selector: 'mount:cta', text: 'Make the CTA louder' })
    const at = posted[0]!.body as { x: number; y: number }
    expect(Math.abs(at.x - (r.x + r.width / 2))).toBeLessThan(2)
    expect(Math.abs(at.y - (r.y + r.height / 2))).toBeLessThan(2)

    /* the room hands the stored comment back: a pin on the screen and a row in the list, and taps still go through */
    await page.evaluate((c) => (window as unknown as Fixture).addComment(c), {
      id: 'c1',
      canvasId: 'c',
      frameId: 'live',
      snippet: 'CTA',
      x: at.x,
      y: at.y,
      from: 'Tester',
      text: 'Make the CTA louder',
      at: 1,
    } as never)
    await page.waitForSelector('[data-preview-pin="c1"]')
    await page.waitForSelector('[data-proto-comment="c1"]')
    await page.mouse.click(box.x + (r.x + r.width / 2) * scale, box.y + (r.y + r.height / 2) * scale)
    await mount.waitForFunction(() => (window as unknown as { ctaClicks?: number }).ctaClicks === 1)
  })

  it('pins a comment to the HTML element under the click without running its interaction', async () => {
    await play(canvasWith([HOME, DETAIL]), 'home')
    await page.waitForSelector('iframe[data-doop-proto-frame="home"]')
    await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
    const shield = (await page.waitForSelector('[data-proto-comment-shield]'))!
    const box = (await shield.boundingBox())!
    const scale = box.width / 400
    /* #go sits at 0,0 and is 160×60 */
    await page.mouse.click(box.x + 80 * scale, box.y + 30 * scale)
    await (await composer())!.type('Rename this')
    await (await post())!.click()
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments-panel] textarea'))
    expect(posted).toHaveLength(1)
    expect(posted[0]!.frameId).toBe('home')
    expect(posted[0]!.body.selector).toBe('#go')
    expect(posted[0]!.body.snippet).toContain('id="go"')
    expect(await page.$eval('[data-proto-current]', (el) => el.textContent)).toBe('HOME')
  })

  it('sends once on a double submit, keeps the text when the post fails, and Escape cancels without leaving', async () => {
    await play(canvasWith([HOME, DETAIL]), 'home')
    await page.waitForSelector('iframe[data-doop-proto-frame="home"]')
    const place = async () => {
      await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
      const box = (await (await page.waitForSelector('[data-proto-comment-shield]'))!.boundingBox())!
      await page.mouse.click(box.x + 300, box.y + 200)
    }

    /* a failed post keeps the composer and its text for a retry */
    answer = 'fail'
    await place()
    await (await composer())!.type('First try')
    await (await post())!.click()
    await page.waitForSelector('[data-proto-comments-panel] button::-p-text(Post):not([disabled])')
    expect(await page.$eval('[data-proto-comments-panel] textarea', (el) => (el as HTMLTextAreaElement).value)).toBe(
      'First try',
    )

    /* the retry is held open: a second press sends nothing more */
    answer = 'hold'
    /* two presses in one task: the second comes before React has drawn the first's disabled button */
    await (await post())!.evaluate((b) => ((b as HTMLButtonElement).click(), (b as HTMLButtonElement).click()))
    await page.waitForFunction(() => document.querySelector('[data-proto-comments-panel] button[disabled]'))
    expect(posted).toHaveLength(2)
    expect(posted[1]!.body).toMatchObject({ selector: 'body', text: 'First try' })
    await held[0]!.respond({ status: 200, contentType: 'application/json', body: '{"id":"c2"}' })
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments-panel] textarea'))

    /* Escape while placing, then while writing: the comment is dropped, the player stays */
    await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
    await page.waitForSelector('[data-proto-comment-shield]')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[data-proto-comment-shield]'))
    await place()
    await composer()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments-panel] textarea'))
    expect(await page.evaluate(() => (window as unknown as Fixture).playerClosed)).toBe(false)
    expect(posted).toHaveLength(2)
  })

  it('shows an HTML screen’s pins on their elements, following a scroll inside the screen; a lost element has none', async () => {
    const tall = htmlFrame(
      'tall',
      `<div style="height:200px"></div><button data-doop-id="pay">Pay</button><div style="height:1000px"></div>`,
    )
    await play(canvasWith([tall]), 'tall')
    const content = (await (await page.waitForSelector('iframe[data-doop-proto-frame="tall"]'))!.contentFrame())!
    await content.waitForSelector('button')
    const base = { canvasId: 'c', frameId: 'tall', snippet: '', from: 'Tester', text: 'Note', at: 1 }
    const list: ElementComment[] = [
      { ...base, id: 'onPay', elementId: 'pay', x: 10, y: 210 },
      { ...base, id: 'onFrame', x: 300, y: 100 },
      { ...base, id: 'lost', elementId: 'gone', x: 5, y: 5 },
    ]
    await page.evaluate((l) => l.forEach((c) => (window as unknown as Fixture).addComment(c)), list)
    const pinTop = (id: string) =>
      page.$eval(`[data-proto-pin="${id}"]`, (el) => (el as HTMLElement).getBoundingClientRect().top)
    const screenTop = (await (await page.$('iframe[data-doop-proto-frame="tall"]'))!.boundingBox())!.y
    const scale = (await (await page.$('iframe[data-doop-proto-frame="tall"]'))!.boundingBox())!.width / 400
    await page.waitForSelector('[data-proto-pin="onPay"]')
    await page.waitForSelector('[data-proto-pin="onFrame"]')
    /* the button's top is 200 design px down; the pin sits just above it */
    expect(Math.abs((await pinTop('onPay')) - (screenTop + 200 * scale - 18 - 2))).toBeLessThan(3)
    expect(await page.$('[data-proto-pin="lost"]')).toBeNull()
    await page.waitForSelector('[data-proto-comment="lost"]')

    /* a scroll inside the screen carries the pin with its element */
    await content.evaluate(() => window.scrollTo(0, 100))
    await page.waitForFunction(
      (want) => Math.abs(document.querySelector('[data-proto-pin="onPay"]')!.getBoundingClientRect().top - want) < 3,
      {},
      screenTop + 100 * scale - 18 - 2,
    )
  })

  it('keeps the screen on a phone-width player while Comments is open, so a comment can be placed', async () => {
    await page.setViewport({ width: 390, height: 844 })
    await play(canvasWith([HOME, DETAIL]), 'home')
    const screenBox = (await (await page.waitForSelector('iframe[data-doop-proto-frame="home"]'))!.boundingBox())!
    expect(screenBox.width).toBeGreaterThan(300)
    await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
    const shield = (await (await page.waitForSelector('[data-proto-comment-shield]'))!.boundingBox())!
    await page.mouse.click(shield.x + shield.width / 2, shield.y + shield.height - 10)
    await composer()
  })

  /* a form whose native controls act without the prototype runtime: Pay (a prototype action) and a checkbox */
  const FORM = htmlFrame(
    'form',
    `<button id="go" data-doop-on="click" data-doop-action="navigate:detail">Pay</button>
     <input id="agree" type="checkbox" style="position:absolute;left:200px;top:100px;width:40px;height:40px;margin:0">`,
  )
  /* A screen that has not yet heard that a comment is being placed, the slowest a real frame can be: once the
     player's switch has reached it, `unhear` plays the screen on again as before, and `hear` delivers the switch again */
  const recordSwitches = (frame: PuppeteerFrame) =>
    frame.evaluate(() => {
      window.addEventListener('message', (ev) => {
        if (ev.isTrusted && (ev.data as { type?: string } | null)?.type === 'doop:proto')
          (window as unknown as { lastSwitch: unknown }).lastSwitch = ev.data
      })
    })
  const unhear = async (frame: PuppeteerFrame) => {
    await frame.waitForFunction(() => (window as unknown as { lastSwitch?: { on: boolean } }).lastSwitch?.on === false)
    await frame.evaluate(() =>
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'doop:proto', on: true }, source: parent })),
    )
  }
  const hear = (frame: PuppeteerFrame) =>
    frame.evaluate(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          data: (window as unknown as { lastSwitch: unknown }).lastSwitch,
          source: parent,
        }),
      ),
    )
  async function playForm() {
    await play(canvasWith([FORM, DETAIL]), 'form')
    const content = await screen('form')
    await content.waitForSelector('#agree')
    const box = (await (await page.$('iframe[data-doop-proto-frame="form"]'))!.boundingBox())!
    const scale = box.width / 400
    const at = (x: number, y: number) => [box.x + x * scale, box.y + y * scale] as const
    return {
      content,
      agree: at(220, 120),
      pay: at(80, 30),
      checked: () => content.$eval('#agree', (el) => (el as HTMLInputElement).checked),
      composers: () => page.$$eval('[data-proto-comments-panel] textarea', (els) => els.length),
    }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
  /* Add comment pressed the way Safari presses a button: the focus stays where it was, here inside the screen */
  const placeKeepingFocus = () => page.$eval('[data-proto-comment-add]', (el) => (el as HTMLElement).click())

  /* A click the browser routes to the screen itself, as an out-of-process screen gets one when the browser hit-tests
     by the placement it last drew: the whole pointer sequence at the control, run by the screen as soon as it gets
     there after what the player has already sent it, with no wait for the screen to act on any of it. (DevTools'
     own calls into the screen jump ahead of those messages, which no input does.) */
  const routeClicks = (frame: PuppeteerFrame) =>
    frame.evaluate(() =>
      window.addEventListener('message', (ev) => {
        const selector = (ev.data as { clickAt?: string } | null)?.clickAt
        const el = selector && document.querySelector(selector)
        if (!el) return
        const r = el.getBoundingClientRect()
        const at = { bubbles: true, cancelable: true, composed: true, detail: 1, clientX: r.x + 10, clientY: r.y + 10 }
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup'])
          el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, at) : new MouseEvent(type, at))
        el.dispatchEvent(new MouseEvent('click', at))
      }),
    )
  const clickInScreen = (selector: string) =>
    page.$eval(
      'iframe[data-doop-proto-frame="form"]',
      (el, clickAt) => (el as HTMLIFrameElement).contentWindow!.postMessage({ clickAt }, '*'),
      selector,
    )
  const writeAndPost = async (text: string) => {
    await (await composer())!.type(text)
    await (await post())!.click()
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments-panel] textarea'))
  }

  it('with the flag off plays as before: no Add, no pins, a click on the inert box replays nothing', async () => {
    await page.removeScriptToEvaluateOnNewDocument(optIn.identifier)
    await page.evaluate(() => localStorage.removeItem('doop:present-comments'))
    await page.reload()
    await page.waitForFunction(() => (window as unknown as Fixture).fixtureReady)
    const { content, agree, pay, checked } = await playForm()
    await page.evaluate((c) => (window as unknown as Fixture).addComment(c), {
      ...{ id: 'onFrame', canvasId: 'c', frameId: 'form', snippet: '', x: 20, y: 20 },
      ...{ from: 'Tester', text: 'Here', at: 1 },
    } as never)
    await page.waitForSelector('[data-proto-comment="onFrame"]')
    await settle()
    expect(await page.$('[data-proto-comment-add]')).toBeNull()
    expect(await page.$('[data-proto-pin]')).toBeNull()
    /* only a screen made inert by hand gives its box the click: nothing takes it there, as before */
    const frameSel = 'iframe[data-doop-proto-frame="form"]'
    await page.$eval(frameSel, (el) => ((el as HTMLIFrameElement).inert = true))
    await page.mouse.click(...agree)
    await settle()
    expect(await checked()).toBe(false)
    await page.$eval(frameSel, (el) => ((el as HTMLIFrameElement).inert = false))
    /* a screen that still says it caught a click (checkbox, then Pay) is not answered: no replay, nothing acts */
    await content.evaluate(() => {
      const w = window as unknown as { replays: number }
      w.replays = 0
      window.addEventListener('message', (ev) => {
        if ((ev.data as { type?: string } | null)?.type === 'doop:proto-replay') w.replays++
      })
      for (const [x, y] of [
        [220, 120],
        [80, 30],
      ])
        parent.postMessage({ type: 'doop:proto-pick', x, y, hit: null }, '*')
    })
    await settle()
    expect(await content.evaluate(() => (window as unknown as { replays: number }).replays)).toBe(0)
    expect(await checked()).toBe(false)
    expect(await current()).toBe('FORM')
    /* trusted clicks at once act on the screen */
    await page.mouse.click(...agree)
    await content.waitForFunction(() => (document.querySelector('#agree') as HTMLInputElement).checked)
    await page.mouse.click(...pay)
    await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'DETAIL')
  })

  it('places from a click the screen itself gets as placement starts: one composer at the control, no activation', async () => {
    const { content, checked, composers } = await playForm()
    await routeClicks(content)
    for (const selector of ['#agree', '#go']) {
      await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
      /* at once: no wait for the screen to hear that a comment is placed */
      await clickInScreen(selector)
      await composer()
      await settle()
      expect(await checked()).toBe(false)
      expect(await current()).toBe('FORM')
      expect(await composers()).toBe(1)
      await writeAndPost(selector)
    }
    expect(posted.map((p) => p.body.selector)).toEqual(['#agree', '#go'])
  })

  it('places from a click past the shield on a late screen: one composer at the control, no activation', async () => {
    const { content, agree, pay, checked, composers } = await playForm()
    await recordSwitches(content)
    for (const at of [agree, pay]) {
      await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
      await page.waitForSelector('[data-proto-comment-shield]')
      await unhear(content)
      await page.$eval('[data-proto-comment-shield]', (el) => ((el as HTMLElement).style.pointerEvents = 'none'))
      await page.mouse.click(...at)
      await composer()
      await settle()
      expect(await checked()).toBe(false)
      expect(await current()).toBe('FORM')
      expect(await composers()).toBe(1)
      await writeAndPost('past the shield')
    }
    expect(posted.map((p) => p.body.selector)).toEqual(['#agree', '#go'])
  })

  it('hands the first click after Cancel or Escape to the screen, even one the browser routes by the old placement', async () => {
    const { content, agree, pay, checked } = await playForm()
    const frameSel = 'iframe[data-doop-proto-frame="form"]'
    const exits = [() => page.click('[data-proto-comment-placing] button'), () => page.keyboard.press('Escape')]
    await routeClicks(content)
    let want = false
    for (const exit of exits) {
      await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
      await page.waitForSelector('[data-proto-comment-shield]')
      await exit()
      await page.waitForFunction(() => !document.querySelector('[data-proto-comment-shield]'))
      /* the screen still inert as the browser saw it: the click meets the box around it */
      await page.$eval(frameSel, (el) => ((el as HTMLIFrameElement).inert = true))
      await page.mouse.click(...agree)
      await page.$eval(frameSel, (el) => ((el as HTMLIFrameElement).inert = false))
      want = !want
      await content.waitForFunction(
        (w) => (document.querySelector('#agree') as HTMLInputElement).checked === w,
        {},
        want,
      )
      /* the screen not yet told placement ended: the click it gets goes back to its control */
      await content.evaluate(() =>
        window.dispatchEvent(
          new MessageEvent('message', { data: { type: 'doop:proto', on: false, pick: true }, source: parent }),
        ),
      )
      await clickInScreen('#agree')
      want = !want
      await content.waitForFunction(
        (w) => (document.querySelector('#agree') as HTMLInputElement).checked === w,
        {},
        want,
      )
      /* and then it hears */
      await content.evaluate(() =>
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'doop:proto', on: true }, source: parent })),
      )
    }
    expect(await checked()).toBe(want)
    await page.$eval(frameSel, (el) => ((el as HTMLIFrameElement).inert = true))
    await page.mouse.click(...pay)
    await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'DETAIL')
  })

  it('keeps Space and Enter on a control focused in the screen from acting while a comment is placed', async () => {
    const { content, checked, composers } = await playForm()
    await recordSwitches(content)

    await content.focus('#agree')
    await placeKeepingFocus()
    await page.waitForSelector('[data-proto-comment-shield]')
    await unhear(content)
    await page.keyboard.press('Space')
    await settle()
    expect(await checked()).toBe(false)
    /* a key is no click on the screen: nothing is placed, at 0,0 or anywhere */
    expect(await composers()).toBe(0)
    expect(await page.$('[data-proto-comment-shield]')).not.toBeNull()

    await (await page.waitForSelector('[data-proto-comment-placing] button'))!.click()
    await content.focus('#go')
    await placeKeepingFocus()
    await page.waitForSelector('[data-proto-comment-shield]')
    await unhear(content)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Space')
    await settle()
    expect(await current()).toBe('FORM')
    expect(await composers()).toBe(0)

    /* nor does Tab walk into it */
    for (const back of [true, false]) {
      if (back) await page.keyboard.down('Shift')
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab')
        expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME')
      }
      if (back) await page.keyboard.up('Shift')
    }
    await hear(content)
    await settle()
    expect(await checked()).toBe(false)
    expect(await current()).toBe('FORM')
  })

  it('needs the guard: without it a late screen lets Space toggle its focused checkbox (control)', async () => {
    const { content, checked } = await playForm()
    await recordSwitches(content)
    await content.focus('#agree')
    await placeKeepingFocus()
    await page.waitForSelector('[data-proto-comment-shield]')
    await unhear(content)
    /* the guard taken off: the screen accepts focus again and gets it back */
    await page.$eval('iframe[data-doop-proto-frame="form"]', (el) => ((el as HTMLIFrameElement).inert = false))
    await content.focus('#agree')
    await page.keyboard.press('Space')
    await content.waitForFunction(() => (document.querySelector('#agree') as HTMLInputElement).checked)
    expect(await checked()).toBe(true)
  })

  it('places on a native control of a late screen: one composer at the control, no toggle, no action', async () => {
    const { content, agree, pay, checked, composers } = await playForm()
    await recordSwitches(content)

    await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
    await page.waitForSelector('[data-proto-comment-shield]')
    await unhear(content)
    await page.mouse.click(...agree)
    await composer()
    await settle()
    expect(await checked()).toBe(false)
    expect(await composers()).toBe(1)
    await (await composer())!.type('Agree box')
    await (await post())!.click()
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments-panel] textarea'))
    expect(posted.map((p) => p.body.selector)).toEqual(['#agree'])

    await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
    await page.waitForSelector('[data-proto-comment-shield]')
    await unhear(content)
    await page.mouse.click(...pay)
    await composer()
    await settle()
    expect(await current()).toBe('FORM')
    expect(await composers()).toBe(1)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments-panel] textarea'))
  })

  it('hands the screen back on the first click after Cancel or Escape', async () => {
    const { agree, pay, checked } = await playForm()
    const shieldGone = async () => {
      await page.waitForFunction(() => !document.querySelector('[data-proto-comment-shield]'))
      expect(await page.$eval('iframe[data-doop-proto-frame="form"]', (el) => (el as HTMLIFrameElement).inert)).toBe(
        false,
      )
    }

    await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
    await (await page.waitForSelector('[data-proto-comment-placing] button'))!.click()
    await shieldGone()
    await page.mouse.click(...agree)
    await settle()
    expect(await checked()).toBe(true)

    await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
    await page.waitForSelector('[data-proto-comment-shield]')
    await page.keyboard.press('Escape')
    await shieldGone()
    await page.mouse.click(...agree)
    await settle()
    expect(await checked()).toBe(false)
    /* Pay is the prototype's own action: one click, the first, plays it */
    await page.mouse.click(...pay)
    await page.waitForFunction(() => document.querySelector('[data-proto-current]')?.textContent === 'DETAIL')
  })

  it('offers no Add comment over an overlay, so a tap there stays the overlay’s', async () => {
    await play(canvasWith([SHOP, DETAIL, SHEET]), 'shop')
    const shop = await screen('shop')
    await page.waitForSelector('[data-proto-comment-add]')
    await clickUntil(shop, '#help', async () => !!(await page.$('[data-proto-overlay="sheet"]')))
    expect(await page.$('[data-proto-comment-add]')).toBeNull()
    expect(await page.$('[data-proto-comment-shield]')).toBeNull()
    /* the overlay still plays */
    await clickUntil(await screen('sheet'), '#pay', async () => (await current()) === 'DETAIL')
  })

  it('keeps a newer draft when an earlier post finishes late', async () => {
    await play(canvasWith([HOME, DETAIL]), 'home')
    await page.waitForSelector('iframe[data-doop-proto-frame="home"]')
    const place = async () => {
      await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
      const box = (await (await page.waitForSelector('[data-proto-comment-shield]'))!.boundingBox())!
      await page.mouse.click(box.x + 300, box.y + 200)
    }
    answer = 'hold'
    await place()
    await (await composer())!.type('Draft A')
    await (await post())!.click()
    await page.waitForFunction(() => document.querySelector('[data-proto-comments-panel] button[disabled]'))
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments-panel] textarea'))
    await place()
    await (await composer())!.type('Draft B')
    await held[0]!.respond({ status: 200, contentType: 'application/json', body: '{"id":"c1"}' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await page.$eval('[data-proto-comments-panel] textarea', (el) => (el as HTMLTextAreaElement).value)).toBe(
      'Draft B',
    )
    expect(posted).toHaveLength(1)
  })

  it('leaves a whole phone-sized screen clickable while a comment is placed on a phone-width player', async () => {
    const phone = { ...htmlFrame('phone', `<button id="top">Top</button>`), width: 390, height: 844 }
    await page.setViewport({ width: 390, height: 844 })
    await play(canvasWith([phone]), 'phone')
    await page.waitForSelector('iframe[data-doop-proto-frame="phone"]')
    await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
    const shield = (await (await page.waitForSelector('[data-proto-comment-shield]'))!.boundingBox())!
    const covered = await page.evaluate((b) => {
      const misses: string[] = []
      for (const fy of [0.02, 0.1, 0.25, 0.5, 0.75, 0.98])
        for (const fx of [0.05, 0.5, 0.95]) {
          const [x, y] = [b.x + b.width * fx, b.y + b.height * fy]
          if (!document.elementFromPoint(x, y)?.closest('[data-proto-comment-shield]')) misses.push(`${fx},${fy}`)
        }
      return misses
    }, shield)
    expect(covered).toEqual([])
    /* Cancel stays in reach */
    await (await page.waitForSelector('[data-proto-comment-placing] button'))!.click()
    await page.waitForFunction(() => !document.querySelector('[data-proto-comment-shield]'))
  })

  it('offers no Add comment to a view-only visitor', async () => {
    await play(canvasWith([HOME, DETAIL], 'view'), 'home')
    await page.waitForSelector('iframe[data-doop-proto-frame="home"]')
    expect(await page.$('[data-proto-comment-add]')).toBeNull()
  })
})
