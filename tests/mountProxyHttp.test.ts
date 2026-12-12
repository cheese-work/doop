import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { brotliCompressSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

/**
 * /api/mounts/* end to end: the authenticated same-origin door in front of the mount upstream.
 * A real doop server, a real upstream, and a real session cookie.
 */

const WASM = Buffer.from('wasm-bytes-'.repeat(2000))
const WASM_BR = brotliCompressSync(WASM)

let upstream: HttpServer
let server: Server
let seen: { url: string; headers: IncomingMessage['headers'] }[] = []

function handle(req: IncomingMessage, res: ServerResponse) {
  seen.push({ url: req.url ?? '', headers: req.headers })
  const url = (req.url ?? '').replace(/^\/mount/, '')
  if (url === '/assets/engine-3f9a1c2b.wasm') {
    res.writeHead(200, {
      'Content-Type': 'application/wasm',
      'Content-Encoding': 'br',
      'Content-Length': WASM_BR.length,
      'Cache-Control': 'no-store',
    })
    res.end(WASM_BR)
  } else if (url === '/index.html?component=x') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<html>mount</html>')
  } else if (url === '/secret') {
    res.writeHead(200).end('secret')
  } else {
    res.writeHead(404).end('nope')
  }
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

  it('keeps an unhashed page revalidating and passes the query through', async () => {
    const client = await new Client(server).signUp('mounts2@example.test', 'Mounts')
    const res = await client.get('/api/mounts/index.html?component=x')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect(await res.text()).toBe('<html>mount</html>')
  })

  it('stays inside the mount path and the read-only verbs', async () => {
    const client = await new Client(server).signUp('mounts3@example.test', 'Mounts')
    seen = []
    /* a literal `%2e%2e/` segment is collapsed by the URL parser before it is sent, so only encoded separators reach the server */
    for (const p of ['/api/mounts/..%2fsecret', '/api/mounts/a%2f..%2f..%2fsecret', '/api/mounts/a%5c..%5csecret']) {
      expect((await client.get(p)).status).toBe(400)
    }
    expect((await client.post('/api/mounts/assets/engine-3f9a1c2b.wasm', {})).status).toBe(405)
    expect(seen).toEqual([])
  })
})
