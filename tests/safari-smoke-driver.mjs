/* global AbortSignal, Buffer, console, fetch, process */
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, webkit } from 'playwright-core'

export async function until(description, check, timeout = 15_000) {
  const deadline = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await delay(100)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${description}`)
}

export async function safari() {
  const driverAddress = 'http://localhost:4444'
  async function command(path, body, method = body ? 'POST' : 'GET') {
    const response = await fetch(driverAddress + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(25_000),
    }).catch((error) => {
      throw new Error(`SafariDriver ${method} ${path}: ${error.message}`, { cause: error })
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

export async function playwright() {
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
