/* global AbortSignal, Buffer, MutationObserver, URL, console, document, fetch, process, window */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, webkit } from 'playwright-core'
import sharp from 'sharp'
import { mountMarkerHtml } from '../shared/mountApps.ts'

const nativeSafari = !process.env.DOOP_SMOKE_BROWSER
const simulator = process.env.DOOP_SMOKE_SIMULATOR
const email = 'safari-smoke@example.test'
const password = 'local-safari-smoke-only'
const fixture = await readFile(new URL('./fixtures/neutralMountPage.html', import.meta.url))

async function until(description, check, timeout = 15_000) {
  const deadline = Date.now() + timeout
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
  console.log(`SafariDriver browser: ${capabilities.browserVersion} (${capabilities.platformName})`)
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
      const input = `/element/${await element(selector)}`
      await session(`${input}/value`, { text })
      if ((await session(`${input}/property/value`)) !== text) {
        await session(`${input}/clear`, {})
        await session(`${input}/value`, { text })
      }
      assert((await session(`${input}/property/value`)) === text, `Safari entered a different value in ${selector}`)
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

// A Simulator can load a real Safari page without its remote inspector.
// The probe runs only in the temporary build served by the local test app.
async function runMobileProbe(email, password) {
  const pause = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms))
  async function waitFor(check) {
    for (let i = 0; i < 120; i++) {
      const value = check()
      if (value) return value
      await pause(250)
    }
    throw new Error('Expected canvas control or frame count did not appear')
  }
  async function report(value) {
    const data = encodeURIComponent(JSON.stringify(value))
    await fetch(`/api/mounts/apps/safari-smoke/main/?report=${data}&time=${Date.now()}`)
  }
  const url = new URL(window.location.href)
  const phase = url.searchParams.get('simulatorProbe')
  if (!phase) return
  try {
    if (phase === 'start') {
      const session = await fetch('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      if (!session.ok) throw new Error(`Test sign-in returned HTTP ${session.status}`)
      url.searchParams.set('simulatorProbe', 'canvas')
      window.location.replace(url)
      return
    }
    await waitFor(() => document.querySelector('[data-frame-title]'))
    await report({ started: true })
    const zoom = await waitFor(() => document.querySelector('button[aria-label="Zoom level"]'))
    zoom.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    const fit = await waitFor(() =>
      [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.includes('Zoom to fit')),
    )
    fit.click()
    const count = () => document.querySelectorAll('[data-frame-title]').length
    await waitFor(() => count() === 8)
    let maxLive = 0
    let maxPainted = 0
    for (let second = 0; second <= 20; second++) {
      const mounts = [...document.querySelectorAll('iframe[data-mount-frame]')]
      if (count() !== 8) throw new Error('Canvas lost a frame')
      maxLive = Math.max(maxLive, mounts.length)
      maxPainted = Math.max(maxPainted, mounts.filter((frame) => frame.contentWindow?.booted).length)
      if (second < 20) await pause(1_000)
    }
    await report({
      maxLive,
      maxPainted,
      userAgent: window.navigator.userAgent,
      touchPoints: window.navigator.maxTouchPoints,
      width: window.innerWidth,
      height: window.innerHeight,
    })
  } catch (error) {
    await report({ error: String(error) })
  }
}

const data = await mkdtemp(join(tmpdir(), 'doop-safari-'))
let starts = 0
let mobileResult
const upstream = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (url.pathname !== '/apps/safari-smoke/main/') return response.writeHead(404).end()
  const report = url.searchParams.get('report')
  if (simulator && report) {
    const result = JSON.parse(report)
    if (result.started) starts++
    else mobileResult = result
    return response.writeHead(204, { 'Cache-Control': 'no-store' }).end()
  }
  response.writeHead(200, { 'Content-Type': 'text/html' }).end(fixture)
})
let app
let browser
try {
  const upstreamPort = await listen(upstream)
  const port = 4317
  const base = `http://localhost:${port}`
  const appDist = join(data, 'dist')
  if (simulator) {
    await mkdir(appDist)
    for (const entry of await readdir('dist', { withFileTypes: true })) {
      if (entry.name !== 'index.html') {
        await symlink(resolve('dist', entry.name), join(appDist, entry.name), entry.isDirectory() ? 'dir' : 'file')
      }
    }
    const index = await readFile('dist/index.html', 'utf8')
    const probe = `<script type="module">(${runMobileProbe.toString()})(${JSON.stringify(email)},${JSON.stringify(password)})</script>`
    await writeFile(join(appDist, 'index.html'), index.replace('</body>', `${probe}</body>`))
  } else await symlink(resolve('dist'), appDist, 'dir')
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
      POSTHOG_KEY: '',
    },
    stdio: 'inherit',
  })
  await until(
    'local Doop server',
    () => (app.exitCode === null ? api(base, '/healthz').catch(() => false) : Promise.reject(new Error('Doop exited'))),
    45_000,
  )
  const signup = await api(base, '/api/auth/sign-up/email', { email, password, name: 'Safari Smoke' })
  const cookie = signup.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  assert(cookie, 'Sign-up must set a session cookie')
  const { id } = await (await api(base, '/api/canvases', { name: 'Safari smoke' }, cookie)).json()
  const frameIds = []
  const frameCount = simulator ? 8 : 1
  for (let index = 0; index < frameCount; index++) {
    const response = await api(
      base,
      `/api/canvases/${id}/frames`,
      {
        name: `Sample mount ${index + 1}`,
        x: (index % 4) * 420,
        y: Math.floor(index / 4) * 320,
        width: 400,
        height: 300,
        html: mountMarkerHtml(`/api/mounts/apps/safari-smoke/main/?screen=Home&sized${simulator ? '&boot=100' : ''}`),
      },
      cookie,
    )
    frameIds.push((await response.json()).id)
  }

  if (simulator) {
    const probeUrl = `${base}/c/${id}?simulatorProbe=start`
    if (nativeSafari) {
      execFileSync('xcrun', ['simctl', 'openurl', simulator, probeUrl], { timeout: 45_000, stdio: 'inherit' })
    } else {
      browser = await playwright()
      await browser.open(probeUrl)
    }
    const result = await until('mobile page probe', () => mobileResult, 105_000)
    assert(!result.error, result.error)
    assert.equal(starts, 1, 'Mobile canvas reloaded')
    assert(result.maxPainted > 0, 'None of the eight mount fixtures painted')
    if (nativeSafari) assert(result.touchPoints > 0 && result.userAgent.includes('Safari'), 'Expected mobile Safari')
    console.log(`PASS: eight mount fixtures for 20 seconds: ${JSON.stringify(result)}`)
  } else await checkDesktop()

  async function checkDesktop() {
    browser = nativeSafari ? await safari() : await playwright()
    await browser.open(`${base}/c/${id}`)
    const emailField = 'input[autocomplete="email"]'
    const passwordField = 'input[autocomplete="current-password"]'
    await browser.type(emailField, email)
    await browser.type(passwordField, password)
    assert(
      await browser.read(
        (emailField, passwordField, email, password) =>
          document.querySelector(emailField)?.value === email &&
          document.querySelector(passwordField)?.value === password,
        emailField,
        passwordField,
        email,
        password,
      ),
      'Sign-in form values changed before submit',
    )
    await browser.click('button[type="submit"]')
    await until('mounted frame on the signed-in canvas', () =>
      browser.read(() => document.querySelector('[data-frame-title]')?.textContent?.includes('Sample mount')),
    )
    console.log('PASS: email sign-in and private canvas open')

    await browser.click('[data-frame-title]')
    await checkMountExport()
  }

  async function checkMountExport() {
    const iframe = `iframe[data-mount-frame="${frameIds[0]}"]`
    const point = await until('mount paint and visible pointer region', () =>
      browser.read((selector) => {
        const frame = document.querySelector(selector)
        const title = frame?.contentDocument?.querySelector('#title')
        if (!title || !frame.contentWindow.booted || title.textContent !== 'Hello mount') return false
        const rect = frame.getBoundingClientRect()
        const x = Math.round(rect.left + (60 * rect.width) / frame.offsetWidth)
        const y = Math.round(rect.top + (45 * rect.height) / frame.offsetHeight)
        return document.elementFromPoint(x, y) && { x, y }
      }, iframe),
    )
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

    // Match the export buttons by label, then let the driver click the element.
    // The dialog animates and its footer can scroll on a short Safari window.
    async function clickButton(label, selector) {
      await until(label, () =>
        browser.read(
          (label, selector) => {
            const button = [...document.querySelectorAll(selector)].find(
              (candidate) => candidate.textContent.trim() === label && !candidate.disabled && candidate.offsetWidth > 0,
            )
            const dialog = button?.closest('[role="dialog"]')
            if (!button || dialog?.getAnimations().some(({ playState }) => playState === 'running')) return false
            button.dataset.safariSmokeClick = ''
            return true
          },
          label,
          selector,
        ),
      )
      await browser.click('[data-safari-smoke-click]')
      await browser.read(() =>
        document.querySelector('[data-safari-smoke-click]')?.removeAttribute('data-safari-smoke-click'),
      )
    }

    // Observe the actual download anchor and retain transient notices until the
    // assertion completes. The blob URL remains valid after the anchor goes away.
    await browser.read((selector) => {
      const mount = document.querySelector(selector).contentWindow
      const trace = { requests: [], replies: [], errors: [], notices: [] }
      window.safariSmokeExport = trace
      mount.addEventListener('message', ({ data }) => {
        if (data?.protocol !== 'doop-mount/v1' || data.type !== 'host:captureSnapshot') return
        trace.requests.push({ id: data.reqId, scale: data.scale, width: mount.innerWidth, height: mount.innerHeight })
      })
      mount.addEventListener('error', (event) => trace.errors.push(event.message))
      window.addEventListener('message', ({ source, data }) => {
        if (source !== mount || data?.protocol !== 'doop-mount/v1') return
        if (data.type === 'mount:snapshot' || data.type === 'mount:snapshotError') {
          trace.replies.push({
            id: data.reqId,
            type: data.type,
            width: data.width,
            height: data.height,
            size: data.png?.length,
            message: data.message,
          })
        }
      })
      new MutationObserver((records) => {
        const notice = document.querySelector('[data-slot="toast"]')?.textContent?.trim()
        if (notice && trace.notices.at(-1) !== notice) trace.notices.push(notice)
        for (const { addedNodes } of records) {
          for (const node of addedNodes) {
            if (node.nodeName === 'A' && node.download && node.href.startsWith('blob:')) {
              document.documentElement.dataset.safariSmokeDownload = node.href
            }
          }
        }
      }).observe(document.body, { childList: true, characterData: true, subtree: true })
    }, iframe)
    const dialog = '[role="dialog"][data-state="open"]:not([inert])'
    await clickButton('Export', 'button')
    await clickButton('Download PNG', `${dialog} button`)
    await until('export dialog to close after submitting the PNG', () =>
      browser.read((selector) => !document.querySelector(selector), dialog),
    )
    let download
    try {
      download = await until(
        'downloaded PNG URL',
        async () => {
          const { url, failure } = await browser.read(() => ({
            url: document.documentElement.dataset.safariSmokeDownload,
            failure: window.safariSmokeExport.notices.find((notice) => notice.startsWith('Couldn’t export')),
          }))
          assert(!failure, failure)
          return url
        },
        80_000,
      )
    } catch (error) {
      const trace = await browser.read(
        (selector) => ({
          ...window.safariSmokeExport,
          visibility: document.visibilityState,
          liveFrame: Boolean(document.querySelector(selector)),
          wireLog: document.querySelector(selector)?.contentWindow?.wireLog,
        }),
        iframe,
      )
      throw new Error(`${error.message}; mount export trace: ${JSON.stringify(trace)}`, { cause: error })
    }
    await browser.read((download) => {
      fetch(download)
        .then((response) => response.arrayBuffer())
        .then((bytes) => {
          window.safariSmokeBytes = Array.from(new Uint8Array(bytes))
        })
        .catch((error) => {
          window.safariSmokeReadError = String(error)
        })
    }, download)
    const bytes = await until('downloaded PNG bytes', async () => {
      const result = await browser.read(() => [window.safariSmokeBytes, window.safariSmokeReadError])
      assert(!result[1], result[1])
      return result[0]
    })
    const png = Buffer.from(bytes)
    assert.equal(png.subarray(1, 4).toString(), 'PNG')
    const { channels } = await sharp(png).stats()
    assert(
      channels.some(({ min, max }) => min !== max),
      'Exported PNG is blank',
    )
    console.log('PASS: export generates a nonblank PNG')
  }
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
