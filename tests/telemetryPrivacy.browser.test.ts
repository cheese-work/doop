import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gunzipSync } from 'node:zlib'
import type { PostHog } from 'posthog-js'
import { build } from 'vite'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { pagePerTest } from './browser.ts'

/* Private content must not leave the browser through PostHog (RC-557). The
   app's own PostHog setup runs in Chromium against a local collector whose
   remote config asks for everything: replay, autocapture, heatmaps. */

const session = pagePerTest()
const received: string[] = []
let collector: Server
let origin = ''

const REMOTE_CONFIG = {
  sessionRecording: { endpoint: '/s/' },
  autocapture_opt_out: false,
  autocaptureExceptions: true,
  capturePerformance: true,
  captureDeadClicks: true,
  heatmaps: true,
  supportedCompression: ['gzip-js'],
  hasFeatureFlags: true,
  conversations: { enabled: true, widgetEnabled: true, token: 'widget-token' },
}

/** A request body as text, whichever way posthog-js packed it. */
function decode(body: Buffer): string {
  if (body[0] === 0x1f && body[1] === 0x8b) return gunzipSync(body).toString()
  const text = body.toString()
  if (!text.startsWith('data=')) return text
  return Buffer.from(new URLSearchParams(text).get('data')!, 'base64').toString()
}

beforeAll(async () => {
  const built = await build({
    configFile: false,
    envDir: false,
    logLevel: 'error',
    define: {
      'import.meta.env.VITE_POSTHOG_KEY': '"test-key"',
      'import.meta.env.VITE_POSTHOG_HOST': 'location.origin',
    },
    build: {
      write: false,
      minify: false,
      lib: { entry: 'tests/fixtures/telemetryEntry.ts', formats: ['iife'], name: 'telemetry' },
    },
  })
  const [output] = Array.isArray(built) ? built : [built]
  const script = 'output' in output! ? output.output[0].code : ''
  collector = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const url = req.url ?? '/'
      if (url === '/app.js') return res.setHeader('content-type', 'text/javascript').end(script)
      if (url === '/') return res.setHeader('content-type', 'text/html').end('<body><script src="/app.js"></script>')
      received.push(`${decodeURIComponent(url)} ${decode(Buffer.concat(chunks))}`)
      res.setHeader('content-type', 'application/json').end(JSON.stringify(REMOTE_CONFIG))
    })
  })
  await new Promise<void>((done) => collector.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`
}, 60_000)

afterAll(() => {
  collector.closeAllConnections()
  collector.close()
})

it('sends allowed events and no page content, typed text, email, URL or recording, and keeps support', async () => {
  const page = await session.open()
  /* posthog-js drops everything from a browser it takes for a bot */
  await page.setUserAgent({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  })
  await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }))
  await page.goto(origin)
  await page.click('#canvas')
  await page.type('#typed', 'sentinel-typed-text')
  await vi.waitFor(() => expect(received.join('\n')).toContain('canvas_renamed'), { timeout: 15_000 })
  await page.waitForSelector('#ph-conversations-widget-container', { timeout: 15_000 })
  /* a support message is the one text a person sends on purpose; the page they
     are on still stays behind. The collector's answer is no ticket, so both reject. */
  await page.evaluate(async () => {
    const { posthog } = window as unknown as { posthog: PostHog }
    /* the fixture identified with an email, which the app no longer does and
       clears at boot from browsers that did */
    posthog.resetPersonPropertiesForFlags()
    const { conversations } = posthog
    await conversations.sendMessage('help please', undefined, true)?.catch(() => {})
    await conversations.requestRestoreLink('help@example.test')?.catch(() => {})
  })
  /* one more round of the SDK's 3s batch and 2s replay flush */
  await new Promise((done) => setTimeout(done, 5_000))

  const sent = received.join('\n')
  expect(sent.match(/.{0,80}sentinel.{0,40}/g) ?? []).toEqual([])
  expect(sent).not.toContain('$snapshot')
  expect(sent).not.toContain('/flags')
  expect(sent).toContain('"source":"home"')
  expect(sent).toContain('$exception')
  expect(sent).toContain('help please')
  expect(sent).toContain('/widget/restore/request')
}, 60_000)
