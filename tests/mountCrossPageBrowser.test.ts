import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import type { Frame } from '../shared/types'

interface Harness {
  seedPages: (frames: Frame[], pages: { id: string; name: string }[]) => void
  setPage: (id: string) => void
}
type HarnessWindow = Window & {
  mountHarness: Harness
  readyCounts: Record<string, number>
  __nodes?: Record<string, Element | null>
  __loads?: Record<string, number>
}

/* The real path: the app's own FrameStack in Chromium, two pages of live mounts. Leaving a page and coming
   back must keep each mount's iframe element and page: no reload, no second mount:ready, and it is
   visible again at once. */
describe.skipIf(!findBrowserPath())('mounts keep alive across pages', { timeout: 60_000 }, () => {
  const pages = pagePerTest()
  let page: Page

  const frame = (id: string, pageId: string, url: string, createdAt: number): Frame => ({
    id,
    canvasId: 'c',
    name: id,
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${url}"></head><body></body></html>`,
    createdAt,
    updatedAt: 0,
    updatedBy: 'u',
    pageId,
  })
  const iframeOf = (id: string) => `[data-mount-frame="${id}"]`

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1400, height: 900 })
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => typeof (window as unknown as HarnessWindow).mountHarness === 'object')
    const url = fixtureUrl('neutralMountPage.html')
    await page.evaluate(
      (frames, pageList) => (window as unknown as HarnessWindow).mountHarness.seedPages(frames, pageList),
      [frame('a', 'p1', url, 1), frame('b', 'p2', url, 2)] as never,
      [
        { id: 'p1', name: 'Page 1' },
        { id: 'p2', name: 'Page 2' },
      ] as never,
    )
    await page.waitForFunction(() => (window as unknown as HarnessWindow).readyCounts.a === 1)
  })

  it('returns to a visited page with the same iframe, no reload, no second mount:ready, in under 100ms', async () => {
    await page.evaluate((sel) => {
      const w = window as unknown as HarnessWindow
      const el = document.querySelector(sel)
      w.__nodes = { a: el }
      w.__loads = { a: 0 }
      el?.addEventListener('load', () => (w.__loads!.a = (w.__loads!.a ?? 0) + 1))
    }, iframeOf('a'))

    /* page 2: its mount boots; page 1's stays in the DOM, hidden */
    await page.evaluate(() => (window as unknown as HarnessWindow).mountHarness.setPage('p2'))
    await page.waitForFunction(() => (window as unknown as HarnessWindow).readyCounts.b === 1)
    const away = await page.evaluate((sel) => {
      const el = document.querySelector(sel)!
      const hidden = el.closest('[aria-hidden="true"]')
      return {
        same: el === (window as unknown as HarnessWindow).__nodes!.a,
        hiddenWrapper: !!hidden,
        visibility: hidden ? getComputedStyle(hidden).visibility : null,
        pointerEvents: hidden ? getComputedStyle(hidden).pointerEvents : null,
      }
    }, iframeOf('a'))
    expect(away).toEqual({ same: true, hiddenWrapper: true, visibility: 'hidden', pointerEvents: 'none' })

    /* and back: measure from the page switch to the frame being visible again */
    const returnMs = await page.evaluate(async (sel) => {
      const t0 = performance.now()
      ;(window as unknown as HarnessWindow).mountHarness.setPage('p1')
      for (;;) {
        const el = document.querySelector(sel)
        const wrapper = el?.closest('.group')
        if (wrapper && getComputedStyle(wrapper).visibility === 'visible') return performance.now() - t0
        await new Promise((r) => requestAnimationFrame(r))
        if (performance.now() - t0 > 5000) return -1
      }
    }, iframeOf('a'))
    expect(returnMs).toBeGreaterThanOrEqual(0)
    expect(returnMs).toBeLessThan(100)

    const back = await page.evaluate((sel) => {
      const w = window as unknown as HarnessWindow
      return {
        same: document.querySelector(sel) === w.__nodes!.a,
        loads: w.__loads!.a,
        readyA: w.readyCounts.a,
        readyB: w.readyCounts.b,
        count: document.querySelectorAll('[data-testid="neutral-extension-mount"]').length,
      }
    }, iframeOf('a'))
    expect(back).toEqual({ same: true, loads: 0, readyA: 1, readyB: 1, count: 2 })
  })

  it('does not boot a mount on a page that was never visited', async () => {
    expect(await page.$(iframeOf('b'))).toBeNull()
  })
})
