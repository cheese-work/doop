import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { journeyFrames, settled } from './mountOverview'

/* RC-448: a Compose frame at rest holds only a picture. Export must wake its page, capture at the asked scale and
   download a file, or say why it cannot. */
describe.skipIf(!findBrowserPath())('RC-448 exporting a mount from the canvas', () => {
  const pages = pagePerTest()
  let page: Page

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(30_000)
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(page)
    await page.evaluateOnNewDocument(() => {
      const names: string[] = []
      Object.assign(window, { downloads: names })
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) names.push(this.download)
      }
    })
  })

  async function exportPng() {
    await page.click('[data-frame-title]', { button: 'right' })
    await page.locator('[role="menuitem"] ::-p-text(Export…)').click()
    await page.locator('[role="dialog"] ::-p-text(PNG)').click()
  }

  const show = (query: string) =>
    showCanvasPage(
      page,
      journeyFrames(3, (screen) => fixtureUrl(`neutralMountPage.html?screen=${screen}&${query}`)),
    )

  it('wakes a page at rest and downloads its picture at the asked scale', async () => {
    await show('boot=300&sized')
    await settled(page)
    expect(await page.$$('[data-mount-surface] iframe')).toHaveLength(0)
    await exportPng()
    await page.waitForFunction(() => (window as unknown as { downloads: string[] }).downloads.length === 1)
    expect(await page.evaluate(() => (window as unknown as { downloads: string[] }).downloads)).toEqual(['App@2x.png'])
  }, 60_000)

  it('says why when the page never answers, and downloads nothing', async () => {
    await show('nosnap')
    await exportPng()
    await page.waitForFunction(() => document.body.innerText.includes('did not answer'))
    expect(await page.evaluate(() => (window as unknown as { downloads: string[] }).downloads)).toEqual([])
  }, 60_000)

  it('zips every frame of the page, waking each resting mount in turn', async () => {
    await show('boot=300&sized')
    await settled(page)
    await page.locator('button ::-p-text(Export)').click()
    await page.locator('[role="dialog"] ::-p-text(PNG \\(ZIP\\))').click()
    await page.locator('[role="dialog"] ::-p-text(Download ZIP)').click()
    await page.waitForFunction(() => (window as unknown as { downloads: string[] }).downloads.length === 1, {
      timeout: 90_000,
    })
    expect(await page.evaluate(() => (window as unknown as { downloads: string[] }).downloads)).toEqual(['frames.zip'])
    /* a failure or a note keeps the dialog open: it closed, so all three drew live */
    await page.waitForSelector('[role="dialog"]', { hidden: true })
  }, 120_000)
})
