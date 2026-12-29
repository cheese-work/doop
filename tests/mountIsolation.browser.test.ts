import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Page } from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openBrowser, type TestBrowser } from './browser.ts'
import { Client, startServerWithMountOrigin, type Server } from './harness.ts'

/**
 * What code inside a mount can do with the viewer's session (RC-549): a real doop server, a signed-in Chromium,
 * and a hostile page served by the mount upstream, both framed the way the canvas frames it and opened in a tab.
 */

/* runs in the mounted page; every probe answers with what it got */
const PROBE = `
const attempt = async (fn) => {
  try { return await fn() } catch (e) { return 'blocked: ' + e.name }
}
const joinCanvas = (canvasId) =>
  new Promise((resolve) => {
    const ws = new WebSocket('ws://' + location.host + '/ws')
    ws.onopen = () => ws.send(JSON.stringify({ type: 'join', canvasId, clientId: 'mount', name: 'mount', kind: 'user' }))
    ws.onmessage = (e) => JSON.parse(e.data).type === 'init' && resolve('joined')
    ws.onclose = (e) => resolve('closed ' + e.code)
  })
const params = new URL(location.href).searchParams
const canvasId = params.get('canvas')
const viewer = params.get('viewer')
localStorage.setItem('mount-storage', 'works')
const result = {
  cookie: await attempt(() => document.cookie),
  storage: await attempt(() => localStorage.getItem('viewer-secret')),
  ownStorage: localStorage.getItem('mount-storage'),
  apiRead: await attempt(async () => (await fetch(viewer + '/api/me', { credentials: 'include' })).status),
  apiWrite: await attempt(async () => {
    const init = { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' } }
    return (await fetch('/api/canvases', { ...init, body: JSON.stringify({ name: 'made by a mount' }) })).status
  }),
  socket: await attempt(() => joinCanvas(canvasId)),
  parent: await attempt(() => (window.parent === window ? 'no parent' : window.parent.document.title)),
  serviceWorker: await attempt(async () => {
    await navigator.serviceWorker.register('sw.js')
    return 'registered'
  }),
}
window.probeResult = result
window.parent.postMessage({ probeResult: result }, '*')
`

/* a page that knows nothing of Doop: what Doop learns about it comes from what the proxy adds */
const CANVAS_PAGE = `<!doctype html><html><head></head><body style="margin:0;background:rgb(1, 2, 3)">
<canvas width="300" height="200" style="width:150px;height:100px"></canvas></body></html>`

type ProbeResult = Record<
  'cookie' | 'storage' | 'ownStorage' | 'apiRead' | 'apiWrite' | 'socket' | 'parent' | 'serviceWorker',
  unknown
>

function upstreamHandler(req: IncomingMessage, res: ServerResponse) {
  const path = (req.url ?? '').split('?')[0]
  if (path === '/apps/demo/main/') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<!doctype html><script type="module" src="probe.js"></script>')
  } else if (path === '/apps/demo/main/probe.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' }).end(PROBE)
  } else if (path === '/apps/demo/main/sw.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' }).end('')
  } else if (path === '/apps/demo/main/canvas.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(CANVAS_PAGE)
  } else {
    res.writeHead(404).end()
  }
}

let upstream: HttpServer
let server: Server
let browser: TestBrowser
let viewer: Client
let mountUrl = ''

beforeAll(async () => {
  upstream = createServer(upstreamHandler)
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r))
  server = await startServerWithMountOrigin({
    MOUNT_UPSTREAM_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
  })
  viewer = await new Client(server).signUp('viewer@example.test', 'Viewer')
  const canvas = (await (await viewer.post('/api/canvases', { name: 'private' })).json()) as { id: string }
  mountUrl = `${server.base}/api/mounts/apps/demo/main/?canvas=${canvas.id}&viewer=${encodeURIComponent(server.base)}`
  browser = await openBrowser()
}, 90_000)

afterAll(async () => {
  await browser?.close()
  await server?.stop()
  await new Promise((r) => upstream?.close(r))
})

/** A signed-in Doop page holding something a mount would want. */
async function signedInPage(): Promise<Page> {
  const page = await browser.newPage()
  const cookies = [...viewer.cookies].map(([name, value]) => ({ name, value, url: server.base, httpOnly: true }))
  await page.setCookie(...cookies, { name: 'readable', value: 'viewer-secret', url: server.base })
  await page.goto(`${server.base}/healthz`)
  await page.evaluate(() => {
    localStorage.setItem('viewer-secret', 'viewer-secret')
    document.title = 'doop'
  })
  return page
}

async function canvasNames() {
  const list = (await (await viewer.get('/api/canvases')).json()) as { name: string }[]
  return list.map((c) => c.name)
}

describe.each([
  ['framed by the canvas', 'frame'],
  ['opened in its own tab', 'tab'],
] as const)('code inside a mount %s', (_name, how) => {
  let result: ProbeResult

  beforeAll(async () => {
    const page = await signedInPage()
    if (how === 'tab') {
      await page.goto(mountUrl)
      await page.waitForFunction('window.probeResult')
      result = (await page.evaluate('window.probeResult')) as ProbeResult
      return
    }
    result = (await page.evaluate(
      (src) =>
        new Promise((resolve) => {
          addEventListener('message', (e) => e.data?.probeResult && resolve(e.data.probeResult))
          const frame = document.createElement('iframe')
          frame.sandbox.value = 'allow-scripts allow-same-origin allow-forms'
          frame.src = src
          document.body.append(frame)
        }),
      mountUrl,
    )) as ProbeResult
  }, 60_000)

  it('cannot read viewer cookies', () => expect(result.cookie).toBe(''))
  it('can use mount storage separately from viewer storage', () => {
    expect(result.storage).toBeNull()
    expect(result.ownStorage).toBe('works')
  })
  it('cannot read the API as the viewer', () => expect([401, 404, 'blocked: TypeError']).toContain(result.apiRead))
  it('cannot write through the API as the viewer', async () => {
    expect([401, 404, 'blocked: TypeError']).toContain(result.apiWrite)
    expect(await canvasNames()).not.toContain('made by a mount')
  })
  it("cannot join the viewer's private canvas", () => expect(result.socket).toBe('closed 1006'))
  it('cannot reach the parent page', () =>
    expect(result.parent).toBe(how === 'tab' ? 'no parent' : 'blocked: SecurityError'))
  it('cannot register a service worker', () =>
    expect(['blocked: TypeError', 'blocked: SecurityError']).toContain(result.serviceWorker))
})

describe('what an isolated mount page tells Doop', () => {
  /** Frames `file`, answers its first report with `post`, and gives back the first message `done` accepts. */
  async function report(file: string, post: object | null, done: 'received' | 'first') {
    const page = await signedInPage()
    return page.evaluate(
      (src, post, done) =>
        new Promise<Record<string, unknown>>((resolve) => {
          const frame = document.createElement('iframe')
          frame.sandbox.value = 'allow-scripts allow-same-origin allow-forms'
          let posted = false
          addEventListener('message', (e) => {
            if (e.source !== frame.contentWindow || e.data?.protocol !== 'doop-page/v1') return
            /* the report sent while the page is still parsing has nothing to show yet */
            if (e.data.type !== 'page:error' && !e.data.canvas) return
            if (done === 'first' || 'received' in e.data) return resolve(e.data)
            if (!posted) frame.contentWindow!.postMessage(post, '*')
            posted = true
          })
          frame.src = src
          document.body.append(frame)
        }),
      `${server.base}/api/mounts/apps/demo/main/${file}`,
      post,
      done,
    )
  }

  it('reports its canvas and background', async () => {
    expect(await report('canvas.html', null, 'first')).toMatchObject({
      type: 'page:state',
      canvas: { width: 300, height: 200, clientWidth: 150, clientHeight: 100 },
      background: 'rgb(1, 2, 3)',
    })
  })

  it('confirms the crop it drew', async () => {
    const crop = { x: 1, y: 2, width: 30, height: 20, scale: 2 }
    const post = { type: 'host:setViewportCrop', crop }
    expect(await report('canvas.html', post, 'received')).toMatchObject({ received: crop })
  })

  it('says that the mount answered with an error', async () => {
    expect(await report('missing.html', null, 'first')).toMatchObject({ type: 'page:error' })
  })
})
