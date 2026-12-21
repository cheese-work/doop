/* eslint-disable */
/* TEMPORARY (RC-322): loops the guest path and dumps its state on a failure, to capture the CI failure. Removed before review. */
import { createServer, request as httpRequest, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { openBrowser, serveBuilt, type BuiltServer, type TestBrowser } from './browser'
import { freePort, startServer, type Server } from './harness'

/* CHE-13222, the acceptance path: a real Doop server whose BETTER_AUTH_URL is not the origin the page is on, with
   `/a/*` behind a gate that answers 403 to a request without the access cookie (what Cloudflare Access does to a
   request from an opaque-origin iframe, which carries no cookies). A PNG is pasted into the canvas page in Chromium,
   and the real canvas page, the real prototype player and a signed-out share-link guest must show it, while the
   server keeps storing the canonical URL it returned. */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const ACCESS = { name: 'CF_Authorization', value: 'passed' }

describe.skipIf(!findBrowserPath())(
  'instance assets behind an access gate, against a real server',
  { timeout: 1_800_000 },
  () => {
    let web: BuiltServer
    let server: Server
    let gate: HttpServer
    let browser: TestBrowser
    let page: Page
    let origin: string
    let canonical = ''
    let canvasId = ''
    let frameId = ''

    const stored = () =>
      page.evaluate(
        async (id) => (await (await fetch(`/api/canvases/${id}`)).json()) as { frames: { id: string; html: string }[] },
        canvasId,
      )

    /* a page that already holds the access cookie, as someone past Cloudflare Access does */
    async function pastAccess(target: Page) {
      target.setDefaultTimeout(15_000)
      await target.setViewport({ width: 1400, height: 900 })
      await target.setCookie({ ...ACCESS, url: origin })
    }

    /* the frame's document once its first image has loaded (an iframe may be replaced while a canvas settles) */
    async function shown(target: Page, selector: string) {
      const deadline = Date.now() + Number(process.env.DIAG_DEADLINE ?? 25_000)
      for (;;) {
        const frame = await (await target.$(selector))?.contentFrame()
        const loaded = await frame
          ?.evaluate(() => {
            const img = document.querySelector('img')
            return !!img && img.naturalWidth > 0
          })
          .catch(() => false)
        if (frame && loaded) return frame
        if (Date.now() > deadline) {
          const state = await target.evaluate(() =>
            [...document.querySelectorAll('iframe')].map((f) => ({
              attrs: [...f.attributes].map((a) => a.name + '=' + a.value.slice(0, 40)).join(' '),
            })),
          )
          const inner = await frame
            ?.evaluate(() => ({
              body: document.body?.outerHTML.slice(0, 600),
              imgs: [...document.querySelectorAll('img')].map((i) => [i.src, i.complete, i.naturalWidth]),
            }))
            .catch((e) => String(e))
          const msgs = await target
            .evaluate(() =>
              ((window as any).__msgs ?? [])
                .filter((m: string) => !/doop:(paint|pointer|hover|layout)/.test(m))
                .slice(0, 80),
            )
            .catch((e) => String(e))
          throw new Error(
            `no loaded image in ${selector} ${JSON.stringify({ state, inner, msgs, log: (target as any).__log }, null, 1)}`,
          )
        }
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
    }

    beforeAll(async () => {
      const port = await freePort()
      /* the access gate: `/a/*` is served only to a request that carries the access cookie */
      gate = createServer((req, res) => {
        if (!/CF_Authorization=passed/.test(req.headers.cookie ?? '')) {
          res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Forbidden')
          return
        }
        req.pipe(
          httpRequest(
            { host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers },
            (upstream) => {
              res.writeHead(upstream.statusCode ?? 502, upstream.headers)
              upstream.pipe(res)
            },
          ),
        )
      })
      await new Promise<void>((resolve) => gate.listen(0, '127.0.0.1', resolve))
      const gatePort = (gate.address() as AddressInfo).port
      /* the page is served on `localhost` and the server names itself `127.0.0.1`, which must answer too: the preview
         listens on both loopback families (`localhost` alone may be only ::1 on a CI host) */
      web = await serveBuilt(
        {
          '/api': { target: `http://127.0.0.1:${port}` },
          '/ws': { target: `ws://127.0.0.1:${port}`, ws: true },
          '^/a/': { target: `http://127.0.0.1:${gatePort}` },
        },
        undefined,
        '0.0.0.0',
      )
      const previewPort = new URL(web.origin).port
      origin = `http://localhost:${previewPort}`
      /* the server names itself by another host than the one the page is on, as C00 does behind its tailnet name */
      const named = `http://127.0.0.1:${previewPort}`
      server = await startServer({ PORT: String(port), BETTER_AUTH_URL: named, TRUSTED_ORIGINS: origin })

      browser = await openBrowser()
      page = await browser.newPage()
      await pastAccess(page)
      await page.goto(origin)
      canvasId = await page.evaluate(async () => {
        const signup = await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Designer', email: 'assets@test.dev', password: 'password12345' }),
        })
        if (!signup.ok) throw new Error(await signup.text())
        const canvas = await (
          await fetch('/api/canvases', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Assets' }),
          })
        ).json()
        return canvas.id as string
      })
    }, 120_000)

    afterAll(async () => {
      await page?.close()
      await browser?.close()
      await web?.close()
      server?.stop()
      await new Promise((resolve) => gate?.close(resolve))
    })

    it('pastes a PNG into the canvas page, which shows it in the frame although the iframe itself is refused', async () => {
      await page.goto(`${origin}/c/${canvasId}`)
      await page.waitForFunction(() => !!document.querySelector('.stage'))
      /* the paste handler listens once the canvas has opened: wait for a frame-less canvas to be ready */
      await page.waitForSelector('[data-slot="frame-section-heading"]').catch(() => undefined)
      await page.evaluate(
        (bytes) => {
          const data = new DataTransfer()
          data.items.add(new File([new Uint8Array(bytes)], 'pasted.png', { type: 'image/png' }))
          window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
        },
        [...PNG],
      )

      const frame = await shown(page, 'iframe[data-doop-frame]')
      expect(await frame.evaluate(() => document.querySelector('img')!.src)).toMatch(/^blob:/)

      /* what the server stored is the canonical URL it returned: its own origin, not this page's */
      const frames = (await stored()).frames
      expect(frames).toHaveLength(1)
      frameId = frames[0]!.id
      canonical = /src="([^"]+\/a\/[^"]+)"/.exec(frames[0]!.html)?.[1] ?? ''
      expect(canonical).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/a\/[^/]+\.png$/)
      expect(new URL(canonical).origin).not.toBe(origin)

      /* the gate's denial is real: the same URL without the cookie is refused, with it the picture comes */
      expect((await fetch(canonical)).status).toBe(403)
      const through = await fetch(canonical, { headers: { Cookie: `${ACCESS.name}=${ACCESS.value}` } })
      expect(through.status).toBe(200)
      expect(through.headers.get('content-type')).toBe('image/png')
    })

    it('saves the canonical URL back after an edit', async () => {
      await page.evaluate(() => {
        const iframe = document.querySelector('iframe[data-doop-frame]') as HTMLIFrameElement
        iframe.contentWindow!.postMessage(
          { type: 'doop:style', reqId: 'r', selector: 'img', styles: { opacity: '0.5' } },
          '*',
        )
      })
      const deadline = Date.now() + 10_000
      let html = ''
      while (!html.includes('opacity') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 150))
        html = (await stored()).frames.find((frame) => frame.id === frameId)!.html
      }
      expect(html).toContain('opacity')
      expect(html).toContain(canonical)
      expect(html).not.toContain('blob:')
      expect(html).not.toContain('data:image')
    })

    it('shows the picture in the prototype player', async () => {
      await page.goto(`${origin}/c/${canvasId}/proto`)
      const frame = await shown(page, 'iframe[sandbox="allow-scripts"]')
      expect(await frame.evaluate(() => document.querySelector('img')!.src)).toMatch(/^blob:/)
    })

    it('shows the picture to a signed-out share-link guest who is past the gate', async () => {
      const linked = await page.evaluate(async (id) => {
        const res = await fetch(`/api/canvases/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ linkAccess: 'view' }),
        })
        return res.status
      }, canvasId)
      expect(linked).toBe(200)

      /* a browser context of its own: no Doop session, only the access cookie */
      const N = Number(process.env.DIAG_N ?? '8')
      let fails = 0
      for (let n = 0; n < N; n++) {
        const guestBrowser = await openBrowser()
        const guest = await guestBrowser.newPage()
        const log: string[] = []
        ;(guest as any).__log = log
        const t0 = Date.now()
        guest.on('requestfinished', (r) => {
          if (!/\.js|\.css|fonts/.test(r.url()))
            log.push(`${Date.now() - t0} ${r.method()} ${r.url().replace(origin, '')} ${r.response()?.status()}`)
        })
        guest.on('request', (r) => {
          if (!/\.js|\.css|fonts/.test(r.url()))
            log.push(
              `${Date.now() - t0} START ${r.resourceType()} ${r.method()} ${r.url().replace(origin, '').slice(0, 120)}`,
            )
        })
        guest.on('requestfailed', (r) => log.push(`${Date.now() - t0} FAILED ${r.url()} ${r.failure()?.errorText}`))
        guest.on('console', (m) => log.push(`${Date.now() - t0} console.${m.type()} ${m.text().slice(0, 200)}`))
        await guest.evaluateOnNewDocument(() => {
          const t0 = performance.now()
          ;(window as any).__msgs = []
          addEventListener(
            'message',
            (ev) => {
              const d = ev.data
              if (d && typeof d.type === 'string')
                (window as any).__msgs.push(
                  `${Math.round(performance.now() - t0)} ${d.type}${d.urls ? ' ' + JSON.stringify(d.urls) : ''}`,
                )
            },
            true,
          )
        })
        try {
          await pastAccess(guest)
          await guest.goto(`${origin}/c/${canvasId}?frame=${frameId}`)
          const frame = await shown(guest, 'iframe[data-doop-frame]')
          expect(await frame.evaluate(() => document.querySelector('img')!.src)).toMatch(/^blob:/)
          expect(await guest.evaluate(() => document.cookie.includes('session_token'))).toBe(false)
          process.stderr.write(`[diag] run ${n} ok ${Date.now() - t0}ms\n` + (n === 0 ? log.join('\n') + '\n' : ''))
        } catch (e) {
          fails++
          process.stderr.write(`[diag] run ${n} FAIL ${String(e)}\n`)
        } finally {
          await guest.close()
          await guestBrowser.close()
        }
      }
      expect(fails).toBe(0)
    })
  },
)
