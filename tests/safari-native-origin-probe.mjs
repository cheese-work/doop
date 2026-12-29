/* global AbortSignal, URL, console, document, fetch, process, window */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, webkit } from 'playwright-core'
import { mountMarkerHtml } from '../shared/mountApps.ts'

const nativeSafari = !process.env.DOOP_SMOKE_BROWSER
const email = 'safari-smoke@example.test'
const password = 'local-safari-smoke-only'
const fixture = await readFile(new URL('./fixtures/neutralMountPage.html', import.meta.url))

async function until(description, check) {
  const deadline = Date.now() + 15_000
  do {
    const result = await check()
    if (result) return result
    await delay(100)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${description}`)
}

async function safari() {
  const driverAddress = 'http://localhost:4444'
  async function command(path, body, method = body ? 'POST' : 'GET') {
    const response = await fetch(driverAddress + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(25_000),
    })
    const { value } = await response.json()
    if (!response.ok) throw new Error(`${path}: ${value.message}`)
    return value
  }
  await until('SafariDriver', () =>
    command('/status').then(
      (value) => value.ready,
      () => false,
    ),
  )
  const { sessionId, capabilities } = await command('/session', {
    capabilities: { alwaysMatch: { browserName: 'safari' } },
  })
  assert.equal(capabilities.browserName.toLowerCase(), 'safari')
  console.log(`SafariDriver browser: ${capabilities.browserVersion}`)
  const session = (path, body, method) => command('/session/' + sessionId + path, body, method)
  const elementKey = 'element-6066-11e4-a52e-4f735466cecf'
  async function element(selector) {
    return until(selector, async () => {
      const [match] = await session('/elements', { using: 'css selector', value: selector })
      return match?.[elementKey]
    })
  }
  return {
    open: (url) => session('/url', { url }),
    async mountState(selector) {
      const id = { [elementKey]: await element(selector) }
      await session('/frame', { id })
      try {
        return await until('painted mount fixture inside isolated frame', async () =>
          session('/execute/sync', {
            script: `const painted = document.querySelector('#title')?.textContent === 'Hello mount'
              if (!painted) return null
              let storage
              try {
                localStorage.setItem('safari-fixture', 'ready')
                storage = localStorage.getItem('safari-fixture')
              } catch (error) {
                storage = error.name
              }
              return { origin: location.origin, painted, storage }`,
            args: [],
          }),
        )
      } finally {
        await session('/frame', { id: null })
      }
    },
    read: (fn, ...args) => session('/execute/sync', { script: `return (${fn})(...arguments)`, args }),
    click: async (selector) => session(`/element/${await element(selector)}/click`, {}),
    pointerClick: (x, y) =>
      session('/actions', {
        actions: [
          {
            type: 'pointer',
            id: 'mouse',
            parameters: { pointerType: 'mouse' },
            actions: [
              { type: 'pointerMove', origin: 'viewport', x, y, duration: 0 },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
      }),
    async type(selector, text) {
      const field = `/element/${await element(selector)}`
      await session(`${field}/value`, { text })
      if ((await session(`${field}/property/value`)) !== text) {
        await session(`${field}/clear`, {})
        await session(`${field}/value`, { text })
      }
      assert.equal(await session(`${field}/property/value`), text)
    },
    close: () => session('', undefined, 'DELETE'),
  }
}

async function playwright() {
  const type = process.env.DOOP_SMOKE_BROWSER === 'webkit' ? webkit : chromium
  const browser = await type.launch({ executablePath: process.env.DOOP_SMOKE_EXECUTABLE })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  console.log(`${type.name()} ${browser.version()}`)
  return {
    open: (url) => page.goto(url),
    mountState: async (selector) => {
      const title = page.frameLocator(selector).locator('#title')
      await title.waitFor({ timeout: 15_000 })
      return title.evaluate((node) => ({
        origin: location.origin,
        painted: node.textContent === 'Hello mount',
        storage: (() => {
          try { localStorage.setItem('safari-fixture', 'ready'); return localStorage.getItem('safari-fixture') }
          catch (error) { return error.name }
        })(),
      }))
    },
    read: (fn, ...args) => page.evaluate(`(${fn})(...${JSON.stringify(args)})`),
    click: (selector) => page.locator(selector).click(),
    pointerClick: (x, y) => page.mouse.click(x, y),
    type: (selector, text) => page.locator(selector).fill(text),
    close: () => browser.close(),
  }
}

async function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

async function api(base, route, data, cookie = '') {
  const response = await fetch(base + route, {
    method: data ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base },
    ...(data ? { body: JSON.stringify(data) } : {}),
    signal: AbortSignal.timeout(5_000),
  })
  assert(response.ok, `${route}: HTTP ${response.status}`)
  return response
}

const data = await mkdtemp(join(tmpdir(), 'doop-safari-'))
const upstream = createServer((request, response) => {
  if (request.url?.startsWith('/apps/safari-smoke/main/?')) {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(fixture)
  } else {
    response.writeHead(404).end()
  }
})
let app
let browser
try {
  const upstreamPort = await listen(upstream)
  const port = 4317
  const base = `http://localhost:${port}`
  await symlink(resolve('dist'), join(data, 'dist'), 'dir')
  app = spawn(process.execPath, [resolve('server/index.ts')], {
    cwd: data,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_URL: '',
      BETTER_AUTH_URL: base,
      BETTER_AUTH_SECRET: 'local-safari-smoke-only-not-a-production-secret',
      REQUIRE_EMAIL_VERIFICATION: 'false',
      MOUNT_UPSTREAM_URL: `http://127.0.0.1:${upstreamPort}`,
      MOUNT_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
      POSTHOG_KEY: '',
    },
    stdio: 'inherit',
  })
  await until('local Doop server', () =>
    app.exitCode === null ? api(base, '/healthz').catch(() => false) : Promise.reject(new Error('Doop exited')),
  )
  const signup = await api(base, '/api/auth/sign-up/email', { email, password, name: 'Safari Smoke' })
  const cookie = signup.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  assert(cookie, 'Sign-up must set a session cookie')
  const { id } = await (await api(base, '/api/canvases', { name: 'Safari smoke' }, cookie)).json()
  const { id: frameId } = await (
    await api(
      base,
      `/api/canvases/${id}/frames`,
      {
        name: 'Sample mount',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        html: mountMarkerHtml('/api/mounts/apps/safari-smoke/main/?screen=Home&sized'),
      },
      cookie,
    )
  ).json()

  browser = nativeSafari ? await safari() : await playwright()
  await browser.open(`${base}/c/${id}`)
  await browser.type('input[autocomplete="email"]', email)
  await browser.type('input[autocomplete="current-password"]', password)
  await browser.click('button[type="submit"]')
  await until('mounted frame on the signed-in canvas', () =>
    browser.read(() => document.querySelector('[data-frame-title]')?.textContent?.includes('Sample mount')),
  )
  console.log('PASS: email sign-in and private canvas open')

  if (await browser.read(() => !!document.querySelector('button[aria-label="Dismiss"]'))) {
    await browser.click('button[aria-label="Dismiss"]')
  }
  await browser.click('[data-frame-title]')
  const iframe = `iframe[data-mount-frame="${frameId}"]`
  await until('isolated mount iframe', () => browser.read((selector) => !!document.querySelector(selector), iframe))
  const mountState = await browser.mountState(iframe)
  assert.equal(mountState.origin, `http://127.0.0.1:${port}`)
  assert.equal(mountState.painted, true)
  console.log('PASS: mount fixture is served from the isolated origin and drew its title')
  console.log('Mount-origin fixture localStorage:', mountState.storage)
  const point = await browser.read((selector) => {
    const rect = document.querySelector(selector).getBoundingClientRect()
    return { x: Math.round(rect.left + 60 * rect.width / 400), y: Math.round(rect.top + 45 * rect.height / 300) }
  }, iframe)
  await browser.read((selector) => {
    const source = document.querySelector(selector).contentWindow
    window.addEventListener('message', (event) => {
      if (
        event.source === source &&
        event.data?.protocol === 'doop-mount/v1' &&
        event.data.type === 'mount:selection' &&
        event.data.nodeId === 'title'
      ) {
        window.safariSmokeSelected = true
      }
    })
  }, iframe)
  await browser.pointerClick(point.x, point.y)
  await until('mount reports clicked node', () => browser.read(() => window.safariSmokeSelected))
  console.log('PASS: mount fixture paints and responds to a click')

} finally {
  try {
    await browser?.close()
  } finally {
    if (app && app.exitCode === null && app.signalCode === null) {
      const exited = new Promise((resolve) => app.once('exit', resolve))
      app.kill()
      await exited
    }
    await new Promise((resolve) => upstream.close(resolve))
    await rm(data, { recursive: true, force: true })
  }
}
