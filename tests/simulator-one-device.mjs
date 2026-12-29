/* global AbortSignal, Buffer, MutationObserver, URL, console, document, fetch, process, window */
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium, devices, webkit } from 'playwright-core'
import { mountMarkerHtml } from '../shared/mountApps.ts'

const nativeSafari = !process.env.DOOP_SMOKE_BROWSER
const simulator = process.env.DOOP_SMOKE_SIMULATOR
assert(simulator, 'Set DOOP_SMOKE_SIMULATOR to a device UDID')
if (nativeSafari) {
  execFileSync('xcodebuild', ['-version'], { stdio: 'inherit' })
  const { devices: runtimes } = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json']))
  const entry = Object.entries(runtimes).find(([, available]) => available.some((device) => device.udid === simulator))
  assert(entry, 'The requested Simulator is not available')
  console.log(entry[0], entry[1].find((device) => device.udid === simulator))
}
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

async function playwright() {
  const type = process.env.DOOP_SMOKE_BROWSER === 'webkit' ? webkit : chromium
  const browser = await type.launch({ executablePath: process.env.DOOP_SMOKE_EXECUTABLE })
  const page = await browser.newPage(devices[process.env.DOOP_SMOKE_MODEL ?? 'iPhone 14'])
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
async function runMobileProbe(email, password, reporter) {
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
    await fetch(`${reporter}/?report=${data}&time=${Date.now()}`, { mode: 'no-cors' })
  }
  const url = new URL(window.location.href)
  const phase = url.searchParams.get('simulatorProbe')
  if (!phase) return
  try {
    if (phase === 'start') {
      await report({ milestone: 'document-open' })
      const session = await fetch('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      if (!session.ok) throw new Error(`Test sign-in returned HTTP ${session.status}`)
      await report({ milestone: 'auth-complete' })
      url.searchParams.set('simulatorProbe', 'canvas')
      window.location.replace(url)
      return
    }
    await waitFor(() => document.querySelector('[data-frame-title]'))
    await report({ milestone: 'canvas-open' })
    const zoom = await waitFor(() => document.querySelector('button[aria-label="Zoom level"]'))
    zoom.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    const fit = await waitFor(() =>
      [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.includes('Zoom to fit')),
    )
    fit.click()
    const count = () => document.querySelectorAll('[data-frame-title]').length
    await waitFor(() => count() === 8)
    await report({ milestone: 'eight-frames-found' })
    const began = performance.now()
    let maxLive = 0
    let maxPainted = 0
    for (let second = 0; second <= 20; second++) {
      const mounts = [...document.querySelectorAll('iframe[data-mount-frame]')]
      if (count() !== 8 || document.hidden) throw new Error('Canvas lost a frame or Safari lost visibility')
      maxLive = Math.max(maxLive, mounts.length)
      maxPainted = Math.max(maxPainted, mounts.filter((frame) => frame.contentWindow?.booted).length)
      if (second === 10) await report({ milestone: 'ten-samples', maxLive, maxPainted })
      if (second < 20) await pause(1_000)
    }
    await report({
      elapsed: performance.now() - began,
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
const reports = createServer((request, response) => {
  const report = new URL(request.url, 'http://localhost').searchParams.get('report')
  if (!report) return response.writeHead(400).end()
  const value = JSON.parse(report)
  console.log('Mobile report:', JSON.stringify(value))
  if (value.milestone === 'canvas-open') starts++
  if (!value.milestone) mobileResult = value
  response.writeHead(204, { 'Cache-Control': 'no-store' }).end()
})
const upstream = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (url.pathname !== '/apps/safari-smoke/main/') return response.writeHead(404).end()
  response.writeHead(200, { 'Content-Type': 'text/html' }).end(fixture)
})
let app
let browser
try {
  const reportPort = await listen(reports)
  const reporter = `http://127.0.0.1:${reportPort}`
  const upstreamPort = await listen(upstream)
  const port = 4317
  const base = `http://127.0.0.1:${port}`
  const appDist = join(data, 'dist')
  if (simulator) {
    await mkdir(appDist)
    for (const entry of await readdir('dist', { withFileTypes: true })) {
      if (entry.name !== 'index.html') {
        await symlink(resolve('dist', entry.name), join(appDist, entry.name), entry.isDirectory() ? 'dir' : 'file')
      }
    }
    const index = await readFile('dist/index.html', 'utf8')
    const probe = `<script type="module">(${runMobileProbe.toString()})(${JSON.stringify(email)},${JSON.stringify(password)},${JSON.stringify(reporter)})</script>`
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
    120_000,
  )
  console.log('Host Doop server ready before Simulator boot')
  const signup = await api(base, '/api/auth/sign-up/email', { email, password, name: 'Safari Smoke' })
  const cookie = signup.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  assert(cookie, 'Sign-up must set a session cookie')
  const { id } = await (await api(base, '/api/canvases', { name: 'Safari smoke' }, cookie)).json()
  const frameIds = []
  const frameCount = 8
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
      console.log('Seeded all eight frames, booting the Simulator')
      execFileSync('xcrun', ['simctl', 'bootstatus', simulator, '-b'], { timeout: 270_000, stdio: 'inherit' })
      await until('local Doop server after Simulator boot', () => api(base, '/healthz').catch(() => false), 120_000)
      console.log('Host Doop server ready after Simulator boot, opening Safari')
      // The page reports progress to this process during Safari's first navigation.
      const openUrl = promisify(execFile)
      try {
        await openUrl('xcrun', ['simctl', 'openurl', simulator, probeUrl], { timeout: 180_000 })
        console.log('Simulator accepted the Safari URL')
      } catch (error) {
        console.log(`Simulator openurl did not finish: ${error.message}`)
      }
    } else {
      browser = await playwright()
      await browser.open(probeUrl)
    }
    const result = await until('mobile page probe', () => mobileResult, 300_000)
    assert(!result.error, result.error)
    assert(result.elapsed >= 20_000, "Mobile canvas measurement ended early")
    assert.equal(starts, 1, 'Mobile canvas reloaded')
    assert(result.maxPainted > 0, 'None of the eight mount fixtures painted')
    if (nativeSafari) assert(result.touchPoints > 0 && result.userAgent.includes('Safari'), 'Expected mobile Safari')
    console.log(`PASS: eight mount fixtures for 20 seconds: ${JSON.stringify(result)}`)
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
    await Promise.all([new Promise((resolve) => upstream.close(resolve)), new Promise((resolve) => reports.close(resolve))])
    await rm(data, { recursive: true, force: true })
  }
}
