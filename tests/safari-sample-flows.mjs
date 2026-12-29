/* global AbortSignal, Buffer, MutationObserver, URL, console, document, fetch, process, window */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, webkit } from 'playwright-core'
import sharp from 'sharp'
import { detectMountUrl, mountMarkerHtml } from '../shared/mountApps.ts'

const nativeSafari = !process.env.DOOP_SMOKE_BROWSER
const email = 'safari-smoke@example.test'
const password = 'local-safari-smoke-only'
const fixture = await readFile(new URL('./fixtures/neutralMountPage.html', import.meta.url))
let sampleBuild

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
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${value.error ?? ''} ${value.message ?? ''}`)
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
    screenshot: async () => Buffer.from(await session('/screenshot'), 'base64'),
    press: (key) =>
      session('/actions', {
        actions: [
          {
            type: 'key',
            id: 'keyboard',
            actions: [
              { type: 'keyDown', value: key === 'ENTER' ? '\uE007' : key },
              { type: 'keyUp', value: key === 'ENTER' ? '\uE007' : key },
            ],
          },
        ],
      }),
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
  const page = await browser.newPage({ viewport: { width: 1024, height: 674 } })
  console.log(`${type.name()} ${browser.version()}`)
  return {
    open: (url) => page.goto(url),
    read: (fn, ...args) => page.evaluate(`(${fn})(...${JSON.stringify(args)})`),
    click: (selector) => page.locator(selector).click(),
    screenshot: () => page.screenshot(),
    press: (key) => page.keyboard.press(key === 'ENTER' ? 'Enter' : key),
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
const upstream = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost')
  const repo = '/repos/acme/site'
  if (pathname === repo) {
    return response.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({ default_branch: 'main' }),
    )
  }
  if (pathname === `${repo}/git/trees/main`) {
    return response.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({ tree: [{ path: 'home.html', type: 'blob' }], truncated: false }),
    )
  }
  if (pathname === `${repo}/contents/home.html`) {
    return response.writeHead(200, { 'Content-Type': 'text/html' }).end(
      '<!doctype html><html><body><h1>Committed home page</h1></body></html>',
    )
  }
  if (pathname === '/apps/index.json') {
    return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(
      ['main', 'design'].map((branch) => ({ app: 'safari-smoke', branch, screens: ['Home', 'Settings'] })),
    ))
  }
  if (sampleBuild && pathname === '/apps/safari-compare/main/meta.json') {
    return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ buildId: sampleBuild }))
  }
  if (['/apps/safari-smoke/main/', '/apps/safari-smoke/design/', '/apps/safari-compare/main/'].includes(pathname)) {
    return response.writeHead(200, { 'Content-Type': 'text/html' }).end(fixture)
  }
  response.writeHead(404).end()
})
let app
let browser
try {
  const upstreamPort = await listen(upstream)
  const port = Number(process.env.DOOP_SMOKE_PORT ?? 4317)
  const base = `http://localhost:${port}`
  await symlink(resolve('dist'), join(data, 'dist'), 'dir')
  app = spawn(process.execPath, [resolve('server/index.ts')], {
    cwd: data,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      GITHUB_API_URL: `http://127.0.0.1:${upstreamPort}`,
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
  for (let index = 0; index < 2; index++) {
    const response = await api(
      base,
      `/api/canvases/${id}/frames`,
      {
        name: `Sample mount ${index + 1}`,
        x: (index % 4) * 420,
        y: Math.floor(index / 4) * 320,
        width: 400,
        height: 300,
        html: mountMarkerHtml(`/api/mounts/apps/safari-smoke/main/?screen=${index === 0 ? 'Home' : 'Settings'}&sized`),
      },
      cookie,
    )
    frameIds.push((await response.json()).id)
  }

  await checkDesktop()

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

    // The onboarding card can cover the canvas controls in SafariDriver's small window.
    const dismiss = 'button[aria-label="Dismiss"]'
    await clickVisible(dismiss)
    await until('onboarding dismissed', () => browser.read((selector) => !document.querySelector(selector), dismiss))

    const failures = []
    for (const { name, test } of [
      { name: 'mounted screen navigation', test: checkScreen },
      { name: 'switch mounted branch', test: checkBranch },
      { name: 'compare two mounted builds', test: checkCompare },
      { name: 'import committed HTML via the GitHub source', test: checkGithubImport },
    ]) {
      try {
        await test()
        console.log(`PASS: ${name}`)
      } catch (error) {
        console.log(`FAIL: ${name}: ${error.message}`)
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Safari sample flows failed')
  }

  async function openSampleCanvas(canvasId = id) {
    await browser.open(`${base}/c/${canvasId}`)
    await until('HTML sample frame on the canvas', () =>
      browser.read(() => {
        const title = [...document.querySelectorAll('[data-frame-title]')].find((el) =>
          el.textContent.includes('Sample mount 1'),
        )
        if (!title) return false
        title.dataset.safariSmokeFrame = ''
        return true
      }),
    )
    await clickVisible('[data-safari-smoke-frame]')
  }

  async function checkScreen() {
    await openSampleCanvas()
    const iframe = `iframe[data-mount-frame="${frameIds[0]}"]`
    await until('fixture screen navigation available', () =>
      browser.read((selector) => typeof document.querySelector(selector)?.contentWindow?.goScreen === 'function', iframe),
    )
    // Simulate an HTML fixture app navigating internally so the canvas can offer the sibling screen.
    await browser.read((selector) => document.querySelector(selector).contentWindow.goScreen('Settings'), iframe)
    await clickVisible('[data-same-screen-focus]')
    await until('sibling screen focused', () => browser.read(() => !!document.querySelector('[data-screen-focus-back]')))
  }

  async function clickBranchOption(branch) {
    const selector = `[data-testid="mount-branch-option-${branch}"]`
    await until(`${branch} branch appears`, () =>
      browser.read((target) => !!document.querySelector(target), selector),
    )
    await browser.read((target) => {
      document.querySelector(target).scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    }, selector)
    const point = await browser.read((target) => {
      const button = document.querySelector(target)
      const rect = button.getBoundingClientRect()
      const y = Math.round(rect.top + rect.height / 2)
      const visible = []
      for (let x = Math.ceil(rect.left + 1); x < rect.right - 1; x += 2) {
        if (button.contains(document.elementFromPoint(x, y))) visible.push(x)
      }
      window.branchClickProbe = null
      document.addEventListener('click', (event) => {
        window.branchClickProbe = {
          target: event.target.closest('button')?.dataset.testid ?? null,
          trusted: event.isTrusted,
        }
      }, { once: true, capture: true })
      return visible.length > 8 ? { x: visible[Math.floor(visible.length / 2)], y } : null
    }, selector)
    if (point) {
      await browser.pointerClick(point.x, point.y)
      const result = await browser.read(() => window.branchClickProbe)
      console.log(`Branch ${branch} pointer result: ${JSON.stringify(result)}`)
      if (result?.target === `mount-branch-option-${branch}` && result.trusted) return
    }
    await browser.read((target) => document.querySelector(target)?.focus(), selector)
    assert(await browser.read(
      (target) => document.activeElement === document.querySelector(target),
      selector,
    ), 'Clipped branch choice must accept keyboard focus')
    await browser.press('ENTER')
    console.log(`Branch ${branch} activated by browser keyboard after a clipped pointer target`)
  }

  async function verifyBranch(branch) {
    try {
      await until(`${branch} branch was saved on both mount frames`, async () => {
        const canvas = await (await api(base, `/api/canvases/${id}`, undefined, cookie)).json()
        return canvas.frames.length === 2 && canvas.frames.every(
          (frame) => detectMountUrl(frame.html)?.includes(`/${branch}/`),
        )
      })
      await until(`${branch} is shown in the toolbar`, () =>
        browser.read((expected) =>
          document.querySelector('[data-testid="mount-branch-trigger"]')?.textContent.includes(expected), branch,
        ),
      )
    } catch (error) {
      const controls = await browser.read(() => ({
        branch: document.querySelector('[data-testid="mount-branch-trigger"]')?.textContent,
        choices: [...document.querySelectorAll('[data-testid^="mount-branch-option-"]')].map(
          (button) => ({ text: button.textContent, title: button.title, disabled: button.disabled }),
        ),
        visibleNotices: [...document.querySelectorAll('[role="status"], [role="alert"]')].map(
          (notice) => notice.textContent.trim(),
        ).filter(Boolean).slice(-5),
      }))
      throw new Error(`${error.message}: ${JSON.stringify(controls)}`, { cause: error })
    }
  }

  async function checkBranch() {
    await openSampleCanvas()
    await clickVisible('[data-testid="mount-branch-trigger"]')
    await clickBranchOption('design')
    await verifyBranch('design')
    await clickVisible('[data-testid="mount-branch-trigger"]')
    await clickBranchOption('main')
    await verifyBranch('main')
  }

  async function checkCompare() {
    const { id: canvasId } = await (await api(base, '/api/canvases', { name: 'Compare sample' }, cookie)).json()
    const mountUrl = '/api/mounts/apps/safari-compare/main/?screen=Home&sized'
    const { id: frameId } = await (await api(base, `/api/canvases/${canvasId}/frames`, {
      name: 'Sample mount 1',
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      html: mountMarkerHtml(mountUrl),
    }, cookie)).json()
    for (const [buildId, background] of [['smoke-before', '#d84a24'], ['smoke-after', '#196f50']]) {
      sampleBuild = buildId
      const image = await sharp({ create: { width: 400, height: 300, channels: 3, background } }).png().toBuffer()
      const query = new URLSearchParams({ mountUrl, buildId })
      const response = await fetch(`${base}/api/frames/${frameId}/mount-shots?${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/png', Cookie: cookie, Origin: base },
        body: image,
      })
      assert(response.ok, `Could not seed fixture mount shot: HTTP ${response.status}`)
      await delay(15)
    }
    const pair = await (await api(base, `/api/frames/${frameId}/mount-shots`, undefined, cookie)).json()
    assert.deepEqual([pair.before?.buildId, pair.after?.buildId], ['smoke-before', 'smoke-after'])
    await openSampleCanvas(canvasId)
    await clickVisible('[data-panels-menu]')
    await clickVisible('[data-panel-focus-compose]:not([data-disabled])')
    await until('mount Compare control', () => browser.read(() => {
      const control = [...document.querySelectorAll('[data-testid="mount-control-bar"] button')].find(
        (button) => button.textContent.trim() === 'Compare',
      )
      if (!control) return false
      control.dataset.safariCompare = ''
      return true
    }))
    await clickVisible('[data-safari-compare]')
    let overlay
    try {
      await until('Compare shows two decoded PNGs and a slider', async () => {
        overlay = await browser.read(() => {
          const panel = document.querySelector('[data-testid="mount-compare-overlay"]')
          const images = [...(panel?.querySelectorAll('img') ?? [])]
          return {
            text: panel?.innerText,
            slider: !!panel?.querySelector('input[type="range"]'),
            widths: images.map((image) => image.naturalWidth),
            distinct: images.length === 2 && images[0].src !== images[1].src,
          }
        })
        return overlay.slider && overlay.distinct && overlay.widths.every((width) => width === 400)
      })
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify(overlay)}`, { cause: error })
    }
  }

  async function clickImportControl(text) {
    const selector = '[data-safari-github-import-target]'
    await until(`GitHub import control ${text}`, () => browser.read((label, marker) => {
      document.querySelector(marker)?.removeAttribute('data-safari-github-import-target')
      const candidate = [...document.querySelectorAll(
        '[data-slot="modal"] button, [data-slot="modal"] [role="button"], [data-slot="modal"] label',
      )].find((element) => element.getClientRects().length > 0 &&
        (element.textContent.includes(label) || element.getAttribute('aria-label') === label))
      if (!candidate) return false
      candidate.dataset.safariGithubImportTarget = ''
      return true
    }, text, selector))
    await clickVisible(selector)
  }

  async function checkGithubImport() {
    const canvas = await (await api(base, '/api/canvases', { name: 'Fixture GitHub import' }, cookie)).json()
    await api(base, `/api/canvases/${canvas.id}/github`, {
      repo: 'acme/site',
      token: 'test-github-token',
    }, cookie)
    await browser.open(`${base}/c/${canvas.id}?import=github`)
    await clickImportControl('Pick screens to import')
    await clickImportControl('/home.html')
    await clickImportControl('Import 1 screen')
    await until('imported committed HTML is saved on the canvas', async () => {
      const result = await (await api(base, `/api/canvases/${canvas.id}`, undefined, cookie)).json()
      return result.frames.length === 1 && result.frames[0].html.includes('<h1>Committed home page</h1>')
    })
    await until('imported frame is rendered on the canvas', () =>
      browser.read(() => !!document.querySelector('[data-frame-title]')),
    )
  }

  async function clickVisible(selector) {
    let lastHit
    const point = await until(`visible target ${selector}`, async () => {
      lastHit = await browser.read((selector) => {
        const target = document.querySelector(selector)
        if (!target) return { missing: true }
        const rect = target.getBoundingClientRect()
        const x = Math.round(rect.left + rect.width / 2)
        const y = Math.round(rect.top + rect.height / 2)
        const hit = document.elementFromPoint(x, y)
        if (!target.contains(hit) && (x < 0 || x >= window.innerWidth || y < 0 || y >= window.innerHeight)) {
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        function describe(element) {
          if (!element) return null
          return [element.tagName, element.id, element.getAttribute('data-slot'), element.getAttribute('class')]
            .filter(Boolean)
            .join(' ')
            .slice(0, 180)
        }
        return {
          x,
          y,
          hit: target.contains(hit),
          covering: describe(hit),
          target: describe(target),
          stack: document.elementsFromPoint(x, y).slice(0, 5).map(describe),
          viewport: [window.innerWidth, window.innerHeight],
        }
      }, selector)
      return lastHit.hit && lastHit
    }).catch((error) => {
      throw new Error(`${error.message}: ${JSON.stringify(lastHit)}`, { cause: error })
    })
    await browser.pointerClick(point.x, point.y)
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
