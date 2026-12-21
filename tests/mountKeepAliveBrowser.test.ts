import { beforeEach, describe, expect, it } from 'vitest'
import type { ElementHandle, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { MAX_LIVE_MOUNTS, MAX_MOUNT_IFRAMES } from '../src/lib/frameCulling'
import type { Frame } from '../shared/types'

interface Harness {
  seed: (frame: Frame) => void
  seedPages: (a: Frame, b: Frame) => void
  setPage: (id: string) => void
  seedMany: (frames: Frame[]) => void
  seedTwoPages: (p1: Frame[], p2: Frame[]) => void
  readyIds: () => string[]
  setHidden: (hidden: boolean) => void
  setMounted: (mounted: boolean) => void
  snapshotSize: (frameId: string, scale: number) => Promise<number | null>
}
type HarnessWindow = Window & {
  __boot?: { firstReadyMs: number | null; framesAtFirstReady: number | null; readyMs: number[] }
  mountHarness: Harness
  __mountNode?: Element | null
  __loads?: number
}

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
  it('switching Page 1 -> Page 2 -> Page 1 keeps the very same iframe: no reload, no new mount:ready', async () => {
    const plain: Frame = { ...frame(''), id: 'g', name: 'Plain', html: '<div>plain</div>' }
    await page.evaluate(
      (a, b) => (window as unknown as HarnessWindow).mountHarness.seedPages(a, b),
      frame(fixtureUrl('neutralMountPage.html')) as never,
      plain as never,
    )
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLIFrameElement>('[data-testid="neutral-extension-mount"]')
      return !!(el?.contentWindow as (Window & { pageLoadId?: number }) | null)?.pageLoadId
    })
    const before = await pageLoadId()
    await page.evaluate(() => {
      const w = window as unknown as HarnessWindow
      const el = document.querySelector('[data-testid="neutral-extension-mount"]')
      w.__mountNode = el
      w.__loads = 0
      el?.addEventListener('load', () => (w.__loads = (w.__loads ?? 0) + 1))
    })

    await page.evaluate(() => (window as unknown as HarnessWindow).mountHarness.setPage('p2'))
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLIFrameElement>('[data-testid="neutral-extension-mount"]')
      const log = (el?.contentWindow as unknown as { playbackLog?: { paused?: boolean }[] })?.playbackLog ?? []
      return log.at(-1)?.paused === true
    })
    const away = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="neutral-extension-mount"]')!
      const wrapper = el.closest('[aria-hidden="true"]')
      return {
        same: el === (window as unknown as HarnessWindow).__mountNode,
        hidden: wrapper ? getComputedStyle(wrapper).visibility : null,
      }
    })
    expect(away).toEqual({ same: true, hidden: 'hidden' })

    /* the way back: same element in the same rAF, resumed, within 100 ms */
    const back = await page.evaluate(
      () =>
        new Promise<{ ms: number; same: boolean; visibility: string }>((resolve) => {
          const t0 = performance.now()
          ;(window as unknown as HarnessWindow).mountHarness.setPage('p1')
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const el = document.querySelector('[data-testid="neutral-extension-mount"]')!
              resolve({
                ms: performance.now() - t0,
                same: el === (window as unknown as HarnessWindow).__mountNode,
                visibility: getComputedStyle(el).visibility,
              })
            }),
          )
        }),
    )
    expect(back.same).toBe(true)
    expect(back.visibility).toBe('visible')
    expect(back.ms).toBeLessThan(100)
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLIFrameElement>('[data-testid="neutral-extension-mount"]')
      const log = (el?.contentWindow as unknown as { playbackLog?: { paused?: boolean }[] })?.playbackLog ?? []
      return log.at(-1)?.paused === false
    })
    expect(await page.evaluate(() => (window as unknown as HarnessWindow).__loads)).toBe(0)
    /* the very same page: it never booted again, so it never said mount:ready again */
    expect(await pageLoadId()).toBe(before)
    expect(await page.evaluate(() => document.querySelectorAll('[data-testid="neutral-extension-mount"]').length)).toBe(
      1,
    )
  })
  it('boots eight mounts one after another: the first is ready in under 5 s with no sibling started yet', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      ...frame(fixtureUrl('neutralMountPage.html')),
      id: `m${i}`,
      x: i * 420,
    }))
    /* a cold page: no mount has been ready yet, so the queue opens one slot only */
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => typeof (window as unknown as HarnessWindow).mountHarness === 'object')
    await page.evaluate((fs) => (window as unknown as HarnessWindow).mountHarness.seedMany(fs), many as never)
    await page.waitForFunction(() => ((window as unknown as HarnessWindow).__boot?.readyMs.length ?? 0) === 8, {
      timeout: 30_000,
    })
    const boot = await page.evaluate(() => (window as unknown as HarnessWindow).__boot!)
    expect(boot.firstReadyMs).toBeLessThan(5000)
    /* the others waited for a slot: only the first frame's iframe existed when it said ready */
    expect(boot.framesAtFirstReady).toBe(1)
    /* RC-290: this fixture does no culling, so the live-slot budget alone bounds the pages kept at once */
    const live = await page.evaluate(() => document.querySelectorAll('[data-testid="neutral-extension-mount"]').length)
    expect(live).toBeGreaterThanOrEqual(MAX_LIVE_MOUNTS + 1)
    expect(live).toBeLessThanOrEqual(MAX_MOUNT_IFRAMES)
  })
  it('switching to a page of mounts boots its visible frames within 3 s although the old page never said ready', async () => {
    /* page 1: three mounts that never say ready (apps that crashed while booting): one holds the only boot slot, two queue.
       Their ids sort between page 2's (s1 < s1a < s2), so the creation order of the two pages is interleaved */
    const stuck = ['s1a', 's3a', 's5a'].map((id, i): Frame => ({
      ...frame(fixtureUrl('neutralMountPage.html') + '?neverReady=1'),
      id,
      x: i * 420,
    }))
    const showcase = Array.from({ length: 8 }, (_, i) => ({
      ...frame(fixtureUrl('neutralMountPage.html')),
      id: `s${i}`,
      x: i * 420,
    }))
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => typeof (window as unknown as HarnessWindow).mountHarness === 'object')
    await page.evaluate(
      (a, b) => (window as unknown as HarnessWindow).mountHarness.seedTwoPages(a, b),
      stuck as never,
      showcase as never,
    )
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    await page.evaluate(() => (window as unknown as HarnessWindow).mountHarness.setPage('p2'))
    /* one window of 3 s from the switch, for as many as hold a live slot (RC-290: the cap plus the selection) */
    await page.waitForFunction(
      (n) => (window as unknown as HarnessWindow).mountHarness.readyIds().filter((id) => /^s\d$/.test(id)).length >= n,
      { timeout: 3000 },
      MAX_LIVE_MOUNTS + 1,
    )
  })
})
