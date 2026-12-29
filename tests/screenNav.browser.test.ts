import type { Page } from 'puppeteer-core'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { mountMarkerHtml } from '../shared/mountApps'
import { pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

const previewSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844"><rect width="390" height="844" fill="#dbe7ff"/><rect x="32" y="140" width="326" height="330" rx="28" fill="#7697c5"/><rect x="54" y="520" width="282" height="62" rx="27" fill="#284e87"/></svg>'

const screen = (id: string, name: string, x: number, links: string[] = []) => ({
  ...canvasFrame({ id, name, x, y: 0, width: 390, height: 844 }),
  html: `<body style="background:#dbe7ff;color:#10264a"><h1>${name}</h1><script type="application/json" data-doop-nav>${JSON.stringify({ group: 'Browse and create', links: links.map((to) => ({ to, main: true })) })}</script></body>`,
})
const frames = [
  screen('home', 'H01 · Home', 0, ['ready', 'empty', 'other', 'hidden']),
  screen('empty', 'F01 · Face swap, empty', 480),
  screen('ready', 'F03 · Face swap, ready', 960, ['home']),
  screen('other', 'V01 · Text to Video', 1440),
  { ...screen('hidden', 'Hidden', 1920), hidden: true },
  ...Array.from({ length: 16 }, (_, i) => screen(`extra${i}`, `Screen ${i + 1}`, 2400 + i * 480)),
]

const fitFrames = [
  screen('home', 'H01 · Home', 0, ['ready']),
  screen('empty', 'F01 · Face swap, empty', 480),
  screen('ready', 'F03 · Face swap, ready', 960, ['home', 'empty']),
]

async function take(page: Page, name: string) {
  if (process.env.SCREEN_STACK_SHOT) await page.screenshot({ path: `${process.env.SCREEN_STACK_SHOT}-${name}.png` })
}

async function openReadyFromEmpty(page: Page, width: number) {
  await page.setViewport({ width, height: 900 })
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  await page.evaluateOnNewDocument(() => localStorage.setItem('doop:onboarding', '{"dismissed":true}'))
  await prepareCanvasPage(page)
  await showCanvasPage(page, fitFrames)
  const stack = page.locator('[data-nav-stack="Face swap"]')
  await stack.click()
  await stack.click()
  await page.locator('[data-nav-variant="empty"]').click()
  await page.waitForSelector('[data-nav-fit="empty"]')
  await page.keyboard.press('PageDown')
  await page.waitForSelector('[data-nav-fit="ready"]')
}

describe.skipIf(!findBrowserPath())('screen stacks', () => {
  const pages = pagePerTest()

  it('uses a full mount picture in the fit view and the small picture in the variant grid', async () => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 2 })
    const png = await sharp(Buffer.from(previewSvg)).resize(780).png().toBuffer()
    const webp = await sharp(png).resize(390).webp().toBuffer()
    const mount = '/api/mounts/apps/screen-nav/main/'
    const hash = 'a'.repeat(64)
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path === mount + 'meta.json')
        void request.respond({
          contentType: 'application/json',
          body: JSON.stringify({ buildId: 'b1', snapshotPreviews: { Ready: hash } }),
        })
      if (path === mount + 'snapshots/' + hash + '.webp')
        void request.respond({ contentType: 'image/webp', body: webp })
      if (path === mount + 'snapshots/Ready.png') void request.respond({ contentType: 'image/png', body: png })
    })
    await prepareCanvasPage(page)
    await showCanvasPage(
      page,
      fitFrames.map((frame) =>
        frame.id === 'ready' ? { ...frame, html: mountMarkerHtml(mount + '?screen=Ready') + frame.html } : frame,
      ),
    )
    await page.locator('[data-nav-stack="Face swap"]').click()
    await page.locator('[data-nav-stack="Face swap"]').click()
    const variant = '[data-nav-variant="ready"]'
    const picture = (selector: string) =>
      page.$eval(selector, (image) => (image instanceof HTMLImageElement ? image.naturalWidth : 0))
    await expect.poll(() => picture(variant + ' img')).toBe(390)
    await page.locator(variant).click()
    await page.waitForSelector('[data-nav-fit="ready"]')
    await expect.poll(() => picture('[data-nav-fit] img'), { timeout: 2000 }).toBe(780)
  })
  for (const width of [1440, 390]) {
    it(`follows a branch back to the variant that opened fit at ${width}px`, async () => {
      const page = await pages.open()
      await openReadyFromEmpty(page, width)
      await page.locator('[data-nav-branch="empty"]').click()
      await page.waitForSelector('[data-nav-fit="empty"]', { timeout: 3000 })
      expect(await page.$eval('[data-nav-reel]', (node) => node.scrollTop)).toBe(0)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-nav-fit="ready"]')
    })

    it(`keeps the fit variant and focus when a frame changes at ${width}px`, async () => {
      const page = await pages.open()
      await openReadyFromEmpty(page, width)
      await page.focus('[data-nav-prototype]')
      const top = await page.$eval('[data-nav-reel]', (node) => node.scrollTop)
      await page.evaluate(() => window.canvasPageHarness.patchFrame('ready', { name: 'F03 · Face swap, reviewed' }))
      await page.waitForFunction(
        () => document.querySelector('[data-nav-fit] h3')?.textContent?.includes('Face swap, reviewed'),
        { timeout: 3000 },
      )
      expect(await page.$eval('[data-nav-fit]', (node) => node.getAttribute('data-nav-fit'))).toBe('ready')
      expect(await page.$eval('[data-nav-reel]', (node) => node.scrollTop)).toBe(top)
      expect(await page.$eval(':focus', (node) => node.hasAttribute('data-nav-prototype'))).toBe(true)
    })

    it(`fits a variant and steps through its branches at ${width}px`, async () => {
      const page = await pages.open()
      await page.setViewport({ width, height: 900 })
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
      await page.evaluateOnNewDocument(() => localStorage.setItem('doop:onboarding', '{"dismissed":true}'))
      const png = await sharp(Buffer.from(previewSvg)).png().toBuffer()
      page.on('request', (request) => {
        const path = new URL(request.url()).pathname
        if (path === '/api/frames/ready/mount-picture') void request.respond({ contentType: 'image/png', body: png })
        if (path === '/i/ready.jpg') void request.respond({ status: 422 })
        if (/^\/i\/(empty|home)\.jpg$/.test(path))
          void request.respond({ contentType: 'image/svg+xml', body: previewSvg })
      })
      await prepareCanvasPage(page)
      await showCanvasPage(
        page,
        fitFrames.map((frame) =>
          frame.id === 'ready'
            ? {
                ...frame,
                html: mountMarkerHtml('/api/mounts/apps/sample/main/?screen=Ready').replace(
                  '<body></body>',
                  frame.html,
                ),
              }
            : frame,
        ),
      )
      const stack = page.locator('[data-nav-stack="Face swap"]')
      await stack.click()
      await stack.click()
      await page.locator('[data-nav-variant="empty"]').click()
      await page.waitForSelector('[data-nav-fit="empty"]', { timeout: 3000 })
      expect(await page.$eval('[data-nav-prototype]', (link) => link.getAttribute('href'))).toBe(
        '/c/c/proto?frame=empty&flow=1',
      )
      const reel = '[data-nav-reel]'
      const point = await page.$eval(reel, (node) => {
        const box = node.getBoundingClientRect()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2, height: box.height }
      })
      await page.mouse.move(point.x, point.y)
      await page.mouse.wheel({ deltaY: point.height })
      await page.waitForSelector('[data-nav-fit="ready"]')
      await page.waitForFunction(() =>
        [...document.querySelectorAll<HTMLImageElement>('[data-nav-fit] img')].some(
          (image) => image.src.startsWith('blob:') && image.naturalWidth > 0,
        ),
      )
      await take(page, `fit-${width}`)
      await page.locator('[data-nav-branch="home"]').click()
      await page.waitForSelector('[data-nav-fit="home"]')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-nav-fit="ready"]')
      await page.keyboard.press('PageUp')
      await page.waitForSelector('[data-nav-fit="empty"]')
      expect(
        await page.$eval('[data-nav-prototype]', (link) => link.getBoundingClientRect().height),
      ).toBeGreaterThanOrEqual(44)
      await page.keyboard.press('Escape')
      expect(await page.$eval(':focus', (node) => node.getAttribute('data-nav-variant'))).toBe('empty')
    })

    it(`reveals the linked frame at ${width}px`, async () => {
      const page = await pages.open()
      await page.setViewport({ width, height: 900 })
      await prepareCanvasPage(page)
      await showCanvasPage(page, frames, '?frame=ready')
      await page.waitForFunction(() => window.canvasPageHarness.selectedFrameId() === 'ready')
      expect(await page.$('[data-screen-nav]')).toBeNull()
      expect(await page.$('[data-frame-selection]')).not.toBeNull()
      await page.locator('::-p-aria([name="Screen flow"][role="button"])').click()
      await page.waitForSelector('[data-screen-nav]')
      expect(await page.evaluate(() => window.canvasPageHarness.selectedFrameId())).toBeNull()
    })

    it(`reveals the linked canvas comment at ${width}px`, async () => {
      const page = await pages.open()
      await page.setViewport({ width, height: 900 })
      await prepareCanvasPage(page, { '/api/canvases/c/people': [] })
      await showCanvasPage(page, frames, '?comment=note', {}, [
        {
          id: 'note',
          canvasId: 'c',
          pageId: 'c:page1',
          x: 350,
          y: 250,
          text: 'Pinned feedback',
          from: 'Tester',
          snippet: '',
          at: 1,
        },
      ])
      await page.waitForSelector('[data-comment-thread-anchor]')
      expect(await page.$('[data-screen-nav]')).toBeNull()
      expect(await page.evaluate(() => window.canvasPageHarness.selectedFrameId())).toBeNull()
    })

    it(`yields to a Layers selection at ${width}px`, async () => {
      const page = await pages.open()
      await page.setViewport({ width, height: 900 })
      await prepareCanvasPage(page)
      await showCanvasPage(page, frames)
      await page.waitForSelector('[data-screen-nav]')
      if (width === 390) {
        await page.locator('[aria-label="Canvas actions"]').click()
        await page.locator('::-p-aria([name="Layers"][role="button"])').click()
      }
      await page.locator('[data-row-key="ready"]').click()
      await page.waitForFunction(() => window.canvasPageHarness.selectedFrameId() === 'ready')
      expect(await page.$('[data-screen-nav]')).toBeNull()
    })

    it(`pulls destination stacks and expands variants without moving frames at ${width}px`, async () => {
      const page = await pages.open()
      await page.setViewport({ width, height: 900 })
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
      page.on('request', (request) => {
        if (!new URL(request.url()).pathname.startsWith('/i/')) return
        void request.respond({
          contentType: 'image/svg+xml',
          body: previewSvg,
        })
      })
      await prepareCanvasPage(page, { '/api/canvases/c/people': [], '/api/canvases/c/skills': { skills: [] } })
      await showCanvasPage(page, frames)
      const saved = await page.evaluate(() => window.canvasPageHarness.frames())
      await page.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>('[data-nav-stack] img')
        return image?.complete && image.naturalWidth > 0
      })
      await take(page, `opening-${width}`)
      expect(await page.$$('[data-nav-main], [data-nav-chip]')).toHaveLength(0)
      const overlaps = await page.$$eval('[data-nav-stack]', (nodes) => {
        const rects = nodes.map((node) => node.getBoundingClientRect())
        return rects.some((a, index) =>
          rects
            .slice(index + 1)
            .some((b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top),
        )
      })
      expect(overlaps).toBe(false)
      const stacks = '[data-nav-stack]'
      const ordered = () => page.$$eval(stacks, (nodes) => nodes.map((node) => node.getAttribute('data-nav-stack')))
      expect(await ordered()).toEqual([
        'Home',
        'Face swap',
        'Text to Video',
        ...Array.from({ length: 16 }, (_, i) => `Screen ${i + 1}`),
      ])

      await page.focus('[data-nav-stack="Face swap"]')
      await page.keyboard.press('Enter')
      expect((await ordered()).slice(0, 3)).toEqual(['Face swap', 'Home', 'Text to Video'])
      await take(page, `pulled-${width}`)
      await page.keyboard.press('Enter')
      const variants = '[data-nav-variant]'
      expect(await page.$$eval(variants, (nodes) => nodes.map((node) => node.textContent))).toEqual(['empty', 'ready'])
      expect(await page.$eval('[data-nav-variants]', (node) => getComputedStyle(node).animationName)).toBe('none')
      await take(page, `expanded-${width}`)
      await page.keyboard.press('Escape')
      expect(await page.$eval(':focus', (node) => node.getAttribute('data-nav-stack'))).toBe('Face swap')
      await page.focus('::-p-aria([name="Back"][role="button"])')
      await page.keyboard.press('Enter')
      expect((await ordered()).slice(0, 2)).toEqual(['Home', 'Face swap'])
      expect(await page.$eval(':focus', (node) => node.getAttribute('data-nav-stack'))).toBe('Face swap')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await page.focus('[data-nav-overview]')
      await page.keyboard.press('Enter')
      expect((await ordered()).slice(0, 2)).toEqual(['Home', 'Face swap'])
      expect(await page.$eval(':focus', (node) => node.getAttribute('data-nav-stack'))).toBe('Face swap')
      expect(await page.evaluate(() => window.canvasPageHarness.frames())).toEqual(saved)
    })
  }
})
