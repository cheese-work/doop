import type { Page } from 'puppeteer-core'
import { canvasFrame } from './canvasPageFixture'
import type { Frame } from '../shared/types'

/* RC-290: SA004's journey of mounted screens on the real canvas page, and what each frame on screen shows. Shared by
   mountOverviewBrowser.browser.test.ts (the fixture's fake mount) and mountOverviewRealBrowser.browser.test.ts (the real Compose build). */

/** SA004's journey.json positions (erus #125), one 411×826 frame per screen */
const JOURNEY: [string, number, number][] = [
  ['App', 1422, -1146],
  ['Loading', 0, 0],
  ['Onboarding', 711, 0],
  ['Home', 1422, 0],
  ['HomeConnecting', 2133, 0],
  ['ConnectedResult', 2844, 0],
  ['HomeConnected', 3555, 0],
  ['DisconnectedResult', 4266, 0],
  ['WelcomeBack', 711, 1146],
  ['SessionExpired', 1422, 1146],
  ['NoFreeConnections', 2133, 1146],
  ['ConnectedPremium', 2844, 1146],
  ['HomeTimeLow', 3555, 1146],
  ['ServerList', 1422, 2292],
  ['ServerListAll', 2133, 2292],
  ['ServerListVip', 2844, 2292],
  ['SpeedConnected', 711, 3438],
  ['Speed', 1422, 3438],
  ['SpeedRunning', 2133, 3438],
  ['SpeedComplete', 2844, 3438],
  ['SpeedHistory', 3555, 3438],
  ['SpeedHistoryEmpty', 4266, 3438],
  ['Settings', 1422, 4584],
  ['Usage', 2133, 4584],
  ['Premium', 2844, 4584],
]

/** Where the mount frames' pages come from: the fixture's fake mount, or a real upstream (`/api/mounts/...?screen=`). */
export type MountSource = (screen: string) => string

export function journeyFrames(count: number, source: MountSource): Frame[] {
  return JOURNEY.slice(0, count).map(([screen, x, y]) => ({
    ...canvasFrame({ id: screen, name: screen, x, y, width: 411, height: 826 }),
    html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${source(screen)}"></head><body></body></html>`,
  }))
}

export type SurfaceState = 'live' | 'picture' | 'missing' | 'blank'

/** What each mount frame on screen shows now: a ready live page, a picture of it, an explicit "missing", or nothing. */
export function surfaces(page: Page): Promise<{ id: string; state: SurfaceState; iframe: boolean }[]> {
  return page.evaluate(() => {
    const ready = new Set(window.canvasPageHarness.readyMounts())
    const stage = document.querySelector('.stage')!.getBoundingClientRect()
    return [...document.querySelectorAll<HTMLElement>('[data-mount-surface]')]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.right > stage.left && r.left < stage.right && r.bottom > stage.top && r.top < stage.bottom
      })
      .map((el) => {
        const id = el.dataset.mountSurface!
        const iframe = !!el.querySelector('iframe')
        /* the frame's snapshot, or the backdrop a booting mount draws under its page */
        const img = [
          ...el.querySelectorAll<HTMLImageElement>(
            'img[data-testid="mount-snapshot"], img[data-testid="mount-backdrop"]',
          ),
        ].find((i) => i.complete && i.naturalWidth > 0 && getComputedStyle(i).visibility === 'visible')
        const state =
          iframe && ready.has(id)
            ? 'live'
            : img
              ? 'picture'
              : el.querySelector('[data-mount-missing]')
                ? 'missing'
                : 'blank'
        return { id, state, iframe } as const
      })
  })
}

export const liveIframes = (page: Page) => page.$$eval('[data-mount-surface] iframe', (els) => els.length)

/** Sample the surfaces every 50 ms for `ms` (or until `done` settles), and report the worst moment: blanks on screen
 *  and live iframes. */
export async function watch(
  page: Page,
  ms: number,
  done?: Promise<unknown>,
): Promise<{ maxBlank: number; maxIframes: number; blankIds: string[] }> {
  let maxBlank = 0
  let maxIframes = 0
  const blankIds = new Set<string>()
  const end = Date.now() + ms
  let finished = false
  void done?.finally(() => (finished = true))
  while (Date.now() < end && !finished) {
    const s = await surfaces(page)
    const blank = s.filter((x) => x.state === 'blank')
    for (const b of blank) blankIds.add(b.id)
    maxBlank = Math.max(maxBlank, blank.length)
    maxIframes = Math.max(maxIframes, s.filter((x) => x.iframe).length, await liveIframes(page))
    await new Promise((r) => setTimeout(r, 50))
  }
  return { maxBlank, maxIframes, blankIds: [...blankIds] }
}

export interface PaintReport {
  samples: number
  /** animation frames in which some frame on screen showed neither its picture nor a painted page */
  blankSamples: number
  blankIds: string[]
  /** most mount iframes, and most WebGL contexts they held, at one moment (hidden frames and other pages included) */
  maxIframes: number
  maxContexts: number
}

/** What the person sees, read on every animation frame for `ms`: unlike `watch`, a page that said ready but still shows
 *  its boot cover is blank (the fixture's `boot`, RC-301). */
export function watchPaint(page: Page, ms: number): Promise<PaintReport> {
  return page.evaluate(
    (ms) =>
      new Promise<PaintReport>((resolve) => {
        const out: PaintReport = { samples: 0, blankSamples: 0, blankIds: [], maxIframes: 0, maxContexts: 0 }
        const ids = new Set<string>()
        const end = performance.now() + ms
        const shown = (el: Element) => {
          const s = getComputedStyle(el)
          return s.visibility === 'visible' && s.opacity === '1'
        }
        const tick = () => {
          const stage = document.querySelector('.stage')!.getBoundingClientRect()
          const pages = [...document.querySelectorAll<HTMLIFrameElement>('[data-mount-surface] iframe')]
          const paints = (window as unknown as { fixturePaints: Map<unknown, { booted: boolean; gl: boolean }> })
            .fixturePaints
          const win = (f?: HTMLIFrameElement | null) => paints.get(f?.contentWindow)
          let blank = false
          for (const el of document.querySelectorAll<HTMLElement>('[data-mount-surface]')) {
            const r = el.getBoundingClientRect()
            if (r.right <= stage.left || r.left >= stage.right || r.bottom <= stage.top || r.top >= stage.bottom)
              continue
            const picture = [...el.querySelectorAll('img')].some((i) => i.complete && i.naturalWidth > 0 && shown(i))
            if (picture || win(el.querySelector('iframe'))?.booted) continue
            blank = true
            ids.add(el.dataset.mountSurface!)
          }
          out.samples++
          if (blank) out.blankSamples++
          out.maxIframes = Math.max(out.maxIframes, pages.length)
          out.maxContexts = Math.max(out.maxContexts, pages.filter((f) => win(f)?.gl).length)
          if (performance.now() < end) requestAnimationFrame(tick)
          else resolve({ ...out, blankIds: [...ids] })
        }
        requestAnimationFrame(tick)
      }),
    ms,
  )
}

/** Wait until every on-screen mount frame is in a wanted state (by default: showing its picture, the overview's end state). */
export async function settled(page: Page, ms = 45_000, want: SurfaceState[] = ['picture']): Promise<number> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if ((await surfaces(page)).every((x) => want.includes(x.state))) return Date.now() - t0
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(
    `still blank after ${ms} ms: ${(await surfaces(page))
      .filter((x) => x.state === 'blank')
      .map((x) => x.id)
      .join(', ')}`,
  )
}

/** Put the centre of frame `id` in the middle of the stage at `zoom`. */
export async function focus(page: Page, id: string, zoom: number): Promise<void> {
  const [, x, y] = JOURNEY.find(([s]) => s === id)!
  await page.evaluate(
    (x, y, zoom) => {
      const stage = document.querySelector('.stage')!
      window.canvasPageHarness.setViewport(
        stage.clientWidth / 2 - (x + 411 / 2) * zoom,
        stage.clientHeight / 2 - (y + 826 / 2) * zoom,
        zoom,
      )
    },
    x,
    y,
    zoom,
  )
}

/** Click the middle of frame `id`, and wait until it is the selection. */
export async function clickMount(page: Page, id: string): Promise<void> {
  const b = (await (await page.$(`[data-mount-surface="${id}"]`))!.boundingBox())!
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
  await page.waitForFunction((id) => window.canvasPageHarness.selectedFrameId() === id, {}, id)
}
