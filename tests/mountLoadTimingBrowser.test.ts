import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { brotliCompressSync, constants } from 'node:zlib'
import express from 'express'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { createMountProxyRouter } from '../server/mountProxy.ts'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import type { Frame } from '../shared/types'

/* Real Chromium, real FrameStack, a real mount proxy in front of a real upstream, and an 11.4 MB Wasm-sized
   bundle on a shared link of ~3 MB/s (what 8 frames x 11.4 MB in 30 s works out to). The bundle is synthetic
   (compressible bytes, not a Compose build): this proves the load ORDER and the cache/compression path, not
   Compose's own boot time. */
const RAW_BYTES = 11_400_000
const LINK_BYTES_PER_SEC = 3_000_000
const FRAMES = 8
const WASM_PATH = '/bundle/app-3f9a1c2b.wasm'

/** Pseudo-wasm: 8-byte words drawn from a large dictionary, so it compresses a few-fold like real Wasm. */
function syntheticWasm(): Buffer {
  let seed = 12345
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
  const dict = Array.from({ length: 1 << 15 }, () => Buffer.from(Array.from({ length: 8 }, () => (rnd() * 256) | 0)))
  const out = Buffer.alloc(RAW_BYTES)
  for (let i = 0; i < RAW_BYTES; i += 8) dict[(rnd() * dict.length) | 0]!.copy(out, i)
  return out
}

/** Every active response shares LINK_BYTES_PER_SEC, in 20 ms ticks, split evenly. */
function createLink() {
  const active = new Set<{ res: import('node:http').ServerResponse; body: Buffer; at: number }>()
  let timer: ReturnType<typeof setInterval> | undefined
  const TICK_MS = 20
  const perTick = (LINK_BYTES_PER_SEC * TICK_MS) / 1000
  function tick() {
    const share = Math.max(1, Math.floor(perTick / Math.max(active.size, 1)))
    for (const s of [...active]) {
      const end = Math.min(s.at + share, s.body.length)
      s.res.write(s.body.subarray(s.at, end))
      s.at = end
      if (end >= s.body.length) {
        s.res.end()
        active.delete(s)
      }
    }
    if (active.size === 0 && timer) {
      clearInterval(timer)
      timer = undefined
    }
  }
  return {
    send(res: import('node:http').ServerResponse, body: Buffer) {
      const s = { res, body, at: 0 }
      active.add(s)
      res.once('close', () => active.delete(s))
      timer ??= setInterval(tick, TICK_MS)
    },
  }
}

const MOUNT_PAGE = `<!doctype html><title>mount</title><script>
fetch('/api/mounts${WASM_PATH}').then(function (r) { return r.arrayBuffer() }).then(function () {
  window.parent.postMessage({ protocol: 'doop-mount/v1', type: 'mount:ready', preview: 'bench', viewport: { width: 400, height: 300 } }, '*')
})
</script>`

describe.skipIf(!findBrowserPath())('mount load time behind the authenticated proxy', { timeout: 120_000 }, () => {
  const pages = pagePerTest()
  let upstream: Server
  let proxy: Server
  let proxyUrl: string
  let wasmRequests = 0
  let wireBytes = 0

  beforeAll(async () => {
    const wasm = brotliCompressSync(syntheticWasm(), { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
    wireBytes = wasm.length
    const link = createLink()
    upstream = createServer((req, res) => {
      if (req.url?.startsWith('/bundle/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        return res.end(MOUNT_PAGE)
      }
      if (req.url === WASM_PATH) {
        wasmRequests++
        res.writeHead(200, {
          'Content-Type': 'application/wasm',
          'Content-Encoding': 'br',
          'Content-Length': wasm.length,
          'Cache-Control': 'no-cache',
        })
        return link.send(res, wasm)
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
    const app = express()
    app.use((req, _res, next) => {
      req.user = { id: 'u' } as typeof req.user
      next()
    })
    app.use(
      '/api/mounts',
      createMountProxyRouter({ upstream: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}` }),
    )
    proxy = createServer(app)
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', () => r()))
    proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    for (const s of [upstream, proxy]) {
      s?.closeAllConnections?.()
      await new Promise<void>((r) => s?.close(() => r()))
    }
  })

  const frame = (i: number): Frame => ({
    id: `m${i}`,
    canvasId: 'c',
    name: `m${i}`,
    x: i * 450,
    y: 0,
    width: 400,
    height: 300,
    html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${proxyUrl}/api/mounts/bundle/index.html?component=${i}"></head><body></body></html>`,
    createdAt: i,
    updatedAt: 0,
    updatedBy: 'u',
    pageId: 'p1',
  })

  it('first frame is interactive in under 5 s with 8 mounts on the page, and the rest reuse the cached bundle', async () => {
    const page: Page = await pages.open()
    page.setDefaultTimeout(60_000)
    await page.setViewport({ width: 1400, height: 900 })
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => typeof (window as unknown as { mountHarness?: object }).mountHarness === 'object')
    const t0 = await page.evaluate(
      (frames) => {
        const w = window as unknown as {
          mountHarness: { seedPages: (f: unknown[], p: unknown[]) => void }
        }
        const t = performance.now()
        w.mountHarness.seedPages(frames, [{ id: 'p1', name: 'Page 1' }])
        return t
      },
      Array.from({ length: FRAMES }, (_, i) => frame(i)) as never,
    )
    await page.waitForFunction(
      (n) => Object.keys((window as unknown as { readyAt: object }).readyAt).length >= n,
      {},
      FRAMES,
    )
    const readyAt = await page.evaluate(() => (window as unknown as { readyAt: Record<string, number> }).readyAt)
    const ms = Object.fromEntries(Object.entries(readyAt).map(([k, v]) => [k, Math.round(v - t0)]))
    const sorted = Object.values(ms).sort((a, b) => a - b)
    console.log(
      `[mount-timing] wire=${(wireBytes / 1e6).toFixed(2)}MB (raw ${(RAW_BYTES / 1e6).toFixed(1)}MB) wasmRequests=${wasmRequests} first=${sorted[0]}ms all=${sorted.at(-1)}ms`,
      JSON.stringify(ms),
    )
    expect(wireBytes).toBeLessThan(RAW_BYTES / 2)
    expect(sorted[0]).toBeLessThan(5000)
    /* the nearest frame boots first */
    expect(ms.m0).toBe(sorted[0])
    /* one download warmed the cache: 7 later boots did not each pull the bundle again */
    expect(wasmRequests).toBeLessThan(FRAMES)
  })
})
