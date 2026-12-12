import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import express from 'express'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMountProxyRouter, mountCacheControl, mountUpstreamPath } from '../server/mountProxy.ts'

const WASM = Buffer.from('\0asm-fake-wasm-'.repeat(4000))
const WASM_BR = brotliCompressSync(WASM)

let upstream: Server
let proxy: Server
let upstreamUrl: string
let proxyUrl: string
const upstreamHits: { url: string; method: string; acceptEncoding?: string }[] = []

function listen(server: Server): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
  )
}

/** node's fetch decodes br/gzip; a raw request shows what the browser is sent. */
function raw(url: string, headers: Record<string, string> = {}, method = 'GET') {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>(
    (resolve, reject) => {
      /* the path goes out verbatim: a URL object would collapse `%2e%2e` before it left */
      const at = /^http:\/\/([^/:]+):(\d+)(.*)$/.exec(url)!
      const req = httpRequest({ host: at[1], port: Number(at[2]), path: at[3], method, headers }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
      })
      req.on('error', reject)
      req.end()
    },
  )
}

beforeAll(async () => {
  upstream = createServer((req, res) => {
    upstreamHits.push({
      url: req.url ?? '',
      method: req.method ?? '',
      acceptEncoding: req.headers['accept-encoding'] as string | undefined,
    })
    if (req.url?.startsWith('/bundle/app-3f9a1c2b.wasm')) {
      res.writeHead(200, {
        'Content-Type': 'application/wasm',
        'Content-Encoding': 'br',
        'Content-Length': WASM_BR.length,
        'Cache-Control': 'no-cache',
        'Set-Cookie': 'upstream=1',
      })
      return res.end(WASM_BR)
    }
    if (req.url === '/bundle/app.js.gz') {
      const body = gzipSync('console.log(1)')
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Content-Encoding': 'gzip' })
      return res.end(body)
    }
    if (req.url === '/bundle/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      return res.end('<!doctype html><title>m</title>')
    }
    if (req.url === '/bundle/redirect') {
      res.writeHead(302, { Location: 'http://169.254.169.254/' })
      return res.end()
    }
    res.writeHead(404)
    res.end('nope')
  })
  upstreamUrl = await listen(upstream)

  const app = express()
  /* the real server mounts the router behind its /api session gate, which sets req.user */
  app.use((req, _res, next) => {
    if (req.headers.cookie?.includes('session=ok')) req.user = { id: 'u1' } as typeof req.user
    next()
  })
  app.use('/api/mounts', createMountProxyRouter({ upstream: upstreamUrl }))
  proxy = createServer(app)
  proxyUrl = await listen(proxy)
})

afterAll(async () => {
  for (const s of [upstream, proxy]) {
    s.closeAllConnections?.()
    await new Promise<void>((r) => s.close(() => r()))
  }
})

describe('mountUpstreamPath', () => {
  it('accepts plain relative bundle paths', () => {
    expect(mountUpstreamPath('/bundle/app-3f9a1c2b.wasm')).toBe('/bundle/app-3f9a1c2b.wasm')
    expect(mountUpstreamPath('/a/b/c.js')).toBe('/a/b/c.js')
  })
  it.each(['/../etc/passwd', '/a/../b', '/a//b', '/a/%2e%2e/b', '/a/b\\c', '/a b', '/a?x=1', '', '/a/%00', '/.hidden'])(
    'refuses %j',
    (p) => expect(mountUpstreamPath(p)).toBeNull(),
  )
})

describe('mountCacheControl', () => {
  it('marks hashed wasm/js immutable and leaves the rest to the upstream', () => {
    const immutable = 'public, max-age=31536000, immutable'
    expect(mountCacheControl('/b/app-3f9a1c2b.wasm', 'no-cache')).toBe(immutable)
    expect(mountCacheControl('/b/skiko.3f9a1c2b4d.js', undefined)).toBe(immutable)
    expect(mountCacheControl('/b/app.wasm', 'no-cache')).toBe('no-cache')
    expect(mountCacheControl('/b/index.html', undefined)).toBeUndefined()
    expect(mountCacheControl('/b/index-3f9a1c2b.html', undefined)).toBeUndefined()
  })
})

describe('/api/mounts proxy', () => {
  it('returns 401 without a session and never reaches the upstream', async () => {
    const before = upstreamHits.length
    const res = await raw(`${proxyUrl}/api/mounts/bundle/app-3f9a1c2b.wasm`)
    expect(res.status).toBe(401)
    expect(upstreamHits.length).toBe(before)
  })

  it('with a session streams the still-compressed bundle with an immutable cache header', async () => {
    const res = await raw(`${proxyUrl}/api/mounts/bundle/app-3f9a1c2b.wasm`, {
      cookie: 'session=ok',
      'accept-encoding': 'br, gzip',
    })
    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBe('br')
    expect(res.headers['content-type']).toBe('application/wasm')
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(res.headers['set-cookie']).toBeUndefined()
    /* the bytes on the wire are the compressed ones: nothing was decoded and re-sent raw */
    expect(res.body.equals(WASM_BR)).toBe(true)
    expect(res.body.length).toBeLessThan(WASM.length / 4)
    expect(upstreamHits.at(-1)?.acceptEncoding).toBe('br, gzip')
  })

  it('keeps gzip encoding and non-hashed assets without an immutable header', async () => {
    const gz = await raw(`${proxyUrl}/api/mounts/bundle/app.js.gz`, { cookie: 'session=ok' })
    expect(gz.headers['content-encoding']).toBe('gzip')
    const html = await raw(`${proxyUrl}/api/mounts/bundle/index.html`, { cookie: 'session=ok' })
    expect(html.status).toBe(200)
    expect(html.headers['cache-control']).toBeUndefined()
  })

  it('answers HEAD, refuses other methods, traversal and upstream redirects', async () => {
    const cookie = { cookie: 'session=ok' }
    expect((await raw(`${proxyUrl}/api/mounts/bundle/index.html`, cookie, 'HEAD')).status).toBe(200)
    expect((await raw(`${proxyUrl}/api/mounts/bundle/index.html`, cookie, 'POST')).status).toBe(405)
    expect((await raw(`${proxyUrl}/api/mounts/a/%2e%2e/b`, cookie)).status).toBe(400)
    const hits = upstreamHits.length
    expect((await raw(`${proxyUrl}/api/mounts/bundle/redirect`, cookie)).status).toBe(502)
    expect(upstreamHits.length).toBe(hits + 1)
  })

  it('relays an upstream 404', async () => {
    expect((await raw(`${proxyUrl}/api/mounts/missing.js`, { cookie: 'session=ok' })).status).toBe(404)
  })

  it('is 404 when no upstream is configured', async () => {
    const app = express()
    app.use((req, _res, next) => {
      req.user = { id: 'u1' } as typeof req.user
      next()
    })
    app.use('/api/mounts', createMountProxyRouter({ upstream: undefined }))
    const server = createServer(app)
    const url = await listen(server)
    try {
      expect((await raw(`${url}/api/mounts/x.js`)).status).toBe(404)
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
