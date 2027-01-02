import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { mountMarkerHtml } from '../shared/mountApps'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest, serveBuilt, type BuiltServer } from './browser'
import { freePort, startServer, type Server } from './harness'
import type { ElementComment, Frame } from '../shared/types'

/* CHE-13187: a layer, a rectangle and an arrow drawn on one layer of a live mount, in Chromium, through the real
   FrameView and a real server. Each comment carries the layer's id path as its selector and the layer's Kotlin
   `sourceRef`, and both come back from `get_comments`. The mount is a neutral page speaking doop-mount/v1
   (`tests/fixtures/mountCommentsPage.html`): SampleScreen > Card > CtaButton (`SampleScreen.kt:36`). */

interface Harness {
  seed: (frame: Frame) => void
  setTool: (tool: string) => void
  state: () => { mount?: { nodes?: unknown[] } }
}
/* Page callbacks run in the browser, so they reach the harness through `window`; a Node-side helper is not defined there. */
type HarnessWindow = { mountHarness: Harness }

const COMMENTS_PATH = /\/api\/frames\/[^/]+\/comments$/

describe.skipIf(!findBrowserPath())('comments on a mount layer', { timeout: 90_000 }, () => {
  const pages = pagePerTest()
  let web: BuiltServer
  let server: Server
  let page: Page

  beforeAll(async () => {
    const port = await freePort()
    web = await serveBuilt({
      '/api': { target: `http://localhost:${port}` },
      '/ws': { target: `ws://localhost:${port}`, ws: true },
    })
    server = await startServer({ PORT: String(port), BETTER_AUTH_URL: web.origin })
  }, 60_000)
  afterAll(async () => {
    await web?.close()
    await server?.stop()
  })

  async function getComments(key: string, canvasId: string, frameId: string) {
    const res = await fetch(`${server.base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_comments', arguments: { canvas_id: canvasId, frame_id: frameId } },
      }),
    })
    const text = await res.text()
    const data = text.startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data: ')) ?? '').slice(6)
    const body = JSON.parse(data) as { result?: { content?: { type: string; text?: string }[] } }
    return JSON.parse(body.result?.content?.find((b) => b.type === 'text')?.text ?? '[]') as ElementComment[]
  }

  it('shows the recorded branch when opening a new plain pin on a live mount', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(`${web.origin}/tests/fixtures/neutralMount.html`)
    const { canvasId, frameId, commentId } = await page.evaluate(async (html) => {
      const json = async (path: string, body: unknown, method = 'POST') => {
        const payload = {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
        const res = await fetch(path, method === 'PUT' ? { ...payload, method: 'PUT' } : { ...payload, method: 'POST' })
        if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
        return res.json()
      }
      await json('/api/auth/sign-up/email', {
        name: 'Plain Pin Tester',
        email: 'plain-pin@test.dev',
        password: 'password12345',
      })
      const canvas = await json('/api/canvases', { name: 'Live preview' })
      const pageId = 'live-branch'
      await json(
        `/api/canvases/${canvas.id}/pages`,
        {
          expectedPages: canvas.pages?.length ? canvas.pages : [{ id: `${canvas.id}:page1`, name: 'Page 1' }],
          pages: [{ id: pageId, name: 'Main', mount: { kind: 'branch', app: 'sa004', branch: 'main' } }],
        },
        'PUT',
      )
      const frame = await json(`/api/canvases/${canvas.id}/frames`, {
        pageId,
        name: 'Home',
        x: 0,
        y: 0,
        width: 390,
        height: 844,
        html,
      })
      const comment = await json(`/api/frames/${frame.id}/comments`, { text: 'Plain pin', x: 40, y: 20 })
      return { canvasId: canvas.id, frameId: frame.id, commentId: comment.id }
    }, mountMarkerHtml('/api/mounts/apps/sa004/main/?screen=Home'))

    await page.goto(`${web.origin}/c/${canvasId}?frame=${frameId}&comment=${commentId}`)
    await page.waitForSelector('[data-comment-popover]')
    const thread = await page.$eval('[data-comment-popover]', (element) => element.textContent)
    expect(thread).toContain('Plain pin')
    expect(thread).toContain('SA004 / main')
    expect(thread).not.toContain('Earlier preview')
    expect(thread).not.toContain('branch unknown')
  })

  it('sends the node path and the Kotlin sourceRef for a layer, a box and an arrow on the cta button', async () => {
    page = await pages.open()
    page.setDefaultTimeout(15_000)
    await page.setViewport({ width: 1400, height: 900 })
    await page.goto(`${web.origin}/tests/fixtures/neutralMount.html`)
    await page.waitForFunction(() => typeof (window as unknown as { mountHarness?: object }).mountHarness === 'object')

    const mountUrl = `${web.origin}/tests/fixtures/mountCommentsPage.html`
    const setup = await page.evaluate(async (url) => {
      const json = async (path: string, body: unknown) => {
        const res = await fetch(path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
        return res.json()
      }
      await json('/api/auth/sign-up/email', {
        name: 'Mount Tester',
        email: 'mount-comments@test.dev',
        password: 'password12345',
      })
      const canvas = await json('/api/canvases', { name: 'Mounted app' })
      const frame = await json(`/api/canvases/${canvas.id}/frames`, {
        name: 'Sample',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${url}"></head><body></body></html>`,
      })
      const key = await json('/api/agent-keys', { name: 'claude-desktop' })
      return { canvasId: canvas.id as string, frame: frame as Frame, key: key.secret as string }
    }, mountUrl)

    const posts: { body: Record<string, unknown> }[] = []
    page.on('request', (request) => {
      if (request.method() === 'POST' && COMMENTS_PATH.test(new URL(request.url()).pathname))
        posts.push({ body: JSON.parse(request.postData() ?? '{}') as Record<string, unknown> })
    })

    /* The harness seeds its own one-page canvas, so the server's page id would put the frame on a page that is not
       shown: seed the frame without it, like the other mount browser tests do. */
    const seeded: Frame = { ...setup.frame, pageId: undefined }
    await page.evaluate((frame) => (window as unknown as HarnessWindow).mountHarness.seed(frame), seeded as never)
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    /* the mount reported its tree */
    await page.waitForFunction(
      () => ((window as unknown as HarnessWindow).mountHarness.state().mount?.nodes?.length ?? 0) > 0,
    )

    const text = 'Màu nút này quá nhạt'
    const setTool = (tool: 'comment' | 'arrow') =>
      page.evaluate((t) => (window as unknown as HarnessWindow).mountHarness.setTool(t), tool)
    /* a gesture on the frame's annotation surface, in the frame's design px */
    async function gesture(from: [number, number], to: [number, number]) {
      const surface = await page.waitForSelector('[data-testid="mount-annotation-surface"]')
      const box = (await surface!.boundingBox())!
      await page.mouse.move(box.x + from[0], box.y + from[1])
      await page.mouse.down()
      await page.mouse.move(box.x + to[0], box.y + to[1], { steps: 6 })
      await page.mouse.up()
    }
    async function post() {
      await page.waitForSelector('textarea')
      await page.type('textarea', text)
      const sent = page.waitForResponse(
        (r) => r.request().method() === 'POST' && COMMENTS_PATH.test(new URL(r.url()).pathname),
      )
      for (const button of await page.$$('button')) {
        if ((await button.evaluate((el) => el.textContent?.trim())) === 'Post') {
          await button.click()
          break
        }
      }
      expect((await sent).ok()).toBe(true)
      await page.waitForFunction(() => !document.querySelector('textarea'))
      /* close the thread the post may leave open; the next gesture picks its tool again */
      await page.keyboard.press('Escape')
    }

    /* a click on the cta button, a box drawn around it, an arrow pointing at it */
    await setTool('comment')
    await gesture([30, 110], [30, 110])
    await post()
    await setTool('comment')
    await gesture([224, 150], [18, 98])
    await post()
    await setTool('arrow')
    await gesture([300, 250], [30, 110])
    await post()

    expect(posts).toHaveLength(3)
    expect(posts.map((p) => (p.body.annotation as { kind: string }).kind)).toEqual(['layer', 'rect', 'arrow'])
    for (const { body } of posts) {
      expect(body.selector).toBe('mount:root > card > cta')
      expect(body.text).toBe(text)
      expect(body.sourceRef).toMatchObject({ file: 'SampleScreen.kt', line: 36, nodeId: 'cta', selector: 'mount:cta' })
    }

    const read = await getComments(setup.key, setup.canvasId, setup.frame.id)
    expect(read).toHaveLength(3)
    for (const c of read) {
      expect(c.text).toBe(text)
      expect(c.sourceRef).toMatchObject({ file: 'SampleScreen.kt', line: 36, nodeId: 'cta', selector: 'mount:cta' })
    }
  })
})
