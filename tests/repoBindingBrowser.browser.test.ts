import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

/* RC-282: the GitHub binding may not cover or squeeze anything already on the
   canvas page. Each width is laid out once with no repo bound and once bound:
   bound, the canvas bar is exactly as it was unbound, the binding sits in the
   Layers panel clear of the bar and of the panel's other parts, and its
   repo, branch, SHA and both times show whole: long names wrap, never cut
   (approved layout A, "Aligned icons"), and every row's text starts on one
   lane after its glyph. On a phone the same footer closes the Layers sheet. */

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
    /* the panel's own parts, and whatever shares the reserve with the binding */
    const reserve = binding.parentElement
    const siblings = [...(reserve?.parentElement?.children ?? []), ...(reserve?.children ?? [])]
      .filter((el) => el !== reserve)
      /* in-flow parts only: the resize grip lies over the panel's edge by design */
      .filter((el) => el !== binding && shown(el) && getComputedStyle(el).position !== 'absolute')
      .map((el, i) => box(`panel part ${i}`, el))
    const values = binding.querySelectorAll(
      '[data-binding-repo], [data-binding-branch], [data-binding-sha], [data-binding-checked], [data-binding-synced]',
    )
    /* where each row's text starts, just past its glyph */
    const lanes = [...binding.querySelectorAll('[data-binding-row]')].map(
      (row) => row.children[1]?.getBoundingClientRect().left ?? -1,
    )
    const whole = [...values].map((el) => ({
      text: el.textContent,
      clipped: el.scrollWidth > el.clientWidth + 0.5 || getComputedStyle(el).textOverflow === 'ellipsis',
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
        lanes,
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
    expect(binding.siblings.length).toBeGreaterThan(0)
    for (const b of binding.siblings) expect(overlaps(binding.box, b), `binding overlaps ${b.name}`).toBe(false)
    expect(binding.panel).not.toBeNull()
    expect(binding.box.left).toBeGreaterThanOrEqual(binding.panel!.left)
    expect(binding.box.right).toBeLessThanOrEqual(binding.panel!.right)
    expect(binding.box.bottom).toBeLessThanOrEqual(binding.panel!.bottom)
    expectWholeAndAligned(binding)
  })

  it.each([1024, 1280, 1440])(
    'keeps the footer inside the panel under the largest Pages split at %ipx',
    async (width) => {
      const page = await pages.open()
      page.setDefaultTimeout(10_000)
      await page.setViewport({ width, height: 900 })
      const frames = [canvasFrame({ id: 'f', name: 'Home', x: 0, y: 0, width: 390, height: 844 })]
      const many = { pages: Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, name: `Page ${i}` })) }
      await openCanvasPage(page, frames, '', many, { '/api/canvases/c/github/binding': bindingAnswer() })
      await page.waitForSelector('[data-testid="repo-binding"]')
      await (await page.$('[data-slot="pages-split"]'))!.focus()
      await page.keyboard.press('End')
      await new Promise((r) => setTimeout(r, 300))
      const binding = (await measure(page)).binding!
      expect(binding.box.bottom).toBeLessThanOrEqual(binding.panel!.bottom)
      expect(binding.siblings.length).toBeGreaterThan(0)
      for (const b of binding.siblings) expect(overlaps(binding.box, b), `binding overlaps ${b.name}`).toBe(false)
    },
    20_000,
  )

  it('closes the Layers sheet on a phone, every value whole', async () => {
    const page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 390, height: 844 })
    const frames = [canvasFrame({ id: 'f', name: 'Home', x: 0, y: 0, width: 390, height: 844 })]
    await openCanvasPage(
      page,
      frames,
      '',
      { name: 'SA004 pilot canvas' },
      {
        '/api/canvases/c/github/binding': bindingAnswer(),
      },
    )
    /* the phone bar's menu, then its Layers row */
    await clickShown(page, '[aria-label="Canvas actions"]')
    await page.waitForSelector('[role="dialog"]')
    await clickShown(page, '[role="dialog"] button', 'Layers')
    await page.waitForSelector('[data-testid="repo-binding"]')
    await new Promise((r) => setTimeout(r, 300))
    const binding = (await measure(page)).binding!
    expect(binding, 'the binding shows').not.toBeNull()
    expect(binding.siblings.length).toBeGreaterThan(0)
    for (const b of binding.siblings) expect(overlaps(binding.box, b), `binding overlaps ${b.name}`).toBe(false)
    expect(binding.box.bottom).toBeLessThanOrEqual(binding.panel!.bottom)
    expectWholeAndAligned(binding)
  }, 20_000)
})

async function clickShown(page: Page, selector: string, text?: string) {
  await page.waitForFunction(
    (sel, label) =>
      [...document.querySelectorAll<HTMLElement>(sel)].some(
        (el) => el.offsetParent !== null && (!label || el.textContent?.trim() === label),
      ),
    {},
    selector,
    text ?? '',
  )
  await page.evaluate(
    (sel, label) => {
      const el = [...document.querySelectorAll<HTMLElement>(sel)].find(
        (e) => e.offsetParent !== null && (!label || e.textContent?.trim() === label),
      )
      el!.click()
    },
    selector,
    text ?? '',
  )
}

type Measured = NonNullable<Awaited<ReturnType<typeof measure>>['binding']>

function expectWholeAndAligned(binding: Measured) {
  expect(binding.whole.map((w) => w.text)).toEqual([
    'tevo-studio/sa004-vpn-with-a-long-repository-name',
    'feature/a-rather-long-branch-name',
    '0123456',
    'head checked just now',
    'Synced 3h ago',
  ])
  for (const w of binding.whole) {
    expect(w.clipped, `${w.text} is cut off`).toBe(false)
    expect(w.box.right).toBeLessThanOrEqual(binding.panel!.right)
  }
  expect(binding.lanes).toHaveLength(4)
  for (const lane of binding.lanes)
    expect(Math.abs(lane - binding.lanes[0]!), 'rows share one text lane').toBeLessThan(0.5)
}
