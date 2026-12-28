import { symlinkSync } from 'node:fs'
import path from 'node:path'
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
    const openTrash = page.locator('::-p-aria([name="Trash"][role="button"])')
    const restore = page.locator('::-p-aria([name="Restore"][role="button"])')
    const purge = page.locator('::-p-aria([name="Delete forever"][role="button"])')
    const screenshots = process.env.DOOP_TRASH_SCREENSHOTS
    async function moveToTrash() {
      await page.locator(options).click()
      await page.locator('::-p-aria([name="Move to Trash"][role="menuitem"])').click()
      await page.locator(`${dialog} ::-p-text(Move to Trash)`).click()
      await page.waitForSelector(options, { hidden: true })
    }
    await page.waitForSelector(options, { visible: true })
    if (screenshots) await page.screenshot({ path: path.join(screenshots, `canvas-home-${width}.png`) })
    await moveToTrash()
    await page.locator('::-p-aria([name="Undo"][role="button"])').click()
    await page.waitForSelector(options, { visible: true })
    await moveToTrash()
    await openTrash.click()
    await page.waitForSelector('::-p-aria([name="Restore"][role="button"])', { visible: true })
    expect(await page.locator('::-p-text(Deleted by Trash tester)').waitHandle()).toBeTruthy()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    if (screenshots) await page.screenshot({ path: path.join(screenshots, `canvas-trash-${width}.png`) })
    await restore.click()
    await openTrash.click()
    await page.waitForSelector(options, { visible: true })
    await moveToTrash()
    await openTrash.click()
    await purge.click()
    await page.locator(`${dialog} ::-p-text(Cancel)`).click()
    expect((await owner.get('/api/canvas-trash')).status).toBe(200)
    await purge.click()
    await page.locator(`${dialog} ::-p-text(Delete forever)`).click()
    await page.waitForSelector('::-p-aria([name="Restore"][role="button"])', { hidden: true })
    expect((await owner.get(`/api/canvases/${id}`)).status).toBe(404)
  },
  70_000,
)
