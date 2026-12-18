import { beforeEach, describe, expect, it } from 'vitest'
import type { Frame as PuppeteerFrame, HTTPRequest, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame } from './canvasPageFixture'

/* CHE-13222: behind an access proxy (Cloudflare Access) a frame's own requests carry no session cookie, so an image
   of the instance cannot load in it, and a frame stored with the URL of another origin of the instance (the
   server's BETTER_AUTH_URL) cannot reach it at all. The page loads such assets itself and hands the bytes in. The
   "proxy" here answers 403 to any /a/ request that does not come from the page's own frame, which is what a request
   without the cookie gets. Real Chromium, real runtime, real FrameView; only the network is played. */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const PAGE_ORIGIN = new URL(fixtureUrl('canvasPage.html')).origin
/* the same server under another name: the origin the stored URLs name */
const OTHER_ORIGIN = PAGE_ORIGIN.includes('localhost')
  ? PAGE_ORIGIN.replace('localhost', '127.0.0.1')
  : PAGE_ORIGIN.replace('127.0.0.1', 'localhost')
const THIRD_PARTY = 'http://third-party.example/a/third.png'
/* a third party's URL that merely carries an asset path in its query */
const THIRD_PARTY_FALLBACK = 'http://third-party.example/x.png?fallback=/a/photo.png'
/* ... and one whose query holds a comma before the asset path, which srcset must not split on */
const THIRD_PARTY_COMMA = 'http://third-party.example/y.png?f=1,/a/comma.png'

interface Seen {
  url: string
  fromPage: boolean
}

describe.skipIf(!findBrowserPath())('instance assets in sandboxed frames', { timeout: 60_000 }, () => {
  const pages = pagePerTest()
  let page: Page
  let seen: Seen[]
  let saved: string[]
  let errors: string[]

  async function play(page: Page) {
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(window, 'WebSocket', {
        value: class {
          readyState = 0
          static OPEN = 1
          close() {}
        },
      })
    })
    await page.setRequestInterception(true)
    page.on('request', (request: HTTPRequest) => {
      const url = new URL(request.url())
      const fromPage = request.frame() === page.mainFrame()
      if (/^\/(a|bg)\//.test(url.pathname) || url.hostname === 'third-party.example') {
        seen.push({ url: request.url(), fromPage })
        if (url.hostname === 'third-party.example')
          return void request.respond({ status: 200, contentType: 'image/png', body: PNG })
        if (!fromPage) return void request.respond({ status: 403, contentType: 'text/plain', body: 'Forbidden' })
        if (url.pathname.includes('missing'))
          return void request.respond({ status: 404, contentType: 'text/plain', body: '' })
        return void request.respond({ status: 200, contentType: 'image/png', body: PNG })
      }
      if (!url.pathname.startsWith('/api/')) return void request.continue()
      if (request.method() !== 'GET' && request.postData()?.includes('"html"')) saved.push(request.postData() ?? '')
      const body =
        url.pathname === '/api/auth/get-session'
          ? { user: { id: 'u', name: 'Tester', email: 'tester@test.dev' }, session: { id: 's', userId: 'u' } }
          : url.pathname === '/api/asset-origins'
            ? { assetOrigins: [OTHER_ORIGIN] }
            : url.pathname === '/api/canvases/c/fonts'
              ? []
              : url.pathname === '/api/canvases/c/bridge'
                ? { agentRef: null, agentName: null, agents: [], watcherSeenAt: null, status: 'no_agent_selected' }
                : {}
      void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    page.on('pageerror', (error) => errors.push(String(error)))
  }

  const html = (body: string, head = '') =>
    `<!doctype html><html><head><style>body{margin:0}${head}</style></head><body>${body}</body></html>`

  async function open(frameHtml: string): Promise<PuppeteerFrame> {
    await page.goto(fixtureUrl('canvasPage.html'))
    await page.waitForFunction(() => !!window.canvasPageHarness && !!document.querySelector('.stage'))
    await page.evaluate((frame) => window.canvasPageHarness.seed([frame]), {
      ...canvasFrame({ id: 'f1', name: 'Pasted', x: 0, y: 0, width: 300, height: 200 }),
      html: frameHtml,
    })
    const handle = await page.waitForSelector('iframe[data-doop-frame]')
    const frame = await handle!.contentFrame()
    await frame!.waitForSelector('body *')
    return frame!
  }

  beforeEach(async () => {
    seen = []
    saved = []
    errors = []
    page = await pages.open()
    await play(page)
  })

  it('renders an image the frame stores under another origin of the instance, and a CSS background', async () => {
    const frame = await open(
      html(
        `<img id="pic" src="${OTHER_ORIGIN}/a/pic.png" width="40" height="40">
         <div id="bg" class="bg"></div>
         <div id="box" style="width:40px;height:40px;background-image:url('${OTHER_ORIGIN}/a/box.png')"></div>
         <img id="third" src="${THIRD_PARTY}" width="10" height="10">
         <img id="fallback" src="${THIRD_PARTY_FALLBACK}" width="10" height="10">
         <img id="comma" srcset="${THIRD_PARTY_COMMA} 2x" width="10" height="10">
         <img id="sibling" srcset="${THIRD_PARTY_COMMA}, ${OTHER_ORIGIN}/a/sibling.png 1x" width="10" height="10">
         <div id="fallbackbg" style="width:10px;height:10px;background-image:url('${THIRD_PARTY_FALLBACK}')"></div>`,
        `.bg{width:40px;height:40px;background:url(${OTHER_ORIGIN}/a/bg.png)}`,
      ),
    )

    await frame.waitForFunction(() => (document.getElementById('pic') as HTMLImageElement).naturalWidth > 0)
    expect(await frame.evaluate(() => (document.getElementById('pic') as HTMLImageElement).src)).toMatch(/^blob:/)

    /* both backgrounds are object URLs that load */
    for (const id of ['bg', 'box']) {
      const loads = await frame.evaluate(
        (element) =>
          new Promise<boolean>((resolve) => {
            const url = /url\("?(blob:[^")]+)"?\)/.exec(
              getComputedStyle(document.getElementById(element)!).backgroundImage,
            )?.[1]
            if (!url) return resolve(false)
            const probe = new Image()
            probe.onload = () => resolve(probe.naturalWidth > 0)
            probe.onerror = () => resolve(false)
            probe.src = url
          }),
        id,
      )
      expect(loads, `${id} shows the asset`).toBe(true)
    }

    /* a third party's image is the frame's own business: not fetched by the page, not rewritten */
    await frame.waitForFunction(() => (document.getElementById('third') as HTMLImageElement).naturalWidth > 0)
    expect(await frame.evaluate(() => (document.getElementById('third') as HTMLImageElement).src)).toBe(THIRD_PARTY)
    expect(
      seen
        .filter((request) => request.fromPage)
        .map((request) => new URL(request.url).pathname)
        .sort(),
    ).toEqual(['/a/bg.png', '/a/box.png', '/a/pic.png', '/a/sibling.png'])
    expect(seen.some((request) => request.fromPage && request.url.includes('third-party'))).toBe(false)
    /* ... nor is a third party's URL that only carries an asset path in its query */
    await frame.waitForFunction(() => (document.getElementById('fallback') as HTMLImageElement).naturalWidth > 0)
    expect(await frame.evaluate(() => (document.getElementById('fallback') as HTMLImageElement).src)).toBe(
      THIRD_PARTY_FALLBACK,
    )
    expect(await frame.evaluate(() => document.getElementById('fallbackbg')!.getAttribute('style'))).toContain(
      THIRD_PARTY_FALLBACK,
    )
    expect(seen.filter((request) => request.fromPage).some((request) => request.url.includes('photo.png'))).toBe(false)
    /* a comma inside a srcset URL does not start a new candidate: nothing of it is rewritten or fetched */
    expect(await frame.evaluate(() => document.getElementById('comma')!.getAttribute('srcset'))).toBe(
      `${THIRD_PARTY_COMMA} 2x`,
    )
    expect(seen.filter((request) => request.fromPage).some((request) => request.url.includes('comma.png'))).toBe(false)
    /* ... while a real asset candidate beside it is */
    await frame.waitForFunction(() => /blob:/.test(document.getElementById('sibling')!.getAttribute('srcset') ?? ''))
    expect(await frame.evaluate(() => document.getElementById('sibling')!.getAttribute('srcset'))).toContain(
      `${THIRD_PARTY_COMMA},`,
    )
  })

  it('saves the canonical URLs after an edit, never an object URL', async () => {
    const frame = await open(
      html(`<img id="pic" src="${OTHER_ORIGIN}/a/pic.png" width="40" height="40">
         <div id="box" style="width:40px;height:40px;background-image:url('${OTHER_ORIGIN}/a/box.png')"></div>`),
    )
    await frame.waitForFunction(() => (document.getElementById('pic') as HTMLImageElement).naturalWidth > 0)
    await frame.waitForFunction(() => /blob:/.test(document.getElementById('box')!.getAttribute('style') ?? ''))

    const reply = await page.evaluate(
      () =>
        new Promise<{ inline: Record<string, string> }>((resolve) => {
          const iframe = document.querySelector('iframe[data-doop-frame]') as HTMLIFrameElement
          window.addEventListener('message', function onMessage(ev) {
            if (ev.source !== iframe.contentWindow || ev.data?.type !== 'doop:style-result') return
            window.removeEventListener('message', onMessage)
            resolve(ev.data.info)
          })
          iframe.contentWindow!.postMessage(
            { type: 'doop:style', reqId: 'r', selector: '#box', styles: { opacity: '0.5' } },
            '*',
          )
        }),
    )
    /* what the editor panels read is canonical too */
    expect(reply.inline['background-image']).toContain(`${OTHER_ORIGIN}/a/box.png`)
    expect(reply.inline['background-image']).not.toContain('blob:')

    await page.waitForFunction(() => true)
    const deadline = Date.now() + 10_000
    while (!saved.length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))
    expect(saved.length).toBeGreaterThan(0)
    const body = saved.at(-1)!
    expect(body).toContain(`${OTHER_ORIGIN}/a/pic.png`)
    expect(body).toContain(`${OTHER_ORIGIN}/a/box.png`)
    expect(body).toContain('opacity')
    expect(body).not.toContain('blob:')
    expect(body).not.toContain('data:image')
    /* the live document keeps showing the pictures */
    expect(
      await frame.evaluate(() => (document.getElementById('pic') as HTMLImageElement).naturalWidth),
    ).toBeGreaterThan(0)
  })

  it('exports a frame with its backgrounds as bytes, while the saved HTML keeps the canonical URL', async () => {
    const frame = await open(
      html(
        `<div id="bg" class="bg"></div>
         <div id="box" style="width:40px;height:40px;background-image:url('${OTHER_ORIGIN}/a/box.png')"></div>`,
        `.bg{width:40px;height:40px;background:url(${OTHER_ORIGIN}/a/bg.png)}`,
      ),
    )
    await frame.waitForFunction(() => /blob:/.test(document.getElementById('box')!.getAttribute('style') ?? ''))
    await frame.waitForFunction(() => /blob:/.test(document.styleSheets[0]?.cssRules[1]?.cssText ?? ''))

    const exported = await page.evaluate(
      () =>
        new Promise<string | null>((resolve) => {
          const iframe = document.querySelector('iframe[data-doop-frame]') as HTMLIFrameElement
          window.addEventListener('message', function onMessage(ev) {
            if (ev.source !== iframe.contentWindow || ev.data?.type !== 'doop:snapshot-result') return
            window.removeEventListener('message', onMessage)
            resolve(ev.data.html)
          })
          iframe.contentWindow!.postMessage({ type: 'doop:snapshot', reqId: 'x' }, '*')
        }),
    )
    expect(exported).not.toBeNull()
    expect(exported).not.toContain('blob:')
    expect(exported).not.toContain(OTHER_ORIGIN)
    expect(exported!.match(/data:image\/png;base64/g)?.length).toBeGreaterThanOrEqual(2)

    /* the exported document draws its backgrounds with no network at all */
    const drawn = await page.evaluate(
      (doc) =>
        new Promise<boolean[]>((resolve) => {
          const holder = document.createElement('iframe')
          holder.sandbox.add('allow-same-origin')
          holder.srcdoc = doc
          holder.onload = async () => {
            const view = holder.contentDocument!
            const loads = ['bg', 'box'].map(
              (id) =>
                new Promise<boolean>((done) => {
                  const url = /url\("?(data:[^")]+)"?\)/.exec(
                    holder.contentWindow!.getComputedStyle(view.getElementById(id)!).backgroundImage,
                  )?.[1]
                  if (!url) return done(false)
                  const probe = new Image()
                  probe.onload = () => done(probe.naturalWidth > 0)
                  probe.onerror = () => done(false)
                  probe.src = url
                }),
            )
            resolve(await Promise.all(loads))
          }
          document.body.append(holder)
        }),
      exported!,
    )
    expect(drawn).toEqual([true, true])
  })

  it('keeps rendering the frame when an asset cannot be fetched', async () => {
    const frame = await open(
      html(`<p id="text">still here</p><img id="gone" src="${OTHER_ORIGIN}/a/missing.png" width="40" height="40">`),
    )
    await frame.waitForFunction(() => document.getElementById('text')?.textContent === 'still here')
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(await frame.evaluate(() => (document.getElementById('gone') as HTMLImageElement).getAttribute('src'))).toBe(
      `${OTHER_ORIGIN}/a/missing.png`,
    )
    expect(errors).toEqual([])
  })

  it('shows the same assets in a display-only (sandbox="") preview through data: URLs', async () => {
    await page.goto(fixtureUrl('assetPreview.html'))
    await page.waitForFunction(() => !!window.assetPreview)
    await page.evaluate(
      (doc) => window.assetPreview.show(doc),
      html(
        `<img id="pic" src="${OTHER_ORIGIN}/a/pic.png" width="40" height="40"><img id="third" src="${THIRD_PARTY}" width="10" height="10">`,
      ),
    )
    const handle = await page.waitForSelector('iframe[sandbox=""]')
    const frame = await handle!.contentFrame()
    await frame!.waitForFunction(() => {
      const pic = document.getElementById('pic') as HTMLImageElement | null
      return !!pic && pic.naturalWidth > 0 && pic.src.startsWith('data:image/png')
    })
    expect(await frame!.evaluate(() => (document.getElementById('third') as HTMLImageElement).src)).toBe(THIRD_PARTY)
    expect(await handle!.evaluate((el) => el.getAttribute('sandbox'))).toBe('')
  })
})

declare global {
  interface Window {
    assetPreview: { show: (html: string) => Promise<void> }
  }
}
