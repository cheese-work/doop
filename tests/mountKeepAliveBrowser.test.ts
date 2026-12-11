import { beforeEach, describe, expect, it } from 'vitest'
import type { ElementHandle, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import type { Frame } from '../shared/types'

interface Harness {
  seed: (frame: Frame) => void
  setHidden: (hidden: boolean) => void
  setMounted: (mounted: boolean) => void
  snapshotSize: (frameId: string, scale: number) => Promise<number | null>
}
type HarnessWindow = Window & { mountHarness: Harness; __mountNode?: Element | null; __loads?: number }

/* The real path: the app's own Stage frame stack in Chromium around a live iframe that speaks doop-mount/v1.
   Hiding a mount frame must keep the same iframe element and the same page (no reload, no shimmer). */
describe.skipIf(!findBrowserPath())('hidden mount frames stay alive', { timeout: 60_000 }, () => {
  const pages = pagePerTest()
  let page: Page

  const frame = (url: string): Frame => ({
    id: 'f',
    canvasId: 'c',
    name: 'Mounted',
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${url}"></head><body></body></html>`,
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'u',
  })

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1400, height: 900 })
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => typeof (window as unknown as HarnessWindow).mountHarness === 'object')
    await page.evaluate(
      (f) => (window as unknown as HarnessWindow).mountHarness.seed(f),
      frame(fixtureUrl('neutralMountPage.html')) as never,
    )
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLIFrameElement>('[data-testid="neutral-extension-mount"]')
      return !!(el?.contentWindow as (Window & { pageLoadId?: number }) | null)?.pageLoadId
    })
  })

  const iframe = async () =>
    (await page.$('[data-testid="neutral-extension-mount"]')) as ElementHandle<HTMLIFrameElement>
  const playbackLog = async () =>
    (await iframe()).evaluate((el) =>
      ((el.contentWindow as unknown as { playbackLog?: { paused?: boolean }[] }).playbackLog ?? []).map(
        (m) => m.paused,
      ),
    )
  const pageLoadId = async () =>
    (await iframe()).evaluate((el) => (el.contentWindow as unknown as { pageLoadId: number }).pageLoadId)

  it('toggling hidden keeps the same iframe element and page, pauses on hide and resumes on show', async () => {
    const before = await pageLoadId()
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="neutral-extension-mount"]')
      const w = window as unknown as HarnessWindow
      w.__mountNode = el
      w.__loads = 0
      el?.addEventListener('load', () => (w.__loads = (w.__loads ?? 0) + 1))
    })

    await page.evaluate(() => (window as unknown as HarnessWindow).mountHarness.setHidden(true))
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLIFrameElement>('[data-testid="neutral-extension-mount"]')
      const log = (el?.contentWindow as unknown as { playbackLog?: { paused?: boolean }[] })?.playbackLog ?? []
      return log.at(-1)?.paused === true
    })
    const hidden = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="neutral-extension-mount"]')!
      const wrapper = el.closest('[aria-hidden="true"]')
      return {
        same: el === (window as unknown as HarnessWindow).__mountNode,
        visibility: wrapper ? getComputedStyle(wrapper).visibility : null,
        opacity: wrapper ? getComputedStyle(wrapper).opacity : null,
        pointerEvents: wrapper ? getComputedStyle(wrapper).pointerEvents : null,
      }
    })
    expect(hidden).toEqual({ same: true, visibility: 'hidden', opacity: '0', pointerEvents: 'none' })

    /* Culling while hidden must not release a frame in the keep-alive pool. */
    await page.evaluate(() => (window as unknown as HarnessWindow).mountHarness.setMounted(false))
    expect(
      await page.evaluate(
        () =>
          document.querySelector('[data-testid="neutral-extension-mount"]') ===
          (window as unknown as HarnessWindow).__mountNode,
      ),
    ).toBe(true)
    await page.evaluate(() => (window as unknown as HarnessWindow).mountHarness.setMounted(true))
    await page.evaluate(() => (window as unknown as HarnessWindow).mountHarness.setHidden(false))
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLIFrameElement>('[data-testid="neutral-extension-mount"]')
      const log = (el?.contentWindow as unknown as { playbackLog?: { paused?: boolean }[] })?.playbackLog ?? []
      return log.at(-1)?.paused === false
    })
    const shown = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="neutral-extension-mount"]')!
      return {
        same: el === (window as unknown as HarnessWindow).__mountNode,
        loads: (window as unknown as HarnessWindow).__loads,
        count: document.querySelectorAll('[data-testid="neutral-extension-mount"]').length,
        visibility: getComputedStyle(el).visibility,
      }
    })
    expect(shown).toEqual({ same: true, loads: 0, count: 1, visibility: 'visible' })
    /* the very same page: it never reloaded */
    expect(await pageLoadId()).toBe(before)
    expect(await playbackLog()).toEqual([true, false])
  })

  it('takes a snapshot when hidden, and answers a snapshot request with real PNG bytes', async () => {
    await page.evaluate(() => (window as unknown as HarnessWindow).mountHarness.setHidden(true))
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLIFrameElement>('[data-testid="neutral-extension-mount"]')
      return ((el?.contentWindow as unknown as { captures?: number })?.captures ?? 0) >= 1
    })
    const size = await page.evaluate(() => (window as unknown as HarnessWindow).mountHarness.snapshotSize('f', 2))
    expect(size).toBeGreaterThan(50)
  })
})
