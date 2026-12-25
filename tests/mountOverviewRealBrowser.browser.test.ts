import { appendFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { clientGpuLauncher } from './clientGpu'
import type { MountNode } from '../src/lib/neutralMountBridge'
import { MAX_LIVE_MOUNTS } from '../src/lib/frameCulling'
import { prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { clickMount, focus, journeyFrames, settled, surfaces, watch } from './mountOverview'

/* RC-290 on the real SA004 Compose build: `DOOP_RC290_MOUNT_UPSTREAM` is an erus `serve.mjs` with SA004 published as
   `sa004/<DOOP_RC290_MOUNT_BRANCH>`. Skipped without both, as in CI. */
const UPSTREAM = process.env.DOOP_RC290_MOUNT_UPSTREAM?.trim()
const BRANCH = process.env.DOOP_RC290_MOUNT_BRANCH?.trim()
const EDITS_APP = process.env.DOOP_RC290_EDITS_APP?.trim()

const percentile = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]!

describe.skipIf(!UPSTREAM || !BRANCH || !findBrowserPath())('RC-290 real SA004 Compose journey', () => {
  const pages = pagePerTest({ launch: clientGpuLauncher() })

  /* DOOP_RC290_EDITS_APP names an app of the same branch with a Checkout screen, which stands in Home's place: no SA004
     screen declares an editable property yet */
  it.skipIf(!EDITS_APP)(
    'an edit previewed on a real screen is drawn again after its page was closed (RC-301)',
    async () => {
      const page: Page = await pages.open()
      page.setDefaultTimeout(60_000)
      await page.setViewport({ width: 1440, height: 900 })
      await prepareCanvasPage(page, {}, {}, UPSTREAM)
      await showCanvasPage(
        page,
        journeyFrames(
          5,
          (s) =>
            `/api/mounts/apps/${s === 'Home' ? EDITS_APP : 'sa004'}/${BRANCH}/?screen=${s === 'Home' ? 'Checkout' : `Sa004${s}`}`,
        ),
      )
      await settled(page, 120_000)
      const open = async (id: string) => {
        /* in the middle first: the inspector covers the neighbours */
        await focus(page, id, 0.5)
        await clickMount(page, id)
        await page.waitForFunction(
          (id) =>
            window.canvasPageHarness.readyMounts().includes(id) && !!window.canvasPageHarness.mountNodes(id).length,
          {},
          id,
        )
      }
      /* the first colour the screen lets the host edit: what the open page says it is now */
      const colour = () =>
        page.evaluate(() => {
          const walk = (nodes: MountNode[]): MountNode[] => nodes.flatMap((n) => [n, ...walk(n.children)])
          for (const n of walk(window.canvasPageHarness.mountNodes('Home')))
            for (const [key, p] of Object.entries(n.props))
              if (p.kind === 'color' && p.editable && n.ownership === 'LOCAL') return { id: n.id, key, value: p.value }
          return null
        })
      const shot = async (name: string) => {
        const dir = process.env.DOOP_RC290_CAPTURE
        /* clipped, not the element's own screenshot: that scrolls the stage and moves what the next click hits */
        const clip = (await (await page.$('[data-mount-surface="Home"]'))!.boundingBox())!
        if (dir) await page.screenshot({ path: `${dir}/rc301-${name}.png`, clip })
      }
      await open('Home')
      const before = (await colour())!
      await shot('before')
      await page.evaluate((n) => window.canvasPageHarness.setProp('Home', n.id, n.key, '#FF00FF'), before)
      await expect.poll(async () => String((await colour())!.value).toUpperCase()).toContain('FF00FF')
      await new Promise((r) => setTimeout(r, 500))
      await shot('edited')
      await open('HomeConnecting')
      await open('Onboarding')
      await page.waitForFunction(() => !document.querySelector('[data-mount-surface="Home"] iframe'))
      await focus(page, 'Home', 0.5)
      await shot('picture')
      await open('Home')
      await expect
        .poll(async () => String((await colour())!.value).toUpperCase(), { timeout: 10_000 })
        .toContain('FF00FF')
      await new Promise((r) => setTimeout(r, 1_000))
      await shot('reopened')
    },
    300_000,
  )

  /* RC-447: from the click on another screen to its live page on the frame, kept pages included in the count */
  it('25 frames: another screen is interactive on a page already warm', async () => {
    const page: Page = await pages.open()
    page.setDefaultTimeout(60_000)
    await page.setViewport({ width: 1440, height: 900 })
    const lost: string[] = []
    page.on('console', (m) => {
      if (/too many active webgl contexts|context lost|contextlost/i.test(m.text())) lost.push(m.text())
    })
    await prepareCanvasPage(page, {}, {}, UPSTREAM)
    await showCanvasPage(
      page,
      journeyFrames(25, (s) => `/api/mounts/apps/sa004/${BRANCH}/?screen=Sa004${s}`),
    )
    await settled(page, 300_000)
    await page.evaluate(() => {
      const w = window as unknown as { maxPages: number }
      w.maxPages = 0
      const tick = () => {
        const n = document.querySelectorAll('iframe[data-testid="neutral-extension-mount"]').length
        w.maxPages = Math.max(w.maxPages, n)
        requestAnimationFrame(tick)
      }
      tick()
    })
    const screens = ['Home', 'Settings', 'ServerList', 'Home', 'Usage', 'Premium', 'Speed', 'HomeConnected']
    const switches: { id: string; ms: number; warm: boolean }[] = []
    for (const id of screens) {
      await focus(page, id, 0.5)
      await new Promise((r) => setTimeout(r, 1_500))
      await page.evaluate((id) => {
        /* every page alive before the click is marked, so the frame's page says whether it is one of them */
        for (const f of document.querySelectorAll<HTMLIFrameElement>('iframe[data-mount-page]'))
          (f.contentWindow as unknown as { kept: boolean }).kept = true
        const w = window as unknown as { switched: Promise<{ ms: number; warm: boolean }> }
        w.switched = new Promise((resolve) => {
          const clicked = () => {
            const t0 = performance.now()
            const tick = () => {
              const f = document.querySelector<HTMLIFrameElement>(`[data-mount-surface="${id}"] iframe`)
              if (
                f &&
                window.canvasPageHarness.readyMounts().includes(id) &&
                getComputedStyle(f).visibility === 'visible'
              )
                resolve({
                  ms: Math.round(performance.now() - t0),
                  warm: !!(f.contentWindow as unknown as { kept?: boolean }).kept,
                })
              else requestAnimationFrame(tick)
            }
            tick()
          }
          window.addEventListener('pointerdown', clicked, { once: true, capture: true })
        })
      }, id)
      await clickMount(page, id)
      const measured = await page.evaluate(
        () => (window as unknown as { switched: Promise<{ ms: number; warm: boolean }> }).switched,
      )
      switches.push({ id, ...measured })
    }
    const report = {
      switches,
      maxPages: await page.evaluate(() => (window as unknown as { maxPages: number }).maxPages),
      lostContexts: lost.length,
    }
    if (process.env.DOOP_RC290_REPORT) appendFileSync(process.env.DOOP_RC290_REPORT, `${JSON.stringify(report)}\n`)
    /* DOOP_RC290_CAPTURE: what the person sees 200 ms after selecting a screen, on a wide and a phone-width window */
    const capture = process.env.DOOP_RC290_CAPTURE
    for (const [width, id] of capture
      ? ([
          [1440, 'ServerListVip'],
          [390, 'SpeedHistory'],
        ] as const)
      : []) {
      await page.setViewport({ width, height: 900 })
      /* nothing selected: on a narrow window the inspector would take the click */
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await focus(page, id, 0.5)
      await new Promise((r) => setTimeout(r, 1_500))
      await clickMount(page, id)
      await new Promise((r) => setTimeout(r, 200))
      await page.screenshot({ path: `${capture}/rc447-${width}.png` })
    }
    expect(report.maxPages).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
    expect(lost).toEqual([])
  }, 600_000)

  for (const count of [5, 17, 25]) {
    it(`${count} frames: pictures at the opening zoom, live and tappable at 50%, no blank or lost context round trip`, async () => {
      const page: Page = await pages.open()
      page.setDefaultTimeout(30_000)
      await page.setViewport({ width: 1440, height: 900 })
      const lost: string[] = []
      page.on('console', (m) => {
        if (/too many active webgl contexts|context lost|contextlost/i.test(m.text())) lost.push(m.text())
      })
      await prepareCanvasPage(page, {}, {}, UPSTREAM)
      const t0 = Date.now()
      await showCanvasPage(
        page,
        journeyFrames(count, (s) => `/api/mounts/apps/sa004/${BRANCH}/?screen=Sa004${s}`),
      )
      const opening = await page.evaluate(() => window.canvasPageHarness.viewport())
      const pictures = await settled(page, 120_000)
      const report: Record<string, unknown> = { count, openingZoom: opening.zoom, allPicturesMs: Date.now() - t0 }
      /* DOOP_RC290_CAPTURE names a directory for what the person sees: the opening overview, then the live 50% view */
      const capture = process.env.DOOP_RC290_CAPTURE
      if (capture) await page.screenshot({ path: `${capture}/rc290-${count}-opening.png` })
      /* control: the same pan over pictures only, so the live numbers below can be read against this machine */
      const control = [
        ...(await page.evaluate(() => window.canvasPageHarness.pan(-4, 60))),
        ...(await page.evaluate(() => window.canvasPageHarness.pan(4, 60))),
      ]
      await page.evaluate((v) => window.canvasPageHarness.setViewport(v.x, v.y, v.zoom), opening)

      await focus(page, 'Home', 0.14)
      const at14 = await watch(page, 1_500)
      if (capture) await page.screenshot({ path: `${capture}/rc290-${count}-14.png` })
      await focus(page, 'Home', 0.5)
      const t50 = Date.now()
      const at50 = await watch(page, 1_500)
      const liveMs = await settled(page, 30_000, ['live', 'picture'])
      /* RC-301: a screen at rest is a picture; focusing it brings its live page */
      await clickMount(page, 'Home')
      await page.waitForFunction(() => window.canvasPageHarness.readyMounts().includes('Home'), { timeout: 30_000 })
      const homeLiveMs = Date.now() - t50
      /* the tap and the pan run once every live page on screen has booted: steady state, not boot contention */
      let allLiveMs: number | null = null
      for (let i = 0; i < 600 && allLiveMs === null; i++) {
        if ((await surfaces(page)).every((x) => !x.iframe || x.state === 'live')) allLiveMs = Date.now() - t50
        else await new Promise((r) => setTimeout(r, 100))
      }
      if (capture) await page.screenshot({ path: `${capture}/rc290-${count}-50.png` })
      /* first tap on the focused live screen: the frame and a layer inside it are picked */
      const b = (await (await page.$('[data-mount-surface="Home"]'))!.boundingBox())!
      const tapAt = Date.now()
      await page.mouse.click(b.x + b.width / 2, b.y + b.height * 0.45)
      await page.waitForFunction(() => window.canvasPageHarness.selectedFrameId() === 'Home', { timeout: 5_000 })
      const tapMs = Date.now() - tapAt
      await page
        .waitForFunction(() => !!window.canvasPageHarness.mountSelection('Home'), { timeout: 5_000 })
        .catch(() => {})
      const layer = await page.evaluate(() => window.canvasPageHarness.mountSelection('Home'))
      const gaps = await page.evaluate(() => window.canvasPageHarness.pan(-12, 90))
      /* the way back is sampled while it pans: no frame on screen may go blank mid-gesture (ReviewMan, RC-290) */
      const panning = page.evaluate(() => window.canvasPageHarness.pan(12, 90))
      const [panBack, duringPan] = await Promise.all([panning, watch(page, 60_000, panning)])
      await focus(page, 'Home', 1)
      const at100 = await watch(page, 2_000)
      await focus(page, 'Home', 4)
      const at400 = await watch(page, 2_000)
      await page.evaluate((v) => window.canvasPageHarness.setViewport(v.x, v.y, v.zoom), opening)
      const back = await watch(page, 2_500)
      const all = [...gaps, ...panBack]
      Object.assign(report, {
        picturesSettledMs: pictures,
        noBlankAt50Ms: liveMs,
        homeLiveMs,
        allLiveMs,
        controlPanP50: Math.round(percentile(control, 0.5) * 10) / 10,
        controlPanP95: Math.round(percentile(control, 0.95) * 10) / 10,
        tapMs,
        layer,
        panP50: Math.round(percentile(all, 0.5) * 10) / 10,
        panP95: Math.round(percentile(all, 0.95) * 10) / 10,
        blank: {
          at14: at14.blankIds,
          at50: at50.blankIds,
          duringPan: duringPan.blankIds,
          at100: at100.blankIds,
          at400: at400.blankIds,
          back: back.blankIds,
        },
        maxIframes: Math.max(
          at14.maxIframes,
          at50.maxIframes,
          duringPan.maxIframes,
          at100.maxIframes,
          at400.maxIframes,
          back.maxIframes,
        ),
        lostContexts: lost.length,
      })
      /* DOOP_RC290_REPORT names a file each case appends its measurements to, as one JSON line */
      if (process.env.DOOP_RC290_REPORT) appendFileSync(process.env.DOOP_RC290_REPORT, `${JSON.stringify(report)}\n`)
      expect(report.blank).toEqual({ at14: [], at50: [], duringPan: [], at100: [], at400: [], back: [] })
      expect(report.maxIframes).toBeLessThanOrEqual(MAX_LIVE_MOUNTS)
      expect(lost).toEqual([])
      expect(layer).not.toBeNull()
    }, 300_000)
  }
})
