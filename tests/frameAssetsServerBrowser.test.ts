import { createServer, request as httpRequest, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { openBrowser, serveBuilt, type BuiltServer, type TestBrowser } from './browser'
import { freePort, startServer, type Server } from './harness'

/* CHE-13222, the acceptance path: a real Doop server whose BETTER_AUTH_URL is not the origin the page is on, with
   `/a/*` behind a gate that answers 403 to a request that carries no session cookie (what Cloudflare Access does to
   a request from an opaque-origin iframe). A PNG is uploaded through the paste endpoint, a frame stores the
   canonical URL the server returned, and the real canvas page and the real prototype player must show it. */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

describe.skipIf(!findBrowserPath())(
  'instance assets behind an access gate, against a real server',
  { timeout: 60_000 },
  () => {
    let web: BuiltServer
    let server: Server
    let gate: HttpServer
    const gated = { allowed: 0, refused: 0 }
    let browser: TestBrowser
    let page: Page
    let origin: string
    let canonical: string
    let canvasId: string
    let frameId: string

    const frameHtml = () =>
      page.evaluate(
        async (id, frame) =>
          (
            (await (await fetch(`/api/canvases/${id}`)).json()) as { frames: { id: string; html: string }[] }
          ).frames.find((candidate) => candidate.id === frame)!.html,
        canvasId,
        frameId,
      )

    beforeAll(async () => {
      const port = await freePort()
      /* the access gate: `/a/*` is served only to a request that carries the session cookie */
      gate = createServer((req, res) => {
        if (!/session_token/.test(req.headers.cookie ?? '')) {
          gated.refused++
          res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Forbidden')
          return
        }
        gated.allowed++
        req.pipe(
          httpRequest(
            { host: 'localhost', port, path: req.url, method: req.method, headers: req.headers },
            (upstream) => {
              res.writeHead(upstream.statusCode ?? 502, upstream.headers)
              upstream.pipe(res)
            },
          ),
        )
      })
      await new Promise<void>((resolve) => gate.listen(0, '127.0.0.1', resolve))
      const gatePort = (gate.address() as AddressInfo).port
      web = await serveBuilt({
        '/api': { target: `http://localhost:${port}` },
        '/ws': { target: `ws://localhost:${port}`, ws: true },
        '^/a/': { target: `http://127.0.0.1:${gatePort}` },
      })
      origin = web.origin
      /* the server names itself by another host than the one the page is on, as C00 does behind its tailnet name */
      const named = origin.replace('localhost', '127.0.0.1')
      expect(named).not.toBe(origin)
      server = await startServer({ PORT: String(port), BETTER_AUTH_URL: named, TRUSTED_ORIGINS: origin })

      browser = await openBrowser()
      page = await browser.newPage()
      page.setDefaultTimeout(15_000)
      await page.setViewport({ width: 1400, height: 900 })
      await page.goto(origin)
      const made = await page.evaluate(
        async (bytes) => {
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
          /* what pasting a picture does: raw bytes in, the canonical URL out */
          const uploaded = await (
            await fetch(`/api/canvases/${canvas.id}/assets`, {
              method: 'POST',
              headers: { 'Content-Type': 'image/png' },
              body: new Uint8Array(bytes),
            })
          ).json()
          const frame = await (
            await fetch(`/api/canvases/${canvas.id}/frames`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: 'Pasted',
                x: 100,
                y: 100,
                width: 300,
                height: 200,
                html: `<!doctype html><html><head><style>body{margin:0}</style></head><body><img id="pic" src="${uploaded.url}" width="60" height="60"></body></html>`,
              }),
            })
          ).json()
          return { canvasId: canvas.id as string, frameId: frame.id as string, url: uploaded.url as string }
        },
        [...PNG],
      )
      canvasId = made.canvasId
      frameId = made.frameId
      canonical = made.url
    }, 120_000)

    afterAll(async () => {
      await page?.close()
      await browser?.close()
      await web?.close()
      server?.stop()
      await new Promise((resolve) => gate?.close(resolve))
    })

    it('stores a URL on the server’s own origin, which the gate refuses an iframe without the cookie', async () => {
      expect(canonical).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/a\/[^/]+\.png$/)
      expect(new URL(canonical).origin).not.toBe(origin)
    })

    it('shows the picture in the canvas frame, and an edit saves the canonical URL back', async () => {
      await page.goto(`${origin}/c/${canvasId}`)
      const handle = await page.waitForSelector('iframe[data-doop-frame]')
      const frame = await handle!.contentFrame()
      await frame!.waitForFunction(() => (document.getElementById('pic') as HTMLImageElement)?.naturalWidth > 0)
      expect(await frame!.evaluate(() => (document.getElementById('pic') as HTMLImageElement).src)).toMatch(/^blob:/)
      expect(gated.allowed).toBeGreaterThan(0)

      await page.evaluate(() => {
        const iframe = document.querySelector('iframe[data-doop-frame]') as HTMLIFrameElement
        iframe.contentWindow!.postMessage(
          { type: 'doop:style', reqId: 'r', selector: '#pic', styles: { opacity: '0.5' } },
          '*',
        )
      })
      const deadline = Date.now() + 10_000
      let saved = await frameHtml()
      while (!saved.includes('opacity') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 150))
        saved = await frameHtml()
      }
      expect(saved).toContain('opacity')
      expect(saved).toContain(canonical)
      expect(saved).not.toContain('blob:')
      expect(saved).not.toContain('data:image')
    })

    it('shows the picture in the prototype player', async () => {
      await page.goto(`${origin}/c/${canvasId}/proto`)
      const handle = await page.waitForSelector('iframe[sandbox="allow-scripts"]')
      const frame = await handle!.contentFrame()
      await frame!.waitForFunction(() => (document.getElementById('pic') as HTMLImageElement)?.naturalWidth > 0)
      expect(await frame!.evaluate(() => (document.getElementById('pic') as HTMLImageElement).src)).toMatch(/^blob:/)
    })
  },
)
