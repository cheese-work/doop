import {
  createServer as createHttpServer,
  request as rawRequest,
  type IncomingMessage,
  type Server as HttpServer,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

/**
 * /api/mounts/* reverse proxy (CHE-12850): a real Doop server in front of a real
 * upstream (a stand-in for the X99 Cooper mount host), exercised over HTTP.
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
  ;[server, bare] = await Promise.all([startServer({ MOUNT_UPSTREAM_URL: upstreamBase }), startServer()])
  user = await new Client(server).signUp('mounts@test.dev', 'Mounts')
  bareUser = await new Client(bare).signUp('mounts-bare@test.dev', 'Mounts Bare')
}, 70_000)

afterAll(async () => {
  server?.stop()
  bare?.stop()
  await new Promise((resolve) => upstream?.close(resolve))
})

/** A request line sent verbatim: fetch() would collapse `..` and `//` before they reach the server. */
function rawGet(target: Server, path: string, cookie: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = rawRequest(
      { host: '127.0.0.1', port: target.port, method: 'GET', path, headers: { Cookie: cookie } },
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
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('0123456789abcdef')
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe('/media/clip.mp4?v=1')
    expect(seen[0]!.headers.range).toBe('bytes=0-15')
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
          headers: { Cookie: user.header(), 'Accept-Encoding': 'gzip' },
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
      down.stop()
    }
  }, 70_000)

  it('times out a silent upstream with 502', async () => {
    const quick = await startServer({ MOUNT_UPSTREAM_URL: upstreamBase, MOUNT_UPSTREAM_TIMEOUT_MS: '500' })
    try {
      const client = await new Client(quick).signUp('mounts-slow@test.dev', 'Slow')
      const res = await client.get('/api/mounts/hang')
      expect(res.status).toBe(502)
    } finally {
      quick.stop()
    }
  }, 70_000)
})
