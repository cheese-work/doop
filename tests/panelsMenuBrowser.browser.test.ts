import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

/* The bar's Panels menu, used the way someone new to the editor would: by keyboard, with no shortcut. Every side
   panel goes off and comes back from the one place, each menu hands the focus back to its button, and Focus Compose
   fits the Compose frame in the room the panels leave. */
describe.skipIf(!findBrowserPath())('the Panels menu', () => {
  const pages = pagePerTest()
  let page: Page
  const COMPOSE = {
    ...canvasFrame({ id: 'compose', name: 'Compose', x: 0, y: 0, width: 375, height: 810 }),
    html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${fixtureUrl('neutralMountPage.html')}"></head><body></body></html>`,
  }

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1600, height: 1000 })
    await prepareCanvasPage(page)
    await page.goto(fixtureUrl('canvasPage.html'))
    await page.evaluate(() => {
      localStorage.removeItem('doop:panel-layout')
      localStorage.removeItem('doop-panel-prefs-v1')
      localStorage.removeItem('doop:layers-open')
    })
    await showCanvasPage(page, [COMPOSE], '?frame=compose')
    await page.waitForSelector('[data-panels-menu]')
  })

  /** which side panels show: Layers, the Design / Code panel, Agents */
  function shown() {
    return page.evaluate(() => {
      const visible = (text: string) =>
        [...document.querySelectorAll('button, [role="tab"]')].some(
          (b) => (b as HTMLElement).offsetParent !== null && b.textContent?.trim() === text,
        )
      return { layers: visible('Layers'), inspect: visible('Design') && visible('Code'), agents: visible('Agents') }
    })
  }

  /** open the menu from the keyboard, pick one row by Enter, and wait for the menu to close */
  async function pick(row: string) {
    await page.focus('[data-panels-menu]')
    await page.keyboard.press('Enter')
    await page.waitForSelector(row)
    await page.focus(row)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => !document.querySelector('[role="menu"]'))
    await new Promise((r) => setTimeout(r, 200))
  }

  const focusOnButton = () => page.evaluate(() => document.activeElement?.hasAttribute('data-panels-menu') ?? false)

  it('hides every panel, brings Inspect back alone and then Comments, and hands the focus back each time', async () => {
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="panel"]').length >= 2)
    const before = await shown()
    expect(before.layers && before.inspect).toBe(true)

    await pick('[data-panel-toggle="layers"]')
    expect(await focusOnButton()).toBe(true)
    await pick('[data-panel-toggle="inspect"]')
    if ((await shown()).agents) await pick('[data-panel-toggle="agents"]')
    expect(await shown()).toEqual({ layers: false, inspect: false, agents: false })
    expect(await focusOnButton()).toBe(true)

    /* a pick on the frame keeps an Inspect that was turned off, off */
    await page.click('[data-frame-title]')
    await new Promise((r) => setTimeout(r, 200))
    expect((await shown()).inspect).toBe(false)

    await pick('[data-panel-toggle="inspect"]')
    expect(await shown()).toEqual({ layers: false, inspect: true, agents: false })
    expect(await focusOnButton()).toBe(true)

    await pick('[data-panel-toggle="agents"]')
    expect(await shown()).toEqual({ layers: false, inspect: true, agents: true })
    expect(await focusOnButton()).toBe(true)

    await pick('[data-panel-show-all]')
    expect(await shown()).toEqual({ layers: true, inspect: true, agents: true })
  })

  it('Focus Compose hides both sides and fits the Compose frame, keeping its size', async () => {
    const size = await page.$eval('[data-frame-surface]', (el) => {
      const r = el.getBoundingClientRect()
      return r.width / r.height
    })
    await pick('[data-panel-focus-compose]')
    await new Promise((r) => setTimeout(r, 400))
    expect(await shown()).toEqual({ layers: false, inspect: false, agents: false })
    expect(await focusOnButton()).toBe(true)
    const frame = await page.$eval('[data-frame-surface]', (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, ratio: r.width / r.height }
    })
    const area = await page.evaluate(() => ({
      left: document.querySelector('[aria-label="Canvas tools"]')!.getBoundingClientRect().right,
      right: document.querySelector('[aria-label="Account"]')!.getBoundingClientRect().left,
    }))
    /* the whole frame is in view, centred in the open stage, at the same proportions */
    expect(frame.left).toBeGreaterThan(area.left)
    expect(frame.right).toBeLessThan(area.right)
    expect(frame.top).toBeGreaterThanOrEqual(0)
    expect(frame.bottom).toBeLessThanOrEqual(1000)
    expect(Math.abs((frame.left + frame.right) / 2 - (area.left + area.right) / 2)).toBeLessThan(40)
    expect(Math.abs(frame.ratio - size)).toBeLessThan(0.01)
  })
})
