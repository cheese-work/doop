import { createServer, type IncomingHttpHeaders, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startServer, type Server } from './harness.ts'

/* The browser puts the page address in Referer, reset tokens included (RC-557):
   the relay must not pass it on to PostHog. */

let server: Server
let ingest: HttpServer
const received: { url: string; headers: IncomingHttpHeaders }[] = []

beforeAll(async () => {
  ingest = createServer((req, res) => {
    received.push({ url: req.url ?? '', headers: req.headers })
    req.resume().on('end', () => res.end('{}'))
  })
  await new Promise<void>((done) => ingest.listen(0, '127.0.0.1', done))
  const host = `http://127.0.0.1:${(ingest.address() as AddressInfo).port}`
  server = await startServer({ POSTHOG_INGEST_HOST: host, POSTHOG_ASSETS_HOST: host })
}, 60_000)

afterAll(async () => {
  await server?.stop()
  ingest.close()
})

it('forwards to PostHog without the page address or the session cookie', async () => {
  for (const path of ['/relay/e/', '/relay/static/lazy.js']) {
    const res = await fetch(server.base + path, {
      method: 'POST',
      headers: {
        referer: `${server.base}/auth/reset?token=sentinel-reset-token`,
        cookie: 'session=sentinel-session',
        'content-type': 'text/plain',
      },
      body: 'event',
    })
    expect(res.status).toBe(200)
  }
  const relayed = received.filter((r) => r.url === '/e/' || r.url === '/static/lazy.js')
  expect(relayed.map((r) => r.url)).toEqual(['/e/', '/static/lazy.js'])
  expect(JSON.stringify(received)).not.toContain('sentinel')
  expect(relayed[0]!.headers['content-type']).toBe('text/plain')
})
