import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

/* RC-282: the GitHub binding may not cover or squeeze anything already on the
   canvas page. Each width is laid out once with no repo bound and once bound:
   bound, the canvas bar is exactly as it was unbound, the binding sits in the
   Layers panel clear of the bar and of the panel's other parts, and its
   branch, SHA and both times show whole. */

const bindingAnswer = () => ({
  binding: {
    id: 'conn1',
    canvasId: 'c',
    repo: 'tevo-studio/sa004-vpn-with-a-long-repository-name',
    branch: 'feature/a-rather-long-branch-name',
    createdAt: 1,
    lastSyncedAt: Date.now() - 3 * 3_600_000,
    via: 'app',
    sha: '0123456789abcdef0123456789abcdef01234567',
    checkedAt: Date.now(),
  },
})

interface Box {
  name: string
  left: number
  right: number
  top: number
  bottom: number
}

function measure(page: Page) {
  return page.evaluate(() => {
    const box = (name: string, el: Element) => {
      const r = el.getBoundingClientRect()
      return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    }
    const shown = (el: Element | null | undefined): el is HTMLElement =>
      el instanceof HTMLElement && el.offsetParent !== null && el.getBoundingClientRect().width > 0
    const bar = document.querySelector('[data-slot="top-bar"]')!
    const pill = bar.querySelector('[data-slot="bar-pill"]')!
    const picks: [string, Element | null | undefined][] = [
      ['name', pill.querySelector('input, span.truncate')],
      ['id', bar.querySelector('[aria-label="Canvas id"]')],
      ['status', [...pill.querySelectorAll('span')].find((s) => s.textContent?.startsWith('—'))],
      ['presence', bar.querySelector(':scope > div.absolute')],
      ['actions', bar.querySelector(':scope > div.ml-auto')],
    ]
    const barBoxes = picks.flatMap(([name, el]) => (shown(el) ? [box(name, el)] : []))
    const binding = document.querySelector('[data-testid="repo-binding"]')
    if (!shown(binding)) return { barBoxes, binding: null }
    const panel = binding.closest('[data-slot="panel"]')
    const siblings = [...(binding.parentElement?.children ?? [])]
      /* in-flow parts only: the resize grip lies over the panel's edge by design */
      .filter((el) => el !== binding && shown(el) && getComputedStyle(el).position !== 'absolute')
      .map((el, i) => box(`panel part ${i}`, el))
    const values = binding.querySelectorAll(
      '[data-binding-branch], [data-binding-sha], [data-binding-checked], [data-binding-synced]',
    )
    const whole = [...values].map((el) => ({
      text: el.textContent,
      clipped: el.scrollWidth > el.clientWidth + 0.5,
      box: box('text', el),
    }))
    return {
      barBoxes,
      binding: {
        box: box('binding', binding),
        inBar: bar.contains(binding),
        panel: panel ? box('panel', panel) : null,
        siblings,
        whole,
      },
    }
  })
}

const overlaps = (a: Box, b: Box) =>
  a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5

describe.skipIf(!findBrowserPath())('the GitHub binding on the canvas page', () => {
  const pages = pagePerTest()

  /* a fresh page per layout: the fixture's API stubs are installed once per page */
  async function layout(width: number, bound: boolean) {
    const page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width, height: 900 })
    const answers = bound ? { '/api/canvases/c/github/binding': bindingAnswer() } : {}
    const frames = [canvasFrame({ id: 'f', name: 'Home', x: 0, y: 0, width: 390, height: 844 })]
    await openCanvasPage(page, frames, '', { name: 'SA004 pilot canvas with a longer name' }, answers)
    if (bound) await page.waitForSelector('[data-testid="repo-binding"]')
    await new Promise((r) => setTimeout(r, 300))
    return measure(page)
  }

  it.each([1024, 1280, 1440])('leaves the bar as it was and shows every value whole at %ipx', async (width) => {
    const unbound = await layout(width, false)
    const bound = await layout(width, true)
    expect(unbound.binding).toBeNull()
    expect(bound.barBoxes).toEqual(unbound.barBoxes)
    const binding = bound.binding!
    expect(binding, 'the binding shows').not.toBeNull()
    expect(binding.inBar).toBe(false)
    for (const b of bound.barBoxes) expect(overlaps(binding.box, b), `binding overlaps ${b.name}`).toBe(false)
    for (const b of binding.siblings) expect(overlaps(binding.box, b), `binding overlaps ${b.name}`).toBe(false)
    expect(binding.panel).not.toBeNull()
    expect(binding.box.left).toBeGreaterThanOrEqual(binding.panel!.left)
    expect(binding.box.right).toBeLessThanOrEqual(binding.panel!.right)
    expect(binding.box.bottom).toBeLessThanOrEqual(binding.panel!.bottom)
    expect(binding.whole.map((w) => w.text)).toEqual([
      'feature/a-rather-long-branch-name',
      '0123456',
      'head checked just now',
      'Synced 3h ago',
    ])
    for (const w of binding.whole) {
      expect(w.clipped, `${w.text} is cut off`).toBe(false)
      expect(w.box.right).toBeLessThanOrEqual(binding.panel!.right)
    }
  })
})
