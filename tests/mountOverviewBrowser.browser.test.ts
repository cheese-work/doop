import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest, inMount } from './browser'
import { prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { MAX_LIVE_MOUNTS } from '../src/lib/frameCulling'
import {
  clickMount,
  focus,
  journeyFrames,
  liveIframes,
  settled,
  surfaces,
  watch,
  type MountSource,
} from './mountOverview'

/* RC-290: a canvas of 25 mounted screens laid out as SA004's journey (411×826 phones, 711 px apart) opens fitted, at
   about 12%. There every screen must show its own picture, not a grey box, and zooming into one screen, out again and
   panning must never leave an on-screen frame blank or hold more live Compose pages than Chrome keeps GPU contexts for. */
describe.skipIf(!findBrowserPath())('RC-290 a journey of 25 mounted screens', () => {
  const pages = pagePerTest()
  let page: Page
  const fake: MountSource = (screen) => fixtureUrl(`neutralMountPage.html?screen=${screen}`)

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(20_000)
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(page)
  })

  it('shows every screen as a picture at the opening zoom of about 12%', async () => {
    await showCanvasPage(page, journeyFrames(25, fake))
    const zoom = (await page.evaluate(() => window.canvasPageHarness.viewport())).zoom
    expect(zoom).toBeLessThan(0.2)
    /* each screen boots once to have its picture taken; every one shows a picture or its live page in the end */
    await settled(page)
    const s = await surfaces(page)
    expect(s).toHaveLength(25)
    expect(s.filter((x) => x.state === 'blank').map((x) => x.id)).toEqual([])
    /* the pictures stand in for the pages: the overview keeps no more live pages than a focused view would */
    expect(await liveIframes(page)).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
  }, 60_000)

  it('keeps every on-screen frame painted through 14%, 50%, 100%, 4× and back, within the live-page cap', async () => {
    await showCanvasPage(page, journeyFrames(25, fake))
    const opening = await page.evaluate(() => window.canvasPageHarness.viewport())
    await settled(page)
    const steps: [string, () => Promise<void>][] = [
      ['14%', () => focus(page, 'Home', 0.14)],
      ['50%', () => focus(page, 'Home', 0.5)],
      ['100%', () => focus(page, 'Home', 1)],
      ['400%', () => focus(page, 'Home', 4)],
      [
        'back to the opening zoom',
        () => page.evaluate((v) => window.canvasPageHarness.setViewport(v.x, v.y, v.zoom), opening),
      ],
    ]
    for (const [name, step] of steps) {
      await step()
      const seen = await watch(page, 2_500)
      expect(seen.blankIds, `blank frames at ${name}`).toEqual([])
      expect(seen.maxIframes, `live pages at ${name}`).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
    }
    /* RC-301: at rest it is a picture; the screen the person clicks is live */
    await focus(page, 'Home', 0.5)
    await clickMount(page, 'Home')
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-mount-surface="Home"]')
      return !!el?.querySelector('iframe') && window.canvasPageHarness.readyMounts().includes('Home')
    })
  }, 90_000)

  /* ReviewMan CHANGES on RC-290 @ d99ad051: each P1 below failed on that head */
  it('zoomed straight to 50% before any picture, every frame on screen ends live or as a picture', async () => {
    await showCanvasPage(page, journeyFrames(25, fake))
    await focus(page, 'Home', 0.5)
    const [ms, seen] = await Promise.all([settled(page, 45_000, ['live', 'picture']), watch(page, 6_000)])
    expect(ms).toBeLessThan(45_000)
    expect(seen.maxIframes).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
  }, 60_000)

  it('gives no picture slot to hidden frames, so the frames on screen still get theirs', async () => {
    /* the two frames nearest the centre of the fitted journey */
    const hidden = new Set(['NoFreeConnections', 'ServerListAll'])
    await showCanvasPage(
      page,
      journeyFrames(25, fake).map((f) => (hidden.has(f.id) ? { ...f, hidden: true } : f)),
    )
    await settled(page)
    expect((await surfaces(page)).map((x) => x.id)).not.toContain('NoFreeConnections')
  }, 60_000)

  it('a page that never gives a picture frees its slot and says so, and the queue moves on', async () => {
    await showCanvasPage(
      page,
      journeyFrames(4, (screen) => fixtureUrl(`neutralMountPage.html?screen=${screen}&nosnap=1`)),
    )
    const [ms, seen] = await Promise.all([settled(page, 80_000, ['missing']), watch(page, 3_000)])
    expect(ms).toBeLessThan(80_000)
    expect(seen.maxIframes).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
  }, 100_000)

  it('a lost capture whose frame is culled before its retry is asked again, not marked missing', async () => {
    /* ReviewMan P2 on RC-290 @ afe031e3: the retry ran with no page and marked the frame "Preview did not load" */
    const frames = journeyFrames(4, (screen) =>
      fixtureUrl(`neutralMountPage.html?screen=${screen}${screen === 'Home' ? '&dropsnap=1' : ''}`),
    )
    await showCanvasPage(page, frames)
    const opening = await page.evaluate(() => window.canvasPageHarness.viewport())
    /* the lost capture has gone out: move the camera far away so every frame is culled before its retry */
    const dropped = () =>
      inMount(page, '[data-mount-surface="Home"] iframe', () =>
        (window as unknown as { fixtureStore: Storage }).fixtureStore.getItem('dropsnap:Home'),
      )
    await expect.poll(dropped, { timeout: 30_000 }).toBe('1')
    await page.evaluate(() => window.canvasPageHarness.setViewport(-1e6, -1e6, 0.12))
    await new Promise((r) => setTimeout(r, 10_000))
    await page.evaluate((v) => window.canvasPageHarness.setViewport(v.x, v.y, v.zoom), opening)
    await settled(page, 30_000)
    expect((await surfaces(page)).filter((x) => x.state !== 'picture').map((x) => x.id)).toEqual([])
  }, 60_000)

  it('a live page culling keeps just off the stage stops drawing until it is back, and the one in view plays', async () => {
    /* Cheese on RC-290: no regression while panning or zooming. Base released such a page; it must not cost frames. */
    await showCanvasPage(
      page,
      journeyFrames(5, (screen) => fixtureUrl(`neutralMountPage.html?screen=${screen}&caps=playback`)),
    )
    const playback = (screen: string) =>
      page
        .frames()
        .find((f) => f.url().includes(`screen=${screen}&`))
        ?.evaluate(() => (window as { lastPlayback?: { paused?: boolean } }).lastPlayback?.paused ?? null) ?? null
    const until = async (screen: string, paused: boolean | null) => {
      const t = Date.now()
      while (Date.now() - t < 10_000 && (await playback(screen)) !== paused)
        await new Promise((r) => setTimeout(r, 100))
      expect(await playback(screen), screen).toBe(paused)
    }
    /* RC-301: the page kept beside the focused one is the one focused before it */
    await settled(page)
    await focus(page, 'Home', 0.5)
    await clickMount(page, 'HomeConnecting')
    await page.waitForFunction(() => window.canvasPageHarness.readyMounts().includes('HomeConnecting'))
    await clickMount(page, 'Home')
    await focus(page, 'Home', 4)
    await until('HomeConnecting', true)
    expect(await playback('Home')).toBeNull()
    await focus(page, 'Home', 0.5)
    await until('HomeConnecting', false)
    /* ReviewMan P1 @ 9026f6d0: a pause the person makes while culling has the page paused stays when it is back */
    await focus(page, 'Home', 4)
    await until('HomeConnecting', true)
    await page.evaluate(() => window.canvasPageHarness.setPlayback('HomeConnecting', true))
    await focus(page, 'Home', 0.5)
    await new Promise((r) => setTimeout(r, 1_500))
    expect(await playback('HomeConnecting')).toBe(true)
    expect(await page.evaluate(() => window.canvasPageHarness.readyMounts().includes('HomeConnecting'))).toBe(true)
  }, 60_000)

  it('select-all at the opening zoom keeps the live pages within the cap', async () => {
    await showCanvasPage(page, journeyFrames(25, fake))
    await settled(page)
    await page.click('.stage', { offset: { x: 5, y: 5 } })
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.down(mod)
    await page.keyboard.press('KeyA')
    await page.keyboard.up(mod)
    await page.waitForFunction(() => window.canvasPageHarness.selectedFrameIds().length === 25)
    const seen = await watch(page, 3_000)
    expect(seen.maxIframes).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
    expect(seen.blankIds).toEqual([])
  }, 90_000)
})
