/* global AbortSignal, Buffer, MutationObserver, URL, console, document, fetch, process, window */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, webkit } from 'playwright-core'
import JSZip from 'jszip'
import sharp from 'sharp'
import { mountMarkerHtml } from '../shared/mountApps.ts'

const nativeSafari = !process.env.DOOP_SMOKE_BROWSER
const email = 'safari-smoke@example.test'
const password = 'local-safari-smoke-only'
const fixture = await readFile(new URL('./fixtures/neutralMountPage.html', import.meta.url))
const composeDist = resolve('tests/fixtures/safariCompose/build/dist/wasmJs/developmentExecutable')
const composeAssets = new Map()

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
              { type: 'keyDown', value: key },
              { type: 'keyUp', value: key },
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
    press: (key) => page.keyboard.press(key),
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
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' }
const upstream = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost')
  if (pathname === '/apps/safari-smoke/main/') {
    return response.writeHead(200, { 'Content-Type': 'text/html' }).end(fixture)
  }
  const prefix = '/apps/safari-compose/main/'
  if (!pathname.startsWith(prefix)) return response.writeHead(404).end()
  const asset = pathname.slice(prefix.length) || 'index.html'
  const contentType = mime[extname(asset)]
  if (!contentType || !/^[a-z0-9.-]+$/i.test(asset)) return response.writeHead(404).end()
  const contents = await readFile(join(composeDist, asset)).catch(() => null)
  const status = contents ? 200 : 404
  composeAssets.set(asset, status)
  response.writeHead(status, { 'Content-Type': contentType }).end(contents ?? undefined)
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
        html: mountMarkerHtml('/api/mounts/apps/safari-smoke/main/?screen=Home&sized'),
      },
      cookie,
    )
    frameIds.push((await response.json()).id)
  }

  const { id: composeId } = await (await api(base, '/api/canvases', { name: 'Compose smoke' }, cookie)).json()
  const { id: composeFrameId } = await (
    await api(
      base,
      `/api/canvases/${composeId}/frames`,
      {
        name: 'Compose sample',
        width: 400,
        height: 300,
        x: 0,
        y: 0,
        html: mountMarkerHtml('/api/mounts/apps/safari-compose/main/?screen=Home&sized'),
      },
      cookie,
    )
  ).json()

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
      { name: 'pan and zoom', test: checkPanZoom },
      { name: 'mount click and export', test: checkMountExport },
      { name: 'Vietnamese text through Inspector', test: checkVietnamese },
      { name: 'Compose mount paints and takes a click', test: checkCompose },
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

  async function openSampleCanvas() {
    await browser.open(`${base}/c/${id}`)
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

  async function checkPanZoom() {
    await openSampleCanvas()
    const zoom = 'button[aria-label="Zoom level"]'
    const scale = () => browser.read((selector) => parseInt(document.querySelector(selector)?.textContent, 10), zoom)
    // Selecting the frame opens the Inspector and slides the zoom toolbar.
    // Wait before reading the scale and measuring pointer coordinates.
    await until('zoom toolbar settled after frame selection', () =>
      browser.read((selector) => {
        const toolbar = document.querySelector(selector)?.closest('[role="toolbar"]')
        return toolbar && toolbar.getAnimations().every((animation) => animation.playState !== 'running')
      }, zoom),
    )
    const before = await scale()
    await clickVisible('button[aria-label="Zoom in"]')
    await until('canvas zoom increases', async () => (await scale()) > before)
    await clickVisible('button[aria-label="Zoom out"]')
    const handle = '[data-safari-smoke-frame]'
    const x = () => browser.read((selector) => document.querySelector(selector)?.getBoundingClientRect().left, handle)
    const start = await x()
    async function pan(delta) {
      await browser.read(
        (selector, dx) => {
          const event = new window.WheelEvent('wheel', { deltaX: dx, bubbles: true, cancelable: true })
          document.querySelector(selector).dispatchEvent(event)
        },
        handle,
        delta,
      )
    }
    await pan(30)
    await until('canvas wheel pan moves frame', async () => Math.abs((await x()) - start) > 10)
    await pan(-30)
    await until('canvas wheel pan returns frame', async () => Math.abs((await x()) - start) < 5)
  }

  async function checkVietnamese() {
    await openSampleCanvas()
    await selectSampleTitle()
    const value = 'Chào bạn, tiếng Việt!'
    const input = '[data-testid="mount-prop-text"]'
    await clickVisible(input)
    assert(
      await browser.read(
        (input, value) => {
          const field = document.querySelector(input)
          field.select()
          return document.execCommand('insertText', false, value)
        },
        input,
        value,
      ),
      'Browser could not insert the Unicode sample',
    )
    await until('Vietnamese text in mount', () =>
      browser.read(
        (selector, value) =>
          document.querySelector(selector)?.contentDocument?.querySelector('#title')?.textContent === value,
        `iframe[data-mount-frame="${frameIds[0]}"]`,
        value,
      ),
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

  async function checkCompose() {
    await browser.open(`${base}/c/${composeId}`)
    await clickVisible('[data-frame-title]')
    // At 1024px the open Inspector can cover the middle of the mounted screen.
    await clickVisible('[data-panels-menu]')
    await clickVisible('[data-panel-focus-compose]:not([data-disabled])')
    // Use the design size to keep browser zoom and compositor scaling out of this check.
    const zoom = 'button[aria-label="Zoom level"]'
    await until('focused canvas controls settled', () =>
      browser.read((selector) => {
        const toolbar = document.querySelector(selector)?.closest('[role="toolbar"]')
        return (
          toolbar &&
          !document.querySelector('[data-panel-focus-compose]') &&
          toolbar.getAnimations().every((animation) => animation.playState !== 'running')
        )
      }, zoom),
    )
    // Let the driver locate the control after the fit moves the toolbar.
    await browser.click(zoom)
    await until('100% zoom preset', () =>
      browser.read(() => {
        const preset = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
          item.textContent.trim().startsWith('Zoom to 100%'),
        )
        if (!preset) return false
        preset.dataset.safariSmokeZoom = ''
        return true
      }),
    )
    await clickVisible('[data-safari-smoke-zoom]')
    await until('design-size canvas', () =>
      browser.read((selector) => document.querySelector(selector)?.textContent.trim() === '100%', zoom),
    )
    const iframe = `iframe[data-mount-frame="${composeFrameId}"]`
    const position = () =>
      browser.read((selector) => {
        const frame = document.querySelector(selector)
        const clicks = frame?.contentDocument?.body?.dataset.composeClicks
        if (clicks === undefined) return null
        const rect = frame.getBoundingClientRect()
        return {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        }
      }, iframe)
    await until('Compose layout in mounted screen', position, 60_000).catch(async (error) => {
      const frame = await browser.read((selector) => {
        const doc = document.querySelector(selector)?.contentDocument
        return doc ? { title: doc.title, canvases: doc.querySelectorAll('canvas').length, state: doc.readyState } : null
      }, iframe)
      throw new Error(`${error.message}: ${JSON.stringify({ frame, assets: [...composeAssets] })}`, { cause: error })
    })

    async function paintedColor(expected, tolerance) {
      let lastSample
      return until(
        `Compose paints RGB ${expected.join(',')}`,
        async () => {
          const point = await position()
          if (!point) return false
          const screenshot = await browser.screenshot()
          const { width, height } = await sharp(screenshot).metadata()
          const x = Math.round((point.x * width) / point.viewportWidth)
          const y = Math.round((point.y * height) / point.viewportHeight)
          if (x < 0 || x >= width || y < 0 || y >= height) {
            lastSample = { point, screenshot: [width, height] }
            return false
          }
          const pixel = await sharp(screenshot)
            .extract({ left: x, top: y, width: 1, height: 1 })
            .removeAlpha()
            .raw()
            .toBuffer()
          const matches = (sample) => expected.every((channel, index) => Math.abs(channel - sample[index]) <= tolerance)
          if (matches(pixel)) {
            console.log(`Compose color verified in Safari smoke screenshot: ${[...pixel].join(',')}`)
            return point
          }
          const bufferPixel = await browser.read(
            (selector) => document.querySelector(selector)?.contentWindow?.readComposeCenterPixel?.() ?? null,
            iframe,
          )
          if (bufferPixel?.[3] === 255 && matches(bufferPixel)) {
            console.log(`Compose color verified in WebGL drawing buffer: ${bufferPixel.join(',')}`)
            return point
          }
          lastSample = { point, screenshot: [width, height], pixel: [...pixel], bufferPixel }
          return false
        },
        20_000,
      ).catch(async (error) => {
        const surface = await browser.read((selector) => {
          const frame = document.querySelector(selector)
          const rect = frame?.getBoundingClientRect()
          const art = frame?.contentDocument?.querySelector('canvas')
          const viewport = frame?.closest('[data-testid="neutral-mount-viewport"]')
          const loading = viewport?.parentElement?.querySelector('[data-testid="mount-loading"]')
          const layers = rect
            ? document
                .elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
                .slice(0, 5)
                .map(
                  (element) => element.getAttribute('data-testid') ?? element.getAttribute('class') ?? element.tagName,
                )
            : []
          return {
            layers,
            loading: loading?.getAttribute('aria-hidden'),
            frame: rect?.toJSON(),
            art: art?.getBoundingClientRect().toJSON(),
          }
        }, iframe)
        throw new Error(`${error.message}: ${JSON.stringify({ ...lastSample, surface })}`, { cause: error })
      })
    }

    await browser.press('h')
    let paintError
    try {
      await paintedColor([233, 167, 57], 4)
    } catch (error) {
      paintError = error
    }

    try {
      await clickVisible(iframe)
      await until('Compose receives pointer click', () =>
        browser.read(
          (selector) => document.querySelector(selector)?.contentDocument?.body?.dataset.composeClicks === '1',
          iframe,
        ),
      )
      console.log('PASS: mounted Compose receives a browser click at 100% zoom')
      if (paintError) throw paintError
      // The Compose clickable applies a hover overlay after the pointer arrives.
      await paintedColor([92, 211, 171], 24)
    } catch (error) {
      if (paintError && paintError !== error) console.log(paintError.message)
      await diagnoseStandaloneCompose()
      throw error
    }
  }

  async function diagnoseStandaloneCompose() {
    try {
      await browser.open(`http://127.0.0.1:${upstreamPort}/apps/safari-compose/main/`)
      const view = await until(
        'standalone Compose layout',
        () =>
          browser.read(() =>
            document.body.dataset.composeClicks === '0' ? [window.innerWidth, window.innerHeight] : false,
          ),
        45_000,
      )
      const [viewportWidth, viewportHeight] = view
      const screenshot = await browser.screenshot()
      const { width, height } = await sharp(screenshot).metadata()
      const pixel = await sharp(screenshot)
        .extract({ left: Math.floor(width / 2), top: Math.floor(height / 2), width: 1, height: 1 })
        .removeAlpha()
        .raw()
        .toBuffer()
      const drawingPixel = await browser.read(() => window.readComposeCenterPixel?.() ?? null)
      await browser.pointerClick(Math.floor(viewportWidth / 2), Math.floor(viewportHeight / 2))
      await until('standalone Compose receives pointer click', () =>
        browser.read(() => document.body.dataset.composeClicks === '1'),
      )
      console.log(
        `Standalone Compose received a click. Screenshot RGB ${[...pixel].join(',')}, WebGL RGBA ${drawingPixel?.join(',') ?? 'unavailable'}`,
      )
    } catch (error) {
      console.log(`Standalone Compose diagnostic: ${error.message}`)
    }
  }

  async function selectSampleTitle() {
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
    return iframe
  }

  async function checkMountExport() {
    await openSampleCanvas()
    const iframe = await selectSampleTitle()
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
    async function readExport() {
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
        delete window.safariSmokeBytes
        delete window.safariSmokeReadError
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
      return Buffer.from(bytes)
    }
    async function assertPng(png) {
      assert.equal(png.subarray(1, 4).toString(), 'PNG')
      const { channels } = await sharp(png).stats()
      assert(
        channels.some(({ min, max }) => min !== max),
        'Exported PNG is blank',
      )
    }
    await assertPng(await readExport())
    console.log('PASS: export generates a nonblank PNG')

    await browser.read(() => {
      delete document.documentElement.dataset.safariSmokeDownload
    })
    await clickButton('Export', 'button')
    await clickButton('Select all', `${dialog} button`)
    await clickButton('Download ZIP (2 PNG files)', `${dialog} button`)
    const zip = await JSZip.loadAsync(await readExport())
    const images = Object.values(zip.files)
    assert.equal(images.length, 2, 'Expected two exported frames')
    for (const image of images) await assertPng(await image.async('nodebuffer'))
    console.log('PASS: ZIP export contains two nonblank PNGs')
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
