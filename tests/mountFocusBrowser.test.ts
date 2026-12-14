import { beforeEach, describe, expect, it } from 'vitest'
import type { ElementHandle, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

/* CHE-12503 Option A: choosing a frame in Layers, or double-clicking its header, glides the camera to it at
   about 78% of the open height; a single click on the canvas selects without moving the camera. */
describe.skipIf(!findBrowserPath())('Option A pan/zoom focus', () => {
  const pages = pagePerTest()
  let page: Page
  const A = canvasFrame({ id: 'a', name: 'Alpha', x: 0, y: 0, width: 412, height: 800 })
  const B = canvasFrame({ id: 'b', name: 'Bravo', x: 3000, y: 200, width: 412, height: 800 })

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1600, height: 1000 })
    await prepareCanvasPage(page)
    await page.goto(fixtureUrl('canvasPage.html'))
    await page.evaluate(() => localStorage.removeItem('doop:panel-layout'))
    await showCanvasPage(page, [A, B])
    await settle()
  })

  const settle = () => new Promise((r) => setTimeout(r, 900))
  const surfaceOf = (index: number) =>
    page.evaluate((i) => {
      const r = document.querySelectorAll('[data-frame-surface]')[i]!.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, width: r.width }
    }, index)
  const stageHeight = () => page.$eval('.stage', (el) => el.getBoundingClientRect().height)
  const titleOf = (name: string) =>
    page.evaluateHandle(
      (n) =>
        Array.from(document.querySelectorAll('[data-frame-title]')).find((el) =>
          el.textContent?.includes(n),
        ) as Element,
      name,
    )

  it('a single click on a frame header selects it without moving the camera', async () => {
    const before = await surfaceOf(1)
    const title = (await titleOf('Bravo')).asElement() as ElementHandle<Element>
    await title.click()
    await settle()
    const after = await surfaceOf(1)
    expect(after).toEqual(before)
  })

  it('a Layers click on a frame row focuses it at ~78% of the open height, centred', async () => {
    const before = await surfaceOf(1)
    await page.click('[data-row-key="b"]')
    await settle()
    const after = await surfaceOf(1)
    const stage = await stageHeight()
    expect(after.height).toBeGreaterThan(before.height * 1.5)
    expect(after.height / stage).toBeLessThanOrEqual(0.78 + 0.01)
    expect(after.height / stage).toBeGreaterThan(0.55)
    /* on screen and centred in the stage vertically */
    expect(after.top).toBeGreaterThan(0)
    expect(after.bottom).toBeLessThan(stage + 44)
    expect(Math.abs((after.top + after.bottom) / 2 - (stage + 44) / 2)).toBeLessThan(60)
  })

  it('a double-click on the frame header focuses the frame', async () => {
    const before = await surfaceOf(0)
    const title = (await titleOf('Alpha')).asElement() as ElementHandle<Element>
    await title.click({ count: 2 })
    await settle()
    const after = await surfaceOf(0)
    const stage = await stageHeight()
    expect(after.height).toBeGreaterThan(before.height * 1.5)
    expect(after.height / stage).toBeLessThanOrEqual(0.78 + 0.01)
    expect(after.height / stage).toBeGreaterThan(0.55)
  })

  it('a single click on the canvas surface keeps the camera put', async () => {
    const before = await surfaceOf(0)
    await page.mouse.click(before.left + 20, before.top + 20)
    await settle()
    expect(await surfaceOf(0)).toEqual(before)
  })
})
