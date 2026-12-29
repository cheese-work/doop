import {
  createServer as createHttpServer,
  request as rawRequest,
  type IncomingMessage,
  type Server as HttpServer,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, startServerWithMountOrigin, type Server } from './harness.ts'

/**
 * /api/mounts/* reverse proxy (CHE-12850): a real Doop server in front of a real
 * upstream (a stand-in for the X99 mount host), exercised over HTTP.
 */

const VIDEO = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz')

interface Seen {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: string
}

let upstream: HttpServer
let upstreamBase: string
let seen: Seen[] = []
let server: Server // configured with MOUNT_UPSTREAM_URL
let bare: Server // MOUNT_UPSTREAM_URL unset
let user: Client
let bareUser: Client

beforeAll(async () => {
  upstream = createHttpServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      })
      if (req.url === '/code-worker/apply' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ applied: true, echo: JSON.parse(Buffer.concat(chunks).toString()) }))
      }
      if (req.url?.split('?')[0] === '/media/clip.mp4') {
        const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
        if (range) {
          const [start, end] = [Number(range[1]), Number(range[2])]
          res.writeHead(206, {
            'Content-Type': 'video/mp4',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${VIDEO.length}`,
            'Content-Length': String(end - start + 1),
            'Cache-Control': 'public, max-age=60',
          })
          return res.end(VIDEO.subarray(start, end + 1))
        }
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Length': String(VIDEO.length),
        })
        return res.end(VIDEO)
      }
      if (req.url === '/hang') return // never answers
      if (req.url === '/slow' || req.url === '/compile-check') {
        // silent for longer than the ordinary bound, shorter than the compile bound
        return void setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, path: req.url }))
        }, 1500)
      }
      if (req.url === '/apps/demo/feature%2Fx/meta.json' || req.url === '/apps/demo/main/meta.json') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' })
        return res.end(JSON.stringify({ app: 'demo', branch: 'main' }))
      }
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: 'http://evil.example/' })
        return res.end()
      }
      if (req.url === '/app.wasm') {
        res.writeHead(200, { 'Content-Type': 'application/wasm', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' })
        return res.end(Buffer.from([0x1f, 0x8b, 0x08, 0x00])) // opaque bytes: must reach the client untouched
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('nope')
    })
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  upstreamBase = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
  ;[server, bare] = await Promise.all([startServerWithMountOrigin({ MOUNT_UPSTREAM_URL: upstreamBase }), startServer()])
  user = await new Client(server).signUp('mounts@test.dev', 'Mounts')
  bareUser = await new Client(bare).signUp('mounts-bare@test.dev', 'Mounts Bare')
}, 70_000)

afterAll(async () => {
  await server?.stop()
  await bare?.stop()
  await new Promise((resolve) => upstream?.close(resolve))
})

/** A request line sent verbatim: fetch() would collapse `..` and `//` before they reach the server. */
function rawGet(target: Server, path: string, cookie: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = rawRequest(
      {
        host: '127.0.0.1',
        port: target.port,
        method: 'GET',
        path,
        headers: { Host: new URL(target.base).host, Cookie: cookie },
      },
      (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      },
    )
    req.on('error', reject)
    req.end()
  })
}

describe('/api/mounts upstream proxy', () => {
  it('fails closed with 404 JSON when MOUNT_UPSTREAM_URL is unset', async () => {
    const res = await bareUser.get('/api/mounts/media/clip.mp4')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'mounts not configured' })
  })

  it('refuses an unauthenticated request with 401 and never calls the upstream', async () => {
    seen = []
    const res = await new Client(server).get('/api/mounts/media/clip.mp4')
    expect(res.status).toBe(401)
    expect(seen).toEqual([])
  })

  it('rejects traversal, protocol-relative, backslash and scheme paths with 400 before proxying', async () => {
    seen = []
    const cookie = user.header()
    for (const path of [
      '/api/mounts/../etc/passwd',
      '/api/mounts/media/../../etc/passwd',
      '/api/mounts/%2e%2e/etc/passwd',
      '/api/mounts/%2E%2E%2fetc/passwd',
      '/api/mounts//evil.com/x',
      '/api/mounts/media//x',
      '/api/mounts/media\\..\\x',
      '/api/mounts/media%5cx',
      '/api/mounts/http://evil.com/x',
      '/api/mounts/media%2fhttp%3a%2f%2fevil.com',
      '/api/mounts/%252e%252e/x',
      '/api/mounts/media%00.mp4',
    ]) {
      expect(await rawGet(server, path, cookie), path).toBe(400)
    }
    expect(seen).toEqual([])
  })

  it('serves a Range request as 206 with exact Content-Range, Accept-Ranges and Content-Type', async () => {
    seen = []
    const res = await user.req('/api/mounts/media/clip.mp4?v=1', { headers: { Range: 'bytes=0-15' } })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 0-15/36')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('content-type')).toBe('video/mp4')
    expect(res.headers.get('cache-control')).toBe('public, max-age=60')
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('0123456789abcdef')
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe('/media/clip.mp4?v=1')
    expect(seen[0]!.headers.range).toBe('bytes=0-15')
  })

  it('serves a nested apps/<app>/<branch>/meta.json, an encoded branch slash included, with its Cache-Control', async () => {
    seen = []
    const res = await user.get('/api/mounts/apps/demo/main/meta.json')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect(await res.json()).toEqual({ app: 'demo', branch: 'main' })
    expect(seen[0]!.url).toBe('/apps/demo/main/meta.json')
    const encoded = await user.get('/api/mounts/apps/demo/feature%2Fx/meta.json')
    expect(encoded.status).toBe(200)
    expect(seen[1]!.url).toBe('/apps/demo/feature%2Fx/meta.json')
  })

  it('keeps the session cookie away from the upstream and marks the response private when it set no policy', async () => {
    seen = []
    const res = await user.get('/api/mounts/media/clip.mp4')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toMatch(/private/)
    await res.arrayBuffer()
    expect(seen[0]!.headers.cookie).toBeUndefined()
    expect(seen[0]!.headers.authorization).toBeUndefined()
  })

  it('forwards a POST body to /api/mounts/code-worker/apply and returns the upstream answer', async () => {
    seen = []
    const res = await user.post('/api/mounts/code-worker/apply', { patch: 'diff --git a b', n: 2 })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ applied: true, echo: { patch: 'diff --git a b', n: 2 } })
    expect(seen[0]!.method).toBe('POST')
    expect(JSON.parse(seen[0]!.body)).toEqual({ patch: 'diff --git a b', n: 2 })
    expect(seen[0]!.headers['content-type']).toContain('application/json')
  })

  it('passes Content-Encoding through without decoding the bytes', async () => {
    const res = await user.req('/api/mounts/app.wasm', { headers: { 'Accept-Encoding': 'identity' } })
    expect(res.headers.get('content-type')).toBe('application/wasm')
    const raw = await new Promise<Buffer>((resolve, reject) => {
      rawRequest(
        {
          host: '127.0.0.1',
          port: server.port,
          path: '/api/mounts/app.wasm',
          headers: { Host: new URL(server.base).host, Cookie: user.header(), 'Accept-Encoding': 'gzip' },
        },
        (r) => {
          expect(r.headers['content-encoding']).toBe('gzip')
          const chunks: Buffer[] = []
          r.on('data', (c: Buffer) => chunks.push(c))
          r.on('end', () => resolve(Buffer.concat(chunks)))
        },
      )
        .on('error', reject)
        .end()
    })
    expect([...raw]).toEqual([0x1f, 0x8b, 0x08, 0x00])
  })

  it('relays an upstream 404, answers 502 for an upstream redirect, and refuses other methods', async () => {
    expect((await user.get('/api/mounts/missing')).status).toBe(404)
    expect((await user.get('/api/mounts/redirect')).status).toBe(502)
    expect((await user.delete('/api/mounts/media/clip.mp4')).status).toBe(405)
  })

  it('answers 502 JSON when the upstream is unreachable', async () => {
    const dead = createHttpServer()
    await new Promise<void>((resolve) => dead.listen(0, '127.0.0.1', resolve))
    const port = (dead.address() as AddressInfo).port
    await new Promise((resolve) => dead.close(resolve))
    const down = await startServer({ MOUNT_UPSTREAM_URL: `http://127.0.0.1:${port}` })
    try {
      const client = await new Client(down).signUp('mounts-down@test.dev', 'Down')
      const res = await client.get('/api/mounts/anything')
      expect(res.status).toBe(502)
      expect(await res.json()).toEqual({ error: 'mount upstream unavailable' })
    } finally {
      await down.stop()
    }
  }, 70_000)

  it('gives POST /api/mounts/compile-check the longer bound while other routes keep the ordinary one', async () => {
    // test intervals: ordinary 500 ms, compile 5 s; the upstream answers both after 1.5 s
    const bounded = await startServer({
      MOUNT_UPSTREAM_URL: upstreamBase,
      MOUNT_UPSTREAM_TIMEOUT_MS: '500',
      MOUNT_COMPILE_TIMEOUT_MS: '5000',
    })
    try {
      const client = await new Client(bounded).signUp('mounts-compile@test.dev', 'Compile')
      const compile = await client.post('/api/mounts/compile-check', { branch: 'main' })
      expect(compile.status).toBe(200)
      expect(await compile.json()).toEqual({ ok: true, path: '/compile-check' })
      expect((await client.get('/api/mounts/slow')).status).toBe(502)
      // the longer bound is for the POST only
      expect((await client.get('/api/mounts/compile-check')).status).toBe(502)
    } finally {
      await bounded.stop()
    }
  }, 70_000)

  it('injects MOUNT_COMPILE_TOKEN on the tool POSTs only, never the caller credentials', async () => {
    const authed = await startServer({ MOUNT_UPSTREAM_URL: upstreamBase, MOUNT_COMPILE_TOKEN: 'compile-secret' })
    try {
      const client = await new Client(authed).signUp('mounts-token@test.dev', 'Token')
      seen = []
      expect((await client.post('/api/mounts/compile-check', { branch: 'main' })).status).toBe(200)
      expect((await client.get('/api/mounts/apps/demo/main/meta.json')).status).toBe(200)
      const post = seen.find((s) => s.method === 'POST' && s.url === '/compile-check')
      const get = seen.find((s) => s.method === 'GET')
      expect(post?.headers.authorization).toBe('Bearer compile-secret')
      expect(get?.headers.authorization).toBeUndefined()
      expect(JSON.stringify(get?.headers)).not.toContain('compile-secret')

      // a caller-supplied Authorization never reaches the upstream, on either route
      seen = []
      const withAuth = (path: string, init: RequestInit) =>
        fetch(`${authed.base}${path}`, {
          ...init,
          headers: {
            ...(init.headers as Record<string, string>),
            Cookie: client.header(),
            Authorization: 'Bearer caller',
          },
        })
      await withAuth('/api/mounts/compile-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      await withAuth('/api/mounts/apps/demo/main/meta.json', { method: 'GET' })
      expect(seen.find((s) => s.method === 'POST')?.headers.authorization).toBe('Bearer compile-secret')
      expect(seen.find((s) => s.method === 'GET')?.headers.authorization).toBeUndefined()

      // only the exact /compile-check path carries the token, not a trailing-slash or nested variant
      seen = []
      await client.post('/api/mounts/compile-check/', { branch: 'main' })
      await client.post('/api/mounts/compile-check/extra', { branch: 'main' })
      expect(seen.map((s) => s.url)).toEqual(['/compile-check/', '/compile-check/extra'])
      expect(seen.map((s) => s.headers.authorization)).toEqual([undefined, undefined])

      // the query is stripped before the comparison
      seen = []
      await client.post('/api/mounts/compile-check?x=1', { branch: 'main' })
      expect(seen[0]?.headers.authorization).toBe('Bearer compile-secret')

      // the formatter runs on the mount host too, so it takes the same token (RC-524)
      seen = []
      await client.post('/api/mounts/format', { app: 'demo', path: 'A.kt', content: 'fun A() {}' })
      expect(seen.map((r) => [r.url, r.headers.authorization])).toEqual([['/format', 'Bearer compile-secret']])
    } finally {
      await authed.stop()
    }
  }, 70_000)

  it('sends no Authorization on compile-check when MOUNT_COMPILE_TOKEN is unset', async () => {
    seen = []
    expect((await user.post('/api/mounts/compile-check', { branch: 'main' })).status).toBe(200)
    expect(seen.find((s) => s.url === '/compile-check')?.headers.authorization).toBeUndefined()
  }, 70_000)

  it('times out a silent upstream with 502', async () => {
    const quick = await startServer({ MOUNT_UPSTREAM_URL: upstreamBase, MOUNT_UPSTREAM_TIMEOUT_MS: '500' })
    try {
      const client = await new Client(quick).signUp('mounts-slow@test.dev', 'Slow')
      const res = await client.get('/api/mounts/hang')
      expect(res.status).toBe(502)
    } finally {
      await quick.stop()
    }
  }, 70_000)
})
