/* global AbortSignal, Buffer, MutationObserver, URL, console, document, fetch, process, window */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import JSZip from 'jszip'
import sharp from 'sharp'
import { mountMarkerHtml } from '../shared/mountApps.ts'
import { capturePaintControl, checkComposePaint } from './safari-smoke-compose.mjs'
import { playwright, safari, until } from './safari-smoke-driver.mjs'

const nativeSafari = !process.env.DOOP_SMOKE_BROWSER
const diagnosticsDir = process.env.DOOP_SMOKE_DIAGNOSTICS_DIR
const email = 'safari-smoke@example.test'
const password = 'local-safari-smoke-only'
const fixture = await readFile(new URL('./fixtures/neutralMountPage.html', import.meta.url))
const composeDist = resolve('tests/fixtures/safariCompose/build/dist/wasmJs/developmentExecutable')
const composeAssets = new Map()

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
  if (pathname === '/paint-control') {
    return response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
      <style>
        body { margin: 0; background: white }
        div { position: fixed; inset: 50% auto auto 50%; transform: translate(-50%, -50%);
              width: 96px; height: 96px; background: rgb(34, 168, 110) }
      </style>
      <div></div>`)
  }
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
    if (diagnosticsDir) {
      await checkCssPaintControl('css-before-flows')
      await checkCanvasPaintControls('before-app')
      await checkStandaloneCompose('before-app').catch((error) => {
        console.log(`Could not finish standalone Compose control before the app: ${error.message}`)
      })
    }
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
      // Check the mounted drawing buffer before the first browser download.
      { name: 'Compose mount draws and takes a click', test: checkCompose },
      { name: 'pan and zoom', test: checkPanZoom },
      { name: 'mount click and export', test: checkMountExport },
      { name: 'Vietnamese text through Inspector', test: checkVietnamese },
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

  async function checkCssPaintControl(name) {
    try {
      await mkdir(diagnosticsDir, { recursive: true })
      await browser.open(`http://127.0.0.1:${upstreamPort}/paint-control`)
      await capturePaintControl(browser, diagnosticsDir, name, [34, 168, 110])
    } catch (error) {
      console.log(`Could not finish CSS paint control ${name}: ${error.message}`)
    }
  }

  async function checkCanvasPaintControls(stage) {
    for (const type of ['2d', 'webgl2']) {
      try {
        await browser.open(`http://127.0.0.1:${upstreamPort}/paint-control`)
        const expected = [151, 40, 193]
        const context = await browser.read(
          (type, expected) => {
            const swatch = document.querySelector('div')
            const canvas = document.createElement('canvas')
            canvas.width = canvas.height = 96
            swatch.append(canvas)
            const context = canvas.getContext(type, { preserveDrawingBuffer: true })
            if (!context) return 'unavailable'
            if (type === '2d') {
              context.fillStyle = `rgb(${expected.join(',')})`
              context.fillRect(0, 0, canvas.width, canvas.height)
            } else {
              const [r, g, b] = expected
              context.clearColor(r / 255, g / 255, b / 255, 1)
              context.clear(context.COLOR_BUFFER_BIT)
              context.flush()
              if (context.isContextLost()) return 'lost'
            }
            return 'available'
          },
          type,
          expected,
        )
        console.log(`Canvas context ${type} ${stage}: ${context}`)
        await capturePaintControl(browser, diagnosticsDir, `${type}-${stage}`, expected, nativeSafari)
      } catch (error) {
        console.log(`Could not finish ${type} paint control ${stage}: ${error.message}`)
      }
    }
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
    // Focus Compose persists the Inspector visibility across canvas navigation.
    await clickVisible('[data-panels-menu]')
    const inspect = '[data-panel-toggle="inspect"]'
    const inspectShown = await until('Inspector panel control', () =>
      browser.read((selector) => document.querySelector(selector)?.getAttribute('aria-checked'), inspect),
    )
    if (inspectShown === 'false') await clickVisible(inspect)
    else await browser.press(nativeSafari ? '\uE00C' : 'Escape')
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
    const htmlControl = diagnosticsDir ? await browser.screenshot().catch(() => null) : null
    try {
      await checkComposePaint({
        browser,
        canvasUrl: `${base}/c/${composeId}`,
        composeFrameId,
        composeAssets,
        clickVisible,
      })
    } catch (error) {
      if (diagnosticsDir) {
        await checkPaintControls(htmlControl).catch((controlError) => {
          console.log(`Could not finish paint controls: ${controlError.message}`)
        })
      }
      throw error
    }
  }

  async function checkPaintControls(htmlControl) {
    await mkdir(diagnosticsDir, { recursive: true })
    if (htmlControl) await writeFile(join(diagnosticsDir, 'html-before-compose.png'), htmlControl)
    await checkCanvasPaintControls('after-mount')
    await checkStandaloneCompose('after-mount', true)
  }

  async function checkStandaloneCompose(stage, click = false) {
    await browser.open(`http://127.0.0.1:${upstreamPort}/apps/safari-compose/main/`)
    await until('standalone Compose ready', () => browser.read(() => document.body.dataset.composeClicks === '0'))
    await capturePaintControl(browser, diagnosticsDir, `compose-standalone-${stage}`, [233, 167, 57], nativeSafari)
    if (!click) return
    const center = await browser.read(() => [Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight / 2)])
    await browser.pointerClick(...center)
    await until('standalone Compose clicked', () => browser.read(() => document.body.dataset.composeClicks === '1'))
    await capturePaintControl(browser, diagnosticsDir, 'compose-standalone-clicked', [83, 189, 154], nativeSafari)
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
    if (diagnosticsDir) await checkCssPaintControl('css-after-export')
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
