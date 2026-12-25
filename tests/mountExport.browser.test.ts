import JSZip from 'jszip'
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
      const blobs: Blob[] = []
      const made = new Map<string, Blob>()
      const createObjectURL = URL.createObjectURL.bind(URL)
      URL.createObjectURL = (object) => {
        const url = createObjectURL(object)
        if (object instanceof Blob) made.set(url, object)
        return url
      }
      Object.assign(window, { downloads: names, downloadBlobs: blobs })
      HTMLAnchorElement.prototype.click = function () {
        if (!this.download) return
        names.push(this.download)
        blobs.push(made.get(this.href)!)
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

  /** The last downloaded file's bytes. */
  async function downloaded(): Promise<Buffer> {
    const base64 = await page.evaluate(async () => {
      const blob = (window as unknown as { downloadBlobs: Blob[] }).downloadBlobs.at(-1)!
      let binary = ''
      for (const byte of new Uint8Array(await blob.arrayBuffer())) binary += String.fromCharCode(byte)
      return btoa(binary)
    })
    return Buffer.from(base64, 'base64')
  }

  /** How many colours the browser decodes from an image file: 1 is a blank export. */
  function colours(image: Buffer): Promise<number> {
    return page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes]))
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(bitmap, 0, 0)
      const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height)
      return new Set(new Uint32Array(data.buffer)).size
    }, image.toString('base64'))
  }

  const MAGIC = {
    PNG: (file: Buffer) => file.subarray(1, 4).toString() === 'PNG',
    WebP: (file: Buffer) => file.subarray(0, 4).toString() === 'RIFF' && file.subarray(8, 12).toString() === 'WEBP',
  }

  it.each(['PNG', 'WebP'] as const)(
    'zips a Compose and an HTML frame as real %s pictures',
    async (format) => {
      const compose = journeyFrames(1, (screen) => fixtureUrl(`neutralMountPage.html?screen=${screen}&sized`))[0]!
      const html =
        '<!doctype html><html><body style="margin:0;background:#fff"><div style="width:200px;height:200px;background:#c00"></div></body></html>'
      await showCanvasPage(page, [compose, { ...compose, id: 'web', name: 'Web', x: compose.x + 500, html }])
      await settled(page)
      await page.locator('button ::-p-text(Export)').click()
      await page.locator(`[role="dialog"] ::-p-text(${format})`).click()
      await page.locator('[role="dialog"] ::-p-text(Download ZIP)').click()
      await page.waitForFunction(() => (window as unknown as { downloads: string[] }).downloads.length === 1, {
        timeout: 90_000,
      })
      const zip = await JSZip.loadAsync(await downloaded())
      const files = Object.values(zip.files)
      expect(files.map((file) => file.name.split('.').at(-1))).toEqual(Array(2).fill(format.toLowerCase()))
      for (const file of files) {
        const image = await file.async('nodebuffer')
        expect(MAGIC[format](image), file.name).toBe(true)
        expect(await colours(image), file.name).toBeGreaterThan(1)
      }
    },
    120_000,
  )

  it('zips every frame of the page, waking each resting mount in turn', async () => {
    await show('boot=300&sized')
    await settled(page)
    await page.locator('button ::-p-text(Export)').click()
    await page.locator('[role="dialog"] ::-p-text(PNG)').click()
    await page.locator('[role="dialog"] ::-p-text(Download ZIP)').click()
    await page.waitForFunction(() => (window as unknown as { downloads: string[] }).downloads.length === 1, {
      timeout: 90_000,
    })
    expect(await page.evaluate(() => (window as unknown as { downloads: string[] }).downloads)).toEqual(['frames.zip'])
    /* a failure or a note keeps the dialog open: it closed, so all three drew live */
    await page.waitForSelector('[role="dialog"]', { hidden: true })
  }, 120_000)
})
