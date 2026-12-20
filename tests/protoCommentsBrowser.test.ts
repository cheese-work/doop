import { beforeEach, describe, expect, it } from 'vitest'
import type { HTTPRequest, Page } from 'puppeteer-core'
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
    await page.waitForSelector('[data-proto-comments]')
  }

  const composer = () => page.waitForSelector('[data-proto-comments] textarea')
  const post = () => page.waitForSelector('[data-proto-comments] button::-p-text(Post)')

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
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments] textarea'))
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
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments] textarea'))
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
    await page.waitForSelector('[data-proto-comments] button::-p-text(Post):not([disabled])')
    expect(await page.$eval('[data-proto-comments] textarea', (el) => (el as HTMLTextAreaElement).value)).toBe(
      'First try',
    )

    /* the retry is held open: a second press sends nothing more */
    answer = 'hold'
    /* two presses in one task: the second comes before React has drawn the first's disabled button */
    await (await post())!.evaluate((b) => ((b as HTMLButtonElement).click(), (b as HTMLButtonElement).click()))
    await page.waitForFunction(() => document.querySelector('[data-proto-comments] button[disabled]'))
    expect(posted).toHaveLength(2)
    expect(posted[1]!.body).toMatchObject({ selector: 'body', text: 'First try' })
    await held[0]!.respond({ status: 200, contentType: 'application/json', body: '{"id":"c2"}' })
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments] textarea'))

    /* Escape while placing, then while writing: the comment is dropped, the player stays */
    await (await page.waitForSelector('[data-proto-comment-add]'))!.click()
    await page.waitForSelector('[data-proto-comment-shield]')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[data-proto-comment-shield]'))
    await place()
    await composer()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[data-proto-comments] textarea'))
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

  it('offers no Add comment to a view-only visitor', async () => {
    await play(canvasWith([HOME, DETAIL], 'view'), 'home')
    await page.waitForSelector('iframe[data-doop-proto-frame="home"]')
    expect(await page.$('[data-proto-comment-add]')).toBeNull()
  })
})
