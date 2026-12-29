import { createServer, get, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { brotliCompressSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { Client, startServer, type Server } from './harness.ts'

/**
 * /api/mounts/* end to end: the authenticated same-origin door in front of the mount upstream.
 * A real doop server, a real upstream, and a real session cookie.
 */

const WASM = Buffer.from('wasm-bytes-'.repeat(2000))
const WASM_BR = brotliCompressSync(WASM)
const previewPath = '/apps/demo/main/snapshots/' + 'a'.repeat(64) + '.webp'

let upstream: HttpServer
let server: Server
let seen: { method: string; url: string; headers: IncomingMessage['headers']; bodyBytesSent: number }[] = []

function handle(req: IncomingMessage, res: ServerResponse) {
  const url = (req.url ?? '').replace(/^\/mount/, '')
  let bodyBytesSent = 0
  if (url === '/assets/engine-3f9a1c2b.wasm' || url === '/658820f72b4617efb380.wasm') {
    res.writeHead(200, {
      'Content-Type': 'application/wasm',
      'Content-Encoding': 'br',
      'Content-Length': WASM_BR.length,
      'Cache-Control': 'no-store',
    })
    if (req.method === 'HEAD') {
      res.end()
    } else {
      bodyBytesSent = WASM_BR.length
      res.end(WASM_BR)
    }
  } else if (url === '/short-lived.txt') {
    res.writeHead(200, { 'Content-Type': 'text/css', 'Cache-Control': 'max-age=60' }).end('a{}')
  } else if (url === previewPath) {
    res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-cache' })
    res.end('preview')
  } else if (url === '/mount.js') {
    const js = 'console.log("mount")'
    res.writeHead(200, { 'Content-Type': 'application/javascript' })
    if (req.method === 'HEAD') {
      res.end()
    } else {
      bodyBytesSent = Buffer.byteLength(js)
      res.end(js)
    }
  } else if (url === '/index.html?component=x') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    const html = '<html>mount</html>'
    if (req.method === 'HEAD') {
      res.end()
    } else {
      bodyBytesSent = Buffer.byteLength(html)
      res.end(html)
    }
  } else if (url === '/secret') {
    res.writeHead(200).end(req.method === 'HEAD' ? undefined : 'secret')
  } else {
    res.writeHead(404).end(req.method === 'HEAD' ? undefined : 'nope')
  }
  seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, bodyBytesSent })
}

beforeAll(async () => {
  upstream = createServer(handle)
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/mount`
  server = await startServer({ MOUNT_UPSTREAM_URL: url })
}, 70_000)

afterAll(async () => {
  await server?.stop()
  await new Promise((r) => upstream?.close(r))
})

describe('GET /api/mounts/*', () => {
  it('refuses a request with no session cookie with 401 and reaches no upstream', async () => {
    seen = []
    const res = await fetch(`${server.base}/api/mounts/assets/engine-3f9a1c2b.wasm`)
    expect(res.status).toBe(401)
    expect(seen).toEqual([])
  })

  it('serves a hashed .wasm with its encoding and an immutable cache header', async () => {
    const client = await new Client(server).signUp('mounts@example.test', 'Mounts')
    seen = []
    const res = await client.get('/api/mounts/assets/engine-3f9a1c2b.wasm')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-encoding')).toBe('br')
    expect(res.headers.get('content-type')).toBe('application/wasm')
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(Buffer.from(await res.arrayBuffer()).equals(WASM)).toBe(true)
    /* the upstream sees the mount path alone, never the session */
    expect(seen[0]?.url).toBe('/mount/assets/engine-3f9a1c2b.wasm')
    expect(seen[0]?.headers.cookie).toBeUndefined()
  })

  it('forwards HEAD upstream without fetching or returning a body', async () => {
    const client = await new Client(server).signUp('mounts-head@example.test', 'MountsHead')
    seen = []
    const res = await client.req('/api/mounts/assets/engine-3f9a1c2b.wasm', { method: 'HEAD' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-encoding')).toBe('br')
    expect(res.headers.get('content-type')).toBe('application/wasm')
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(res.headers.get('content-length')).toBe(String(WASM_BR.length))
    expect((await res.arrayBuffer()).byteLength).toBe(0)
    expect(seen[0]?.method).toBe('HEAD')
    expect(seen[0]?.bodyBytesSent).toBe(0)
  })

  it('keeps an unhashed page private when upstream omits Cache-Control and passes the query through', async () => {
    const client = await new Client(server).signUp('mounts2@example.test', 'Mounts')
    const res = await client.get('/api/mounts/index.html?component=x')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private')
    expect(await res.text()).toBe('<html>mount</html>')

    const hashedChunk = await client.get('/api/mounts/658820f72b4617efb380.wasm')
    expect(hashedChunk.status).toBe(200)
    expect(hashedChunk.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    const unhashedJs = await client.get('/api/mounts/mount.js')
    expect(unhashedJs.status).toBe(200)
    expect(unhashedJs.headers.get('cache-control')).toBe('private')
  })

  it('caches a content-addressed preview only for the browser session that fetched it', async () => {
    const client = await new Client(server).signUp('thumb@example.test', 'Thumbnails')
    const path = '/api/mounts' + previewPath
    expect((await fetch(server.base + path)).status).toBe(401)
    const preview = await client.get(path)
    expect(preview.status).toBe(200)
    expect(preview.headers.get('vary')?.toLowerCase()).toContain('cookie')
    expect(preview.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
    const missing = await client.get(path.replace('a'.repeat(64), 'b'.repeat(64)))
    expect(missing.status).toBe(404)
    expect(missing.headers.get('cache-control')).not.toContain('immutable')
  })

  it('stays inside the mount path and allows only GET, HEAD and POST', async () => {
    const client = await new Client(server).signUp('mounts3@example.test', 'Mounts')
    seen = []
    /* a literal `%2e%2e/` segment is collapsed by the URL parser before it is sent, so only encoded separators reach the server */
    for (const p of ['/api/mounts/..%2fsecret', '/api/mounts/a%2f..%2f..%2fsecret', '/api/mounts/a%5c..%5csecret']) {
      expect((await client.get(p)).status).toBe(400)
    }
    expect((await client.delete('/api/mounts/assets/engine-3f9a1c2b.wasm')).status).toBe(405)
    expect((await client.req('/api/mounts/assets/engine-3f9a1c2b.wasm', { method: 'PUT' })).status).toBe(405)
    expect(seen).toEqual([])
  })
})

describe('a mount is isolated from the viewer (RC-549)', () => {
  const PAGE = '/api/mounts/index.html?component=x'
  /* node:http, because fetch writes its own Sec-Fetch-Mode */
  const navigate = (path: string, cookie: string) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const headers = { 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html', Cookie: cookie }
      get(server.base + path, { headers }, (res) => resolve(res.resume())).on('error', reject)
    })
  let client: Client
  let ticketed = ''

  beforeAll(async () => {
    client = await new Client(server).signUp('isolated@example.test', 'Isolated')
    const res = await navigate(PAGE, client.header())
    expect(res.statusCode).toBe(302)
    ticketed = res.headers.location ?? ''
  })

  const anonymous = (path: string, init?: RequestInit) => fetch(server.base + path, { redirect: 'manual', ...init })
  const ticketedFile = (file: string) => ticketed.replace(/index\.html.*/, file)

  it('sandboxes every mount response, so a tab is as isolated as a frame', async () => {
    for (const res of [await client.get(PAGE), await client.get('/api/mounts/nope'), await anonymous(ticketed)])
      expect(res.headers.get('content-security-policy')).toBe('sandbox allow-scripts allow-forms')
  })

  it('sends a page navigation to a ticketed URL that needs no cookie', async () => {
    expect(ticketed).toMatch(/^\/api\/mount-files\/[\w.-]+\/index\.html\?component=x$/)
    const res = await anonymous(ticketed)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('<html>mount</html>')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('keeps a ticketed hashed asset out of shared caches', async () => {
    const res = await anonymous(ticketedFile('658820f72b4617efb380.wasm'))
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
  })

  it('adds the page bridge to a page the frame navigates to, and to nothing else', async () => {
    const body = (path: string) =>
      new Promise<string>((resolve, reject) => {
        const headers = { 'Sec-Fetch-Mode': 'navigate', 'Accept-Encoding': 'br' }
        get(server.base + path, { headers }, (res) => {
          let text = ''
          res.on('data', (chunk) => (text += chunk))
          res.on('end', () => resolve(text))
        }).on('error', reject)
      })
    expect(await body(ticketed)).toMatch(
      /^<html><script>\(function mountPageBridge.*"doop-page\/v1", false\)<\/script>mount<\/html>$/s,
    )
    expect(await (await anonymous(ticketed)).text()).toBe('<html>mount</html>')
  })

  it('marks every cacheable ticketed answer private', async () => {
    const res = await anonymous(ticketedFile('short-lived.txt'))
    expect(res.headers.get('cache-control')).toBe('private, max-age=60')
  })

  it('leaves signed-out and cookie requests to the mount URL as they were', async () => {
    expect((await navigate(PAGE, '')).statusCode).toBe(401)
    expect((await client.get(PAGE)).headers.get('access-control-allow-origin')).toBeNull()
  })

  it('refuses a ticket for another path, an altered ticket and a write', async () => {
    seen = []
    expect((await anonymous(ticketedFile('assets/engine-3f9a1c2b.wasm'))).status).toBe(401)
    expect((await anonymous(ticketed.replace('/index.html', 'A/index.html'))).status).toBe(401)
    expect((await anonymous(ticketed, { method: 'POST' })).status).toBe(405)
    expect(seen).toEqual([])
  })

  it('refuses to hand out a service worker script', async () => {
    seen = []
    for (const path of ['/api/mounts/mount.js', ticketedFile('mount.js')])
      expect((await client.req(path, { headers: { 'Service-Worker': 'script' } })).status).toBe(403)
    expect(seen).toEqual([])
  })

  it.each(['null', 'https://evil.example'])(
    'refuses a write with the session cookie from Origin %s',
    async (origin) => {
      const res = await client.req('/api/canvases', {
        method: 'POST',
        headers: { Origin: origin },
        body: JSON.stringify({ name: 'forged' }),
      })
      expect(res.status).toBe(403)
    },
  )

  it('accepts a write from its own origin', async () => {
    const res = await client.req('/api/canvases', {
      method: 'POST',
      headers: { Origin: server.base },
      body: JSON.stringify({ name: 'mine' }),
    })
    expect(res.status).toBe(200)
  })

  const openSocket = (origin: string) =>
    new Promise<string>((resolve) => {
      const ws = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { Cookie: client.header(), origin } })
      ws.on('open', () => {
        ws.close()
        resolve('open')
      })
      ws.on('error', (e) => resolve(e.message))
    })

  it.each(['null', 'https://evil.example'])(
    'refuses a socket with the session cookie from Origin %s',
    async (origin) => {
      expect(await openSocket(origin)).toBe('Unexpected server response: 401')
    },
  )

  it('opens a socket from its own origin', async () => {
    expect(await openSocket(server.base)).toBe('open')
  })
})
