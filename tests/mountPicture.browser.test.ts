import { expect, it, describe } from 'vitest'
import sharp from 'sharp'
import { fixtureUrl, pagePerTest } from './browser'
import { findBrowserPath } from '../server/screenshot'
import { mountMarkerHtml } from '../shared/mountApps'

describe.skipIf(!findBrowserPath())('durable mount picture', () => {
  const pages = pagePerTest()
  it('shows a saved image without starting a live page on a fresh canvas visit', async () => {
    const png = await sharp({ create: { width: 390, height: 844, channels: 4, background: 'blue' } })
      .png()
      .toBuffer()
    const page = await pages.open()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    let pictures = 0
    let liveRequests = 0
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      if (request.url().includes('/api/frames/f/mount-picture')) {
        pictures++
        await request.respond({ status: 200, contentType: 'image/png', body: png })
      } else if (request.url().includes('/api/mounts/apps/saved/main/')) {
        if (request.isNavigationRequest()) liveRequests++
        await request.respond({ status: 404 })
      } else await request.continue()
    })
    await page.goto(fixtureUrl('mountPicture.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    await page.evaluate((html) => {
      const harness = (window as unknown as { mountHarness: { seed: (frame: unknown) => void } }).mountHarness
      harness.seed({
        id: 'f',
        canvasId: 'c',
        name: 'Saved',
        x: 0,
        y: 0,
        width: 390,
        height: 844,
        html,
        createdAt: 0,
        updatedAt: 0,
        updatedBy: 'u',
      })
    }, mountMarkerHtml('/api/mounts/apps/saved/main/?screen=Home'))
    await page
      .waitForFunction(() =>
        [...document.images].some((img) => img.src.startsWith('blob:') && img.complete && img.naturalWidth === 390),
      )
      .catch(async (e: unknown) => {
        throw new Error(
          JSON.stringify({
            error: String(e),
            errors,
            pictures,
            liveRequests,
            images: await page.evaluate(() => [...document.images].map((i) => ({ src: i.src, width: i.naturalWidth }))),
          }),
        )
      })
    expect(errors, JSON.stringify({ errors, pictures, liveRequests })).toEqual([])
    expect(await page.$('[data-testid="neutral-extension-mount"]')).toBeNull()
    expect(liveRequests).toBe(0)
  })
})
