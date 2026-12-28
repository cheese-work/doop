import { symlinkSync } from 'node:fs'
import path from 'node:path'
import type { HTTPRequest } from 'puppeteer-core'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { browserRig, pagePerTest } from './browser.ts'
import { Client, startServer, type Server } from './harness.ts'

let server: Server
let owner: Client

beforeAll(async () => {
  server = await startServer({
    NODE_ENV: 'production',
    BETTER_AUTH_SECRET: 'test-only-canvas-trash-secret-value',
    REQUIRE_EMAIL_VERIFICATION: 'false',
  })
  symlinkSync(browserRig().builtDir, path.join(server.dataDir, 'dist'), 'dir')
  owner = await new Client(server).signUp('canvas-trash-ui@example.test', 'Trash tester')
}, 70_000)
afterAll(() => server?.stop())

const pages = pagePerTest()
it.each([1440, 390])(
  'moves, undoes, restores and confirms permanent deletion at %ipx',
  async (width) => {
    const name = `Trash preview ${width}`
    const response = await owner.post('/api/canvases', { name })
    expect(response.status).toBe(200)
    const { id } = await response.json()
    const page = await pages.open()
    await page.setViewport({ width, height: 900 })
    await page
      .browserContext()
      .setCookie(...Array.from(owner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
    await page.goto(server.base)
    const options = `button[aria-label="Actions for ${name}"]`
    const dialog = '[role="alertdialog"]'
    const confirm = (label: string) => page.locator(`${dialog} ::-p-aria([name="${label}"][role="button"])`)
    const openTrash = page.locator('::-p-aria([name="Trash"][role="button"])')
    const allCanvases = page.locator('::-p-aria([name="All canvases"][role="button"])')
    const restoreSelector = `button[aria-label="Restore: ${name}"]`
    const restore = page.locator(restoreSelector)
    const purgeSelector = `button[aria-label="Delete forever: ${name}"]`
    const purge = page.locator(purgeSelector)
    const screenshots = process.env.DOOP_TRASH_SCREENSHOTS
    async function moveToTrash() {
      await page.locator(options).click()
      await page.locator('::-p-aria([name="Move to Trash"][role="menuitem"])').click()
      await confirm('Move to Trash').click()
      await page.waitForSelector(options, { hidden: true })
    }
    await page.waitForSelector(options, { visible: true })
    if (screenshots) await page.screenshot({ path: path.join(screenshots, `canvas-home-${width}.png`) })
    expect(await openTrash.map((button) => button.textContent?.trim()).wait()).toBe('Trash')
    await moveToTrash()
    await page.waitForFunction(
      (canvas) => document.querySelector('[data-slot="toast"]')?.textContent?.includes(canvas),
      {},
      name,
    )
    await page.locator('::-p-aria([name="Undo"][role="button"])').click()
    await page.waitForSelector(options, { visible: true })
    await moveToTrash()
    await openTrash.click()
    await page.waitForSelector(restoreSelector, { visible: true })
    expect(await page.locator('::-p-text(Deleted by Trash tester)').waitHandle()).toBeTruthy()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    if (screenshots) await page.screenshot({ path: path.join(screenshots, `canvas-trash-${width}.png`) })
    await restore.click()
    await allCanvases.click()
    await page.waitForSelector(options, { visible: true })
    await moveToTrash()
    await openTrash.click()
    await purge.click()
    await confirm('Cancel').click()
    await page.waitForSelector(dialog, { hidden: true })
    expect((await owner.get('/api/canvas-trash')).status).toBe(200)
    await purge.click()
    await page.waitForSelector(dialog, { visible: true })
    await confirm('Delete forever').click()
    await page.waitForSelector(dialog, { hidden: true })
    await page.waitForSelector(restoreSelector, { hidden: true })
    expect((await owner.get(`/api/canvases/${id}`)).status).toBe(404)
  },
  70_000,
)

it('keeps the canvas in place during errors and allows retries', async () => {
  const name = 'Canvas recovery'
  const recoveryOwner = await new Client(server).signUp('canvas-recovery-ui@example.test', 'Recovery tester')
  const { id } = await (await recoveryOwner.post('/api/canvases', { name })).json()
  const page = await pages.open()
  await page.setViewport({ width: 390, height: 900 })
  await page
    .browserContext()
    .setCookie(...Array.from(recoveryOwner.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))
  await page.goto(server.base)
  const options = `button[aria-label="Actions for ${name}"]`
  const dialog = '[role="alertdialog"]'
  const confirm = (label: string) => page.locator(`${dialog} ::-p-aria([name="${label}"][role="button"])`)
  await page.setRequestInterception(true)
  let holdPath = ''
  let held: HTTPRequest | undefined
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === holdPath) held = request
    else void request.continue().catch(() => {})
  })
  async function fail(path: string, action: () => Promise<void>, pending: string) {
    holdPath = path
    try {
      await action()
      await page.locator(`::-p-text(${pending})`).waitHandle()
    } catch (error) {
      const screen = await page.evaluate(() => document.body.innerText)
      throw new Error(`Expected ${pending} for ${path}. Screen: ${screen.slice(-500)}`, { cause: error })
    }
    const request = held
    holdPath = ''
    held = undefined
    expect(request).toBeDefined()
    await request!.respond({ status: 503, contentType: 'application/json', body: '{}' })
  }

  const openTrash = () => page.locator('::-p-aria([name="Trash"][role="button"])').click()
  await fail('/api/canvas-trash', openTrash, 'Loading Trash…')
  await page.locator('::-p-text(Couldn’t load Trash)').waitHandle()
  await page.locator('::-p-aria([name="Try again"][role="button"])').click()
  await page.locator('::-p-text(Trash is empty.)').waitHandle()
  await page.locator('::-p-aria([name="All canvases"][role="button"])').click()

  await page.locator(options).click()
  await page.locator('::-p-aria([name="Move to Trash"][role="menuitem"])').click()
  await fail(`/api/canvases/${id}`, () => confirm('Move to Trash').click(), 'Moving “Canvas recovery” to Trash…')
  await page.locator(`${dialog} [role="alert"]`).waitHandle()
  expect((await recoveryOwner.get(`/api/canvases/${id}`)).status).toBe(200)
  await confirm('Move to Trash').click()
  await page.waitForSelector(options, { hidden: true })
  await openTrash()

  const restore = `button[aria-label="Restore: ${name}"]`
  const purge = `button[aria-label="Delete forever: ${name}"]`
  await page.waitForSelector(restore)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    window.dispatchEvent(new Event('offline'))
  })
  await page.waitForSelector(`${restore}:disabled`)
  await page.waitForSelector(`${purge}:disabled`)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    window.dispatchEvent(new Event('online'))
  })
  await fail(`/api/canvases/${id}/restore`, () => page.locator(restore).click(), 'Restoring “Canvas recovery”…')
  await page.waitForSelector(`button[aria-label="Retry restore: ${name}"]`)
  expect((await recoveryOwner.get(`/api/canvases/${id}`)).status).toBe(404)

  await page.locator(purge).click()
  await fail(
    `/api/canvases/${id}/forever`,
    async () => {
      await confirm('Delete forever').click()
      await page.waitForSelector(`${dialog} button:disabled`)
      await page.keyboard.press('Escape')
    },
    'Permanently deleting “Canvas recovery”…',
  )
  await page.locator(`${dialog} [role="alert"]`).waitHandle()
  await confirm('Cancel').click()
  await page.waitForSelector(dialog, { hidden: true })
  await page.locator(`button[aria-label="Retry restore: ${name}"]`).click()
  await page.locator('::-p-text(Trash is empty.)').waitHandle()
  expect((await recoveryOwner.get(`/api/canvases/${id}`)).status).toBe(200)
}, 70_000)
