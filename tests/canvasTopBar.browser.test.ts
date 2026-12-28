import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('canvas top bar', () => {
  const pages = pagePerTest()

  it.each([640, 900])('fits a long agent status between the title and actions at %i px', async (width) => {
    const page = await pages.open()
    await page.setViewport({ width, height: 900 })
    await openCanvasPage(page, [canvasFrame({ id: 'notes', name: 'Notes', x: 0, y: 0, width: 360, height: 240 })], '', {
      name: 'Planning the storefront design and checkout changes',
    })
    const status = 'Reviewing the billing flow and checking the final screenshots before sharing with the team'
    await page.evaluate((status) => {
      window.canvasPageHarness.setPresences([
        {
          clientId: 'review-agent',
          name: 'Review agent',
          kind: 'agent',
          color: '#335b94',
          status,
        },
      ])
    }, status)
    const pill = '[data-slot="top-bar"] [data-slot="bar-pill"][aria-live="polite"]'
    await page.waitForFunction(
      (selector, status) => document.querySelector(selector)?.textContent?.includes(status),
      {},
      pill,
      status,
    )
    expect(await page.$('[data-mount-branch-control]')).toBeNull()
    const bounds = await page.$eval(pill, (el) => {
      const bar = el.closest('[data-slot="top-bar"]')!
      const rect = el.getBoundingClientRect()
      const title = bar.querySelector('[data-slot="bar-pill"]')!.getBoundingClientRect()
      const actions = Array.from(bar.children)
        .slice(2)
        .find((child) => child.getBoundingClientRect().width > 0)!
      return {
        width: rect.width,
        titleGap: rect.left - title.right,
        actionsGap: actions.getBoundingClientRect().left - rect.right,
      }
    })
    expect(bounds.width).toBeGreaterThan(0)
    expect(bounds.titleGap, 'gap between title and agent status').toBeGreaterThanOrEqual(0)
    expect(bounds.actionsGap, 'gap between agent status and actions').toBeGreaterThanOrEqual(0)
  })
})
