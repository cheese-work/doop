import { symlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot.ts'
import { browserRig, pagePerTest } from './browser.ts'
import { Client, startServer, type Server } from './harness.ts'

describe.skipIf(!findBrowserPath())('committed GitHub HTML import', () => {
  const pages = pagePerTest()
  const github = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://github.test').pathname
    if (pathname === '/repos/acme/site/contents/home.html') {
      res.setHeader('Content-Type', 'text/html')
      res.end('<!doctype html><html><body><h1>Committed home page</h1></body></html>')
      return
    }
    const routes: Record<string, unknown> = {
      '/repos/acme/site': { default_branch: 'main' },
      '/repos/acme/site/git/trees/main': { tree: [{ path: 'home.html', type: 'blob' }], truncated: false },
    }
    if (!(pathname in routes)) {
      res.writeHead(404).end()
      return
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(routes[pathname]))
  })
  let server: Server
  let owner: Client

  beforeAll(async () => {
    await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve))
    const address = github.address()
    if (!address || typeof address === 'string') throw new Error('no GitHub fixture')
    server = await startServer({
      GITHUB_API_URL: `http://127.0.0.1:${address.port}`,
      NODE_ENV: 'production',
      BETTER_AUTH_SECRET: 'test-only-github-html-import-secret',
      REQUIRE_EMAIL_VERIFICATION: 'false',
      RESIDENT_TASK_LIMIT: '0',
    })
    symlinkSync(browserRig().builtDir, path.join(server.dataDir, 'dist'), 'dir')
    owner = await new Client(server).signUp('github-html@test.dev', 'Importer')
  }, 70_000)

  afterAll(async () => {
    await server?.stop()
    await new Promise<void>((resolve) => github.close(() => resolve()))
  })

  it.each([1440, 390])(
    'lands the chosen page without connecting AI at %ipx',
    async (width) => {
      const { id } = await (await owner.post('/api/canvases', { name: 'Committed HTML' })).json()
      const connected = await owner.post(`/api/canvases/${id}/github`, {
        repo: 'acme/site',
        token: 'test-github-token',
      })
      expect(connected.status).toBe(200)
      const page = await pages.open()
      await page.setViewport({ width, height: 900 })
      await page
        .browserContext()
        .setCookie(...Array.from(owner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
      await page.goto(`${server.base}/c/${id}?import=github`)
      await page.locator('[data-slot="modal"] ::-p-text(Pick screens to import)').click()
      await page.waitForSelector('::-p-text(No AI is connected yet)')
      await page.locator('::-p-text(/home.html)').click()
      const screenshots = process.env.DOOP_GITHUB_IMPORT_SCREENSHOTS
      if (screenshots) await page.screenshot({ path: path.join(screenshots, `github-html-picker-${width}.png`) })
      await page.locator('::-p-aria([name="Import 1 screen"][role="button"])').click()

      await page.waitForSelector('::-p-text(1 item imported)')
      await page.waitForSelector('[data-testid="github-review-status"]', { hidden: true })
      await page.waitForSelector('[data-frame-title]')
      const canvas = await (await owner.get(`/api/canvases/${id}`)).json()
      expect(canvas.frames).toHaveLength(1)
      expect(canvas.frames[0].html).toContain('<h1>Committed home page</h1>')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      if (screenshots) await page.screenshot({ path: path.join(screenshots, `github-html-canvas-${width}.png`) })
    },
    50_000,
  )
})
