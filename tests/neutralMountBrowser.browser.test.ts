import { beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import type { ElementHandle, Page } from 'puppeteer-core'
import sharp from 'sharp'
import { findBrowserPath } from '../server/screenshot'
import { MOUNT_PAGE_PROTOCOL, mountPageBridge } from '../shared/mountPage'
import { fixtureUrl, pagePerTest } from './browser'
import type { Frame } from '../shared/types'
import type { MountFrameState } from '../src/lib/neutralMountBridge'

declare global {
  interface Window {
    mountHarness: {
      seed: (frame: Frame) => void
      clear: () => void
      state: () => { mount?: MountFrameState; selected: { frameId: string; selector: string } | null }
      setZoom: (zoom: number) => void
      setViewport: (x: number, y: number, zoom: number) => void
      exportSnapshot: (frameId: string, scale: number) => Promise<number | null>
      setMounted: (mounted: boolean) => void
      setLoadLimits: (slowMs: number, failMs: number) => void
      setTool: (tool: 'select' | 'hand') => void
      setFollowing: (clientId: string | null) => void
    }
  }
}

/* The real path: the app's own FrameView, Layers panel and Inspector, in Chromium, around a live iframe that
   speaks doop-mount/v1. No mocks: every assertion reads the DOM the user sees or the iframe's own document. */
describe.skipIf(!findBrowserPath())('neutral extension mount (doop-mount/v1)', { timeout: 60_000 }, () => {
  const pages = pagePerTest()
  let page: Page
  const errors: string[] = []

  const frameFor = (url: string): Frame => ({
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

  /* The inspector animates its width when the Code tab opens (RC-300), and a plain click can miss a button
     that is still moving. A locator waits for the same box over two frames first. */
  const clickWhenStill = (selector: string) => page.locator(selector).click()

  /* By focus, not by mouse: an applied edit adds rows to the inspector, so a field can move under a click. */
  const selectAllIn = (selector: string) =>
    page.$eval(selector, (el) => {
      ;(el as HTMLInputElement).focus()
      ;(el as HTMLInputElement).select()
    })

  beforeEach(async () => {
    errors.length = 0
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.setViewport({ width: 1400, height: 900 })
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => typeof window.mountHarness === 'object')
    /* isolate persisted Design/Code preference between tests without disturbing in-test reload assertions */
    /* and the unsent drafts a failed test left: the pages of one file share their localStorage */
    const resetStored = await page.evaluate(() => {
      const keys = ['doop:mount-inspector-tab', 'doop-mount-drafts-v1']
      const had = keys.some((key) => localStorage.getItem(key) !== null)
      for (const key of keys) localStorage.removeItem(key)
      return had
    })
    if (resetStored) {
      await page.reload()
      await page.waitForFunction(() => typeof window.mountHarness === 'object')
    }
    const mountUrl = fixtureUrl('neutralMountPage.html')
    await page.evaluate((frame) => window.mountHarness.seed(frame), frameFor(mountUrl) as never)
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    /* the mount reported its tree */
    await page.waitForFunction(() => (window.mountHarness.state().mount?.nodes?.length ?? 0) > 0)
  })

  async function iframeBox() {
    const el = (await page.$('[data-testid="neutral-extension-mount"]')) as ElementHandle<HTMLIFrameElement>
    return (await el.boundingBox())!
  }
  async function mountDoc<T>(fn: () => T): Promise<T> {
    const el = (await page.$('[data-testid="neutral-extension-mount"]')) as ElementHandle<HTMLIFrameElement>
    const frame = (await el.contentFrame())!
    return frame.evaluate(fn)
  }
  /* the frame and its hit node are selected by a click on its surface */
  async function selectFrame() {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-selection-box"]')
  }
  async function openFrameRow() {
    await page.waitForSelector('[data-row-key="f"]')
    const open = await page.$('[data-testid="mount-layer-row"]')
    if (!open) await page.click('[data-row-key="f"] > span:first-child')
    await page.waitForSelector('[data-testid="mount-layer-row"]')
  }
  const rowTexts = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="mount-layer-row"]')].map((r) => ({
        id: r.getAttribute('data-node-id'),
        text: r.textContent,
      })),
    )

  it('(a) renders the real nested hierarchy in Layers, not an empty frame', async () => {
    await openFrameRow()
    const rows = await rowTexts()
    expect(rows.map((r) => r.id)).toContain('root')
    expect(await page.evaluate(() => document.body.textContent?.includes('empty frame'))).toBe(false)
    /* expand the root: its children are real nested nodes */
    await page.click('[data-testid="mount-layer-row"][data-node-id="root"] > span:first-child')
    await page.waitForSelector('[data-testid="mount-layer-row"][data-node-id="title"]')
    const all = await rowTexts()
    expect(all.map((r) => r.id)).toEqual(['root', 'title', 'cta'])
    expect(all[1]!.text).toContain('Title')
    expect(all[2]!.text).toContain('CTA')
  })

  it('(b) Select mode: hover outlines and a canvas click selects the node; Layers click selects too', async () => {
    const box = await iframeBox()
    /* the shield is up in Select mode */
    expect(await page.$('[data-testid="mount-pointer-shield"]')).not.toBeNull()
    await page.mouse.move(box.x + 60, box.y + 45) // over the title (20..220, 30..70)
    await page.waitForSelector('[data-testid="mount-hover-outline"]')
    expect(await page.evaluate(() => window.mountHarness.state().mount?.hoverId)).toBe('title')
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'title')
    expect(await page.evaluate(() => window.mountHarness.state().selected?.selector)).toBe('mount:title')
    await page.waitForSelector('[data-testid="mount-inspector"]')

    /* a Layers click selects another node and tells the mount (host:select) */
    await openFrameRow()
    /* the pick already unfolded the path, so the siblings are listed without opening anything */
    await page.waitForSelector('[data-testid="mount-layer-row"][data-node-id="cta"]')
    await page.click('[data-testid="mount-layer-row"][data-node-id="cta"]')
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'cta')
    expect(await page.evaluate(() => window.mountHarness.state().selected?.selector)).toBe('mount:cta')
  })

  it('(c) draws the selection box and W × H badge at the node bounds', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-selection-box"]')
    const sel = await page.$eval('[data-testid="mount-selection-box"]', (el) => {
      const r = el.getBoundingClientRect()
      return {
        x: r.x,
        y: r.y,
        w: r.width,
        h: r.height,
        badge: el.querySelector('[data-testid="mount-size-badge"]')?.textContent,
      }
    })
    expect(Math.abs(sel.x - (box.x + 20))).toBeLessThan(1.5)
    expect(Math.abs(sel.y - (box.y + 30))).toBeLessThan(1.5)
    expect(Math.abs(sel.w - 200)).toBeLessThan(1.5)
    expect(Math.abs(sel.h - 40)).toBeLessThan(1.5)
    expect(sel.badge).toBe('200 × 40')
    /* unified Select/Hand removes the redundant per-frame header toggle */
    expect(await page.$('[data-testid="mount-mode-toggle"]')).toBeNull()
  })

  it('shows padding and parent distances for the selected layer and while holding Ctrl on hover', async () => {
    const box = await iframeBox()
    // Keep both moves in the same throttle window, even on a slow CI runner.
    await page.evaluate(() => {
      const now = Date.now()
      Date.now = () => now
    })
    /* rulers stay hidden on plain hover until Ctrl/Cmd is held or a layer is selected */
    await page.keyboard.down('Control')
    try {
      await page.mouse.move(box.x + 60, box.y + 45)
      await page.waitForSelector('[data-testid="mount-padding-top"]')
      expect(await page.$eval('[data-testid="mount-padding-top"]', (el) => el.textContent)).toContain('4 dp')
      expect(await page.$eval('[data-testid="mount-distance-top"]', (el) => el.textContent)).toContain('30 dp')
    } finally {
      await page.keyboard.up('Control')
    }
    /* selecting the layer shows its padding/parent guides without needing Ctrl/Cmd */
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'title')
    await page.waitForSelector('[data-testid="mount-padding-top"]')
    await page.keyboard.down('Control')
    try {
      await page.mouse.move(box.x + 70, box.y + 130)
      await page.waitForSelector('[data-testid="mount-distance-selection"]')
    } finally {
      await page.keyboard.up('Control')
    }
  })

  it('dismisses the color picker without selecting the canvas underneath', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-prop-color-picker"]')
    await page.click('[data-testid="mount-prop-color-picker"]')
    await page.waitForSelector('[data-testid="mount-color-popover"]')
    await page.mouse.click(box.x + 70, box.y + 130)
    await page.waitForFunction(() => !document.querySelector('[data-testid="mount-color-popover"]'))
    expect(await page.evaluate(() => window.mountHarness.state().mount?.selectedId)).toBe('title')
  })

  it('sends a neutral sizing mode and enables the fixed value', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-prop-heightMode"]')
    expect(await page.$eval('[data-testid="mount-prop-heightDp"]', (el) => (el as HTMLInputElement).disabled)).toBe(
      true,
    )
    await page.click('[data-testid="mount-prop-heightMode-fixed"]')
    await page.waitForFunction(
      () => window.mountHarness.state().mount?.nodes[0]?.children[0]?.props.heightMode?.value === 'fixed',
    )
    expect(await page.$eval('[data-testid="mount-prop-heightDp"]', (el) => (el as HTMLInputElement).disabled)).toBe(
      false,
    )
  })

  it('releases a culled preview and hydrates it again', async () => {
    await page.evaluate(() => window.mountHarness.setMounted(false))
    await page.waitForFunction(() => !document.querySelector('[data-testid="neutral-extension-mount"]'))
    expect(await page.$('[data-testid="mount-loading"]')).not.toBeNull()
    await page.evaluate(() => window.mountHarness.setMounted(true))
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    await page.waitForFunction(() => window.mountHarness.state().mount?.ready === true)
  })

  it('says loading, then still loading, and only past the ceiling that it failed, with a Retry that reloads it', async () => {
    await page.evaluate(() => window.mountHarness.setLoadLimits(1500, 4000))
    onTestFinished(() => page.evaluate(() => window.mountHarness.setLoadLimits(12_000, 90_000)).catch(() => undefined))
    await page.evaluate(() => window.mountHarness.clear())
    await page.waitForFunction(() => !document.querySelector('[data-testid="neutral-extension-mount"]'))
    await page.evaluate(
      (frame) => window.mountHarness.seed(frame),
      frameFor(fixtureUrl('neutralMountPage.html?neverReady')) as never,
    )
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    expect(
      await page.$eval('[data-testid="neutral-extension-mount"]', (el) => (el as HTMLIFrameElement).src),
    ).toContain('neverReady')
    await page.waitForFunction(() => window.mountHarness.state().mount?.url.includes('neverReady'))
    expect(await page.evaluate(() => window.mountHarness.state().mount?.ready)).toBe(false)
    expect(await page.$eval('[data-testid="mount-loading"]', (el) => el.textContent)).toContain('Loading preview')
    /* slow is not failed: a big build on a slow link is still on its way */
    await page.waitForSelector('[data-mount-loading-slow]', { timeout: 5_000 })
    expect(await page.$eval('[data-testid="mount-loading"]', (el) => el.textContent)).not.toContain('failed')
    await page.waitForSelector('[data-mount-loading-failed]', { timeout: 6_000 })
    expect(await page.$eval('[data-testid="mount-loading"]', (el) => el.textContent)).toContain('failed')

    /* Retry loads the page again and starts the clock again */
    const loads = await page.evaluate(
      () => performance.getEntriesByType('resource').filter((e) => e.name.includes('neverReady')).length,
    )
    await page.click('[data-testid="mount-loading-retry"]')
    await page.waitForFunction(() => !document.querySelector('[data-mount-loading-failed]'))
    /* pressing Retry does not pick the frame */
    expect(await page.evaluate(() => window.mountHarness.state().selected)).toBeNull()
    expect(await page.$eval('[data-testid="mount-loading"]', (el) => el.textContent)).toContain('Loading preview')
    await page.waitForFunction(
      (n) => performance.getEntriesByType('resource').filter((e) => e.name.includes('neverReady')).length > n,
      {},
      loads,
    )

    /* the reloaded page says it is ready (once its new document is the one the bridge listens to) */
    for (let i = 0; i < 20 && !(await page.evaluate(() => window.mountHarness.state().mount?.ready)); i++) {
      await mountDoc(() => {
        window.parent.postMessage(
          { protocol: 'doop-mount/v1', type: 'mount:ready', preview: 'test', viewport: { width: 400, height: 300 } },
          '*',
        )
      }).catch(() => undefined)
      await new Promise((r) => setTimeout(r, 200))
    }
    await page.waitForFunction(() => window.mountHarness.state().mount?.ready === true)
    await page.evaluate(() => window.mountHarness.setMounted(false))
    await page.waitForFunction(() => !document.querySelector('[data-testid="neutral-extension-mount"]'))
    await page.evaluate(() => window.mountHarness.setMounted(true))
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    expect(await page.$eval('[data-testid="mount-loading"]', (el) => el.textContent)).toContain('Loading preview')
  })

  it('Interact mode (Hand tool) lifts the shield so the live page takes the pointer', async () => {
    await selectFrame()
    await page.evaluate(() => window.mountHarness.setTool('hand'))
    await page.waitForFunction(() => !document.querySelector('[data-testid="mount-pointer-shield"]'))
    await mountDoc(() => {
      ;(window as unknown as { clicks: number }).clicks = 0
      document
        .getElementById('cta')!
        .addEventListener('click', () => ((window as unknown as { clicks: number }).clicks += 1))
    })
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 140) // the button (20..180, 120..168)
    expect(await mountDoc(() => (window as unknown as { clicks: number }).clicks)).toBe(1)
    /* and Select mode takes it back */
    await page.evaluate(() => window.mountHarness.setTool('select'))
    await page.waitForSelector('[data-testid="mount-pointer-shield"]')
  })

  it('clears the hover outline when the pointer leaves the frame and when Interact is chosen (CHE-12284 review P2-1)', async () => {
    const box = await iframeBox()
    await page.mouse.move(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-hover-outline"]')
    await page.mouse.move(box.x + box.width + 150, box.y + box.height + 150)
    await page.waitForFunction(() => !document.querySelector('[data-testid="mount-hover-outline"]'))
    expect(await page.evaluate(() => window.mountHarness.state().mount?.hoverId)).toBeNull()
    /* hover again, then switch to Interact via unified Hand tool */
    await page.mouse.move(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-hover-outline"]')
    await selectFrame()
    await page.mouse.move(box.x + 60, box.y + 140) // the title is now the pick, so hover the button
    await page.waitForSelector('[data-testid="mount-hover-outline"]')
    await page.evaluate(() => window.mountHarness.setTool('hand'))
    await page.waitForFunction(() => !document.querySelector('[data-testid="mount-hover-outline"]'))
    expect(await page.evaluate(() => window.mountHarness.state().mount?.hoverId)).toBeNull()
  })

  it('a double-click on a mount frame never enters inline HTML edit (CHE-12284 review P2-2)', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45) // select
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'title')
    await page.mouse.click(box.x + 60, box.y + 45, { count: 2 })
    await new Promise((r) => setTimeout(r, 400))
    expect(await page.$('[data-testid="mount-pointer-shield"].cursor-text')).toBeNull()
    expect(await page.evaluate(() => !!document.querySelector('.cursor-text'))).toBe(false)
    /* hover hit-testing still works */
    await page.mouse.move(box.x + 60, box.y + 140)
    await page.waitForFunction(() => window.mountHarness.state().mount?.hoverId === 'cta')
  })

  it('(d) Inspector edits update the iframe live; a shared node shows the refusal badge', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45) // title
    await page.waitForSelector('[data-testid="mount-section-layout"]')
    for (const g of ['layout', 'appearance', 'typography'])
      expect(await page.$(`[data-testid="mount-section-${g}"]`)).not.toBeNull()
    expect(await page.$('[data-testid="mount-refusal-badge"]')).toBeNull()

    await selectAllIn('[data-testid="mount-prop-padding"]')
    await page.keyboard.type('24')
    await page.keyboard.press('Enter')
    await expect.poll(() => mountDoc(() => document.getElementById('title')!.style.padding)).toBe('24px')
    await selectAllIn('[data-testid="mount-prop-text"]')
    await page.keyboard.type('Edited live')
    await expect.poll(() => mountDoc(() => document.getElementById('title')!.textContent)).toBe('Edited live')

    /* the shared CTA: refused, with its ownership class and use count */
    await page.mouse.click(box.x + 60, box.y + 140)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'cta')
    await page.waitForSelector('[data-testid="mount-refusal-badge"]')
    const badge = await page.$eval('[data-testid="mount-refusal-badge"]', (el) => el.textContent)
    expect(badge).toContain('SHARED_COMPONENT')
    expect(badge).toContain('Used in 12 places')
    expect(await page.$eval('[data-testid="mount-prop-padding"]', (el) => (el as HTMLInputElement).disabled)).toBe(true)
    expect(await mountDoc(() => document.getElementById('cta')!.style.padding)).toBe('')
    expect(errors).toEqual([])
  })

  it('ignores messages from a window that is not the mount iframe', async () => {
    const before = await page.evaluate(() => JSON.stringify(window.mountHarness.state().mount?.nodes?.length))
    await page.evaluate(() => {
      window.postMessage({ protocol: 'doop-mount/v1', type: 'mount:selection', nodeId: 'cta' }, '*')
    })
    await new Promise((r) => setTimeout(r, 200))
    expect(await page.evaluate(() => window.mountHarness.state().mount?.selectedId)).toBeNull()
    expect(before).toBe('1')
  })
  it('keeps an unfinished hex value after blur and after the selection moves away and back (CHE-12284 review P1)', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45) // title
    await page.waitForSelector('[data-testid="mount-prop-color"]')
    await page.click('[data-testid="mount-prop-color"]', { count: 3 })
    await page.keyboard.type('#12')
    await page.click('[data-testid="mount-inspector-name"]')
    const hex = () => page.$eval('[data-testid="mount-prop-color"]', (el) => (el as HTMLInputElement).value)
    expect(await hex()).toBe('#12')
    /* select the CTA, then the title again: the unsent draft is still there */
    await page.mouse.click(box.x + 60, box.y + 140)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'cta')
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'title')
    await page.waitForSelector('[data-testid="mount-prop-color"]')
    expect(await hex()).toBe('#12')
    /* Esc discards it explicitly */
    await page.click('[data-testid="mount-prop-color"]')
    await page.keyboard.press('Escape')
    expect(await hex()).not.toBe('#12')
  })

  it('while following a peer, Hand keeps the shield: the follower watches the mount, never plays it', async () => {
    await selectFrame()
    await page.evaluate(() => window.mountHarness.setFollowing('peer'))
    await page.evaluate(() => window.mountHarness.setTool('hand'))
    await new Promise((r) => setTimeout(r, 200))
    expect(await page.$('[data-testid="mount-pointer-shield"]')).not.toBeNull()
    await mountDoc(() => {
      ;(window as unknown as { clicks: number }).clicks = 0
      document
        .getElementById('cta')!
        .addEventListener('click', () => ((window as unknown as { clicks: number }).clicks += 1))
    })
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 140)
    expect(await mountDoc(() => (window as unknown as { clicks: number }).clicks)).toBe(0)
    /* stopping the follow hands the pointer back */
    await page.evaluate(() => window.mountHarness.setFollowing(null))
    await page.waitForFunction(() => !document.querySelector('[data-testid="mount-pointer-shield"]'))
    await page.mouse.click(box.x + 60, box.y + 140)
    expect(await mountDoc(() => (window as unknown as { clicks: number }).clicks)).toBe(1)
    await page.evaluate(() => window.mountHarness.setTool('select'))
  })

  it('(CHE-12843) unified Select/Hand hides inspection chrome in Hand mode and restores it without reloading', async () => {
    expect(await page.$('[data-testid="mount-mode-toggle"]')).toBeNull()
    await selectFrame()
    expect(await page.$('[data-testid="mount-mode-toggle"]')).toBeNull()
    expect(await page.$('[data-testid="mount-selection-box"]')).not.toBeNull()
    await page.evaluate(() => window.mountHarness.setTool('hand'))
    await page.waitForFunction(() => !document.querySelector('[data-testid="mount-selection-box"]'))
    expect(await page.$('[data-testid="mount-pointer-shield"]')).toBeNull()
    await page.evaluate(() => window.mountHarness.setTool('select'))
    await page.waitForSelector('[data-testid="mount-selection-box"]')
    expect(await page.$('[data-testid="mount-pointer-shield"]')).not.toBeNull()
    /* deselecting the frame clears the selection box */
    await page.evaluate(() => (window as never as { mountHarness: { deselect: () => void } }).mountHarness.deselect())
    await page.waitForFunction(() => !document.querySelector('[data-testid="mount-selection-box"]'))
  })

  it('(CHE-12503) leads the frame title and the Layers row with the Compose cube, no trailing badge', async () => {
    for (const where of ['[data-frame-title]', '[data-row-key="f"]']) {
      await page.waitForSelector(`${where} [data-testid="frame-kind-icon"]`)
      const t = await page.$eval(`${where} [data-testid="frame-kind-icon"]`, (el) => ({
        kind: el.getAttribute('data-kind'),
        title: el.getAttribute('title'),
        script: el.querySelectorAll('script, foreignObject').length,
      }))
      expect(t).toEqual({ kind: 'compose', title: 'Jetpack Compose', script: 0 })
    }
    expect(await page.$('[data-testid="mount-badge"]')).toBeNull()
  })

  it('(CHE-12365) selecting an element unfolds and highlights its Layers row', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45) // title, nested under root
    await page.waitForSelector('[data-testid="mount-layer-row"][data-node-id="title"][aria-selected="true"]')
    expect(
      await page.$$eval('[data-testid="mount-layer-row"]', (rows) => rows.map((r) => r.getAttribute('data-node-id'))),
    ).toEqual(['root', 'title', 'cta'])
    const visible = await page.$eval('[data-testid="mount-layer-row"][data-node-id="title"]', (el) => {
      const r = el.getBoundingClientRect()
      return r.top >= 0 && r.bottom <= window.innerHeight
    })
    expect(visible).toBe(true)
  })

  it('(CHE-12383) a double-click on a LOCAL text node opens the inline canvas text input at node bounds', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'title')
    await page.mouse.click(box.x + 60, box.y + 45, { count: 2 })
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'mount-inline-text-editor')
  })

  it('(CHE-12365/CHE-12383) the Code tab editor shows the source line and sends host:applySource, keeping unsent edits', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-tab-code"]')
    await page.click('[data-testid="mount-tab-code"]')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    expect(await page.$eval('[data-testid="mount-source-highlight"]', (el) => el.getAttribute('data-line'))).toBe('2')
    expect(await page.$eval('[data-testid="mount-source-path"]', (el) => el.textContent)).toBe('src/Title.txt:2')
    await page.click('[data-testid="mount-source-editor"]')
    await page.keyboard.press('End')
    await page.keyboard.type(' edited')
    /* the edit applies as it is typed, with no click */
    await expect
      .poll(() => mountDoc(() => (window as unknown as { lastApply?: { content: string } }).lastApply?.content ?? ''))
      .toContain(' edited')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mount-source-status"]')?.getAttribute('data-status') === 'applied',
    )
    /* switching selection and back shows the applied edit */
    await page.mouse.click(box.x + 60, box.y + 140)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'cta')
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'title')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    expect(
      await page.$eval('[data-testid="mount-source-editor"]', (el) => (el as HTMLTextAreaElement).value),
    ).toContain(' edited')
    const sent = await mountDoc(
      () =>
        (window as unknown as { lastApply: { type: string; filePath: string; content: string; baseSha256: string } })
          .lastApply,
    )
    expect(sent.type).toBe('host:applySource')
    expect(sent.filePath).toBe('src/Title.txt')
    expect(sent.content).toContain(' edited')
    expect(sent.baseSha256).toMatch(/^sha-/)
    /* a failing apply shows the error and keeps the edit */
    await page.click('[data-testid="mount-source-editor"]')
    await page.keyboard.type('FAIL')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mount-source-status"]')?.getAttribute('data-status') === 'error',
    )
    expect(
      await page.$eval('[data-testid="mount-source-editor"]', (el) => (el as HTMLTextAreaElement).value),
    ).toContain('FAIL')
  })

  it('(CHE-12365) an unsent Inspector draft and hidden panels survive a reload', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-prop-color"]')
    await page.click('[data-testid="mount-prop-color"]', { count: 3 })
    await page.keyboard.type('#12')
    await page.click('[data-testid="mount-inspector-name"]')
    await page.evaluate(() => {
      ;(window as never as { mountHarness: { hideLayers: () => void } }).mountHarness.hideLayers()
    })
    await page.reload()
    await page.waitForFunction(() => typeof window.mountHarness === 'object')
    await page.evaluate(
      (frame) => window.mountHarness.seed(frame),
      frameFor(fixtureUrl('neutralMountPage.html')) as never,
    )
    await page.waitForFunction(() => (window.mountHarness.state().mount?.nodes?.length ?? 0) > 0)
    /* the store is hydrated from localStorage at creation: Layers is still hidden after F5 */
    expect(
      await page.evaluate(() =>
        (window as never as { mountHarness: { layersOpen: () => boolean } }).mountHarness.layersOpen(),
      ),
    ).toBe(false)
    expect(await page.evaluate(() => localStorage.getItem('doop-panel-prefs-v1'))).toBe('{"layers":false}')
    const b2 = await iframeBox()
    await page.mouse.click(b2.x + 60, b2.y + 45)
    await page.waitForSelector('[data-testid="mount-prop-color"]')
    expect(await page.$eval('[data-testid="mount-prop-color"]', (el) => (el as HTMLInputElement).value)).toBe('#12')
  })

  const padding = () => mountDoc(() => parseInt(document.getElementById('title')!.style.padding, 10) || 0)

  it('confirms source reset and preserves unsent edits on cancel', async () => {
    await selectFrame()
    await page.click('[data-testid="mount-tab-code"]')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    await clickWhenStill('[data-testid="mount-source-editor"]')
    await page.keyboard.type(' unsent')
    const edited = await page.$eval('[data-testid="mount-source-editor"]', (el) => (el as HTMLTextAreaElement).value)
    await clickWhenStill('[data-testid="mount-source-reset"]')
    expect(await page.$eval('[data-testid="mount-source-editor"]', (el) => (el as HTMLTextAreaElement).value)).toBe(
      edited,
    )
    await clickWhenStill('[data-testid="mount-source-reset-cancel"]')
    expect(await page.$eval('[data-testid="mount-source-editor"]', (el) => (el as HTMLTextAreaElement).value)).toBe(
      edited,
    )
    await clickWhenStill('[data-testid="mount-source-reset"]')
    await clickWhenStill('[data-testid="mount-source-reset-confirm"]')
    /* the reloaded build's editor is there, and holds exactly the original text: no editor at all is a failure */
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="mount-source-editor"]') as HTMLTextAreaElement | null)?.value ===
        'line one\nTitle line\nButton line\n',
    )
    expect(
      await mountDoc(() =>
        JSON.parse((window as unknown as { fixtureStore: Storage }).fixtureStore.getItem('lastSourceReset')!),
      ),
    ).toMatchObject({
      type: 'host:reset',
      filePath: 'src/Title.txt',
    })
  })

  it('shows the new build’s source in the open Code tab after the mount reloads', async () => {
    await selectFrame()
    await page.click('[data-testid="mount-tab-code"]')
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="mount-source-editor"]') as HTMLTextAreaElement | null)?.value ===
        'line one\nTitle line\nButton line\n',
    )
    /* the next build says something else; a reset reloads the page as a new build would */
    await clickWhenStill('[data-testid="mount-source-editor"]')
    await page.keyboard.type(' unsent')
    await mountDoc(() =>
      (window as unknown as { fixtureStore: Storage }).fixtureStore.setItem(
        'nextSourceText',
        'new build\nTitle line v2\nButton line v2\n',
      ),
    )
    await clickWhenStill('[data-testid="mount-source-reset"]')
    await clickWhenStill('[data-testid="mount-source-reset-confirm"]')
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="mount-source-editor"]') as HTMLTextAreaElement | null)?.value ===
        'new build\nTitle line v2\nButton line v2\n',
    )
    await mountDoc(() => (window as unknown as { fixtureStore: Storage }).fixtureStore.removeItem('nextSourceText'))
  })

  it('widens the code inspector and gives the editor room', async () => {
    await selectFrame()
    await page.click('[data-testid="mount-tab-code"]')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="mount-inspector"]')?.getBoundingClientRect().width ?? 0) >= 440,
    )
    expect(
      await page.$eval('[data-testid="mount-source-editor"]', (el) => el.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(320)
    await page.focus('[aria-label="Resize inspector"]')
    await page.keyboard.press('End')
    expect(await page.$eval('[aria-label="Resize inspector"]', (el) => el.getAttribute('aria-valuenow'))).toBe('720')
    await page.waitForFunction(
      () =>
        Math.abs(
          (document.querySelector('[data-testid="mount-inspector"]')?.getBoundingClientRect().width ?? 0) - 720,
        ) < 1,
    )
    await page.click('[data-testid="mount-tab-design"]')
    await page.waitForFunction(
      () =>
        Math.abs(
          (document.querySelector('[data-testid="mount-inspector"]')?.getBoundingClientRect().width ?? 0) - 260,
        ) < 1,
    )
  })

  it('(CHE-12365) a numeric field steps with the wheel only while focused and a scrub-style Arrow key updates the mount', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-prop-padding"]')
    await page.click('[data-testid="mount-prop-padding"]', { count: 3 })
    await page.keyboard.type('10')
    await page.keyboard.press('Enter')
    await expect.poll(() => mountDoc(() => document.getElementById('title')!.style.padding)).toBe('10px')
    await page.focus('[data-testid="mount-prop-padding"]')
    const r = await page.$eval('[data-testid="mount-prop-padding"]', (el) => {
      const b = el.getBoundingClientRect()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    })
    await page.mouse.move(r.x, r.y)
    await page.mouse.wheel({ deltaY: -100 })
    await expect.poll(() => mountDoc(() => document.getElementById('title')!.style.padding)).toBe('11px')
    expect(await padding()).toBe(11)
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => mountDoc(() => document.getElementById('title')!.style.padding)).toBe('10px')
  })

  it('(CHE-12365) a value the mount rejects shows a field hint, never the shared-node banner', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-prop-padding"]')
    await page.click('[data-testid="mount-prop-padding"]', { count: 3 })
    await page.keyboard.type('220')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-testid="mount-prop-hint-padding"]')
    expect(await page.$eval('[data-testid="mount-prop-hint-padding"]', (el) => el.textContent)).toContain(
      'out of range',
    )
    expect(await page.$('[data-testid="mount-refusal-badge"]')).toBeNull()
    expect(await padding()).not.toBe(220)
    /* the typed value is not thrown away */
    expect(await page.$eval('[data-testid="mount-prop-padding"]', (el) => (el as HTMLInputElement).value)).toBe('220')
  })

  it('(CHE-12365) the origin badge opens the resolution trace and Reset reverts a live override', async () => {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-prop-origin-padding"]')
    expect(await page.$eval('[data-testid="mount-prop-origin-padding"]', (el) => el.textContent)).toBe('Local')
    await page.click('[data-testid="mount-prop-padding"]', { count: 3 })
    await page.keyboard.type('30')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="mount-prop-origin-padding"]')?.getAttribute('data-origin') ===
        'LIVE_OVERRIDE',
    )
    await page.click('[data-testid="mount-prop-origin-padding"]')
    await page.waitForSelector('[data-testid="mount-prop-trace-padding"]')
    const layers = await page.$$eval('[data-testid="mount-trace-layer"]', (els) =>
      els.map((e) => ({ active: e.getAttribute('data-active'), text: e.textContent })),
    )
    expect(layers[0]!.active).toBe('true')
    expect(layers[1]!.active).toBe('false')
    expect(layers[1]!.text).toContain('a live override is applied')
    await page.click('[data-testid="mount-prop-reset-padding"]')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="mount-prop-origin-padding"]')?.getAttribute('data-origin') ===
        'INLINE_LITERAL',
    )
    expect(await padding()).not.toBe(30)
  })

  /** the field, the trace's origin and the padding the mount renders, read together */
  const readAll = async () => ({
    field: await page.$eval('[data-testid="mount-prop-padding"]', (el) => (el as HTMLInputElement).value),
    origin: await page.$eval('[data-testid="mount-prop-origin-padding"]', (el) => el.getAttribute('data-origin')),
    mount: await mountDoc(() => parseInt(getComputedStyle(document.getElementById('title')!).paddingLeft, 10)),
  })

  async function overrideThenReset(rejected: string | null) {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-prop-padding"]')
    const shown = await readAll()
    /* the default: what the mount renders before any edit, shown as the field's value */
    const before = { field: String(shown.mount), origin: shown.origin, mount: shown.mount }
    await page.click('[data-testid="mount-prop-padding"]', { count: 3 })
    await page.keyboard.type('30')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="mount-prop-origin-padding"]')?.getAttribute('data-origin') ===
        'LIVE_OVERRIDE',
    )
    if (rejected !== null) {
      await page.click('[data-testid="mount-prop-padding"]', { count: 3 })
      await page.keyboard.type(rejected)
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-testid="mount-prop-hint-padding"]')
      expect((await readAll()).field).toBe(rejected)
    }
    await page.click('[data-testid="mount-prop-origin-padding"]')
    await page.click('[data-testid="mount-prop-reset-padding"]')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="mount-prop-origin-padding"]')?.getAttribute('data-origin') ===
        'INLINE_LITERAL',
    )
    return before
  }

  it('(RC-269) Reset after a rejected value puts the field, trace and mount back on the default', async () => {
    const before = await overrideThenReset('220')
    expect(await readAll()).toEqual(before)
  })

  it('(RC-269 control) Reset with no rejected value puts the field, trace and mount back on the default', async () => {
    const before = await overrideThenReset(null)
    expect(await readAll()).toEqual(before)
  })
})

/* A mount URL that is not a `.html` file: the shape of a real Compose mount (`/api/mounts/<app>/?screen=<key>`), which
   is what `isHtmlVectorMount` and `parseStaticMountTarget` take for a screen with a server backdrop and deep-zoom
   tiles. The Chromium rig serves only files, so the page intercepts that route: the document is the built mount
   fixture, and the snapshot request gets a counted 1x1 PNG. Tile
   requests are counted too: there must be none (RC-631). */
describe.skipIf(!findBrowserPath())('neutral mount on the mounts route (doop-mount/v1)', { timeout: 60_000 }, () => {
  const MOUNT_ROUTE = '/api/mounts/fixture/'
  const MOUNT_URL = `${MOUNT_ROUTE}?screen=Home`
  const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  )
  /** an opaque one-colour PNG of `w` x `h`, a stand-in for a real picture of the whole frame */
  const opaquePng = (w: number, h: number) =>
    sharp({ create: { width: w, height: h, channels: 3, background: '#606060' } })
      .png()
      .toBuffer()
  const pages = pagePerTest()
  let page: Page
  /** every request the route answered, by what it was for */
  let served: { tiles: string[]; snapshots: string[] }
  let mountHtml: string
  /** RC-52: answer the server snapshot with a 404, as while a screen has none yet (the backdrop is still loading) */
  let snapshotMissing = false
  /** what the server snapshot answers with: the 1x1 PNG, or a real full-frame picture */
  let snapshotPng: Buffer = PNG_1X1

  /** `caps` is the mount's advertised capabilities (the fixture reads `?caps=`) */
  const mountPath = (caps?: string, extra = '') => (caps ? `${MOUNT_URL}&caps=${caps}${extra}` : `${MOUNT_URL}${extra}`)

  /* The synchronous layout controls read the canvas in the same render task as the host.
     The separate isolated test above exercises the message-based crop path. */
  const readableFrames = () =>
    page.evaluate(() => {
      const set = Element.prototype.setAttribute
      Element.prototype.setAttribute = function (name: string, value: string) {
        set.call(this, name, name === 'sandbox' ? `${value} allow-same-origin` : value)
      }
    })
  async function openMount(caps?: string, size = { width: 400, height: 300 }, extra = '') {
    const frame: Frame = {
      id: 'f',
      canvasId: 'c',
      name: 'Mounted',
      x: 0,
      y: 0,
      ...size,
      html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${mountPath(caps, extra)}"></head><body></body></html>`,
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'u',
    }
    await page.evaluate((f) => window.mountHarness.seed(f), frame as never)
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    await page.waitForFunction(() => window.mountHarness.state().mount?.ready === true)
  }
  async function mountDoc<T>(fn: () => T): Promise<T> {
    const el = (await page.$('[data-testid="neutral-extension-mount"]')) as ElementHandle<HTMLIFrameElement>
    return (await el.contentFrame())!.evaluate(fn)
  }
  async function box(testId: string) {
    return (await (await page.$(`[data-testid="${testId}"]`))!.boundingBox())!
  }

  let mountHeaders: Record<string, string> = {}

  beforeEach(async () => {
    served = { tiles: [], snapshots: [] }
    snapshotMissing = false
    snapshotPng = PNG_1X1
    /* the built fixture page, read once from the shared fixture server (its own scripts are inline or absolute) */
    mountHtml ||= await (await fetch(fixtureUrl('neutralMountPage.html'))).text()
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1400, height: 900 })
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/mount-origin')
        return void request.respond({ status: 200, contentType: 'application/json', body: '{"origin":null}' })
      if (!url.pathname.startsWith(MOUNT_ROUTE)) return void request.continue()
      const rest = url.pathname.slice(MOUNT_ROUTE.length)
      if (rest === 'tile') {
        served.tiles.push(url.search)
        return void request.respond({ status: 200, contentType: 'image/png', body: PNG_1X1 })
      }
      if (rest === 'snapshots/Home.png') {
        served.snapshots.push(url.search)
        if (snapshotMissing) return void request.respond({ status: 404, body: 'not found' })
        return void request.respond({ status: 200, contentType: 'image/png', body: snapshotPng })
      }
      if (rest === '')
        return void request.respond({ status: 200, contentType: 'text/html', headers: mountHeaders, body: mountHtml })
      return void request.respond({ status: 404, body: 'not found' })
    })
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => typeof window.mountHarness === 'object')
  })

  it('serves the fixture as a real mount: the document comes from the route and the backdrop is asked for', async () => {
    await openMount()
    expect(
      await page.$eval(
        '[data-testid="neutral-extension-mount"]',
        (el) => new URL((el as HTMLIFrameElement).src).pathname,
      ),
    ).toBe(MOUNT_ROUTE)
    expect(await mountDoc(() => window.location.search)).toBe('?screen=Home')
    await page.waitForSelector('[data-testid="mount-backdrop"]')
    expect(served.snapshots.length).toBeGreaterThan(0)
  })

  it('RC-549: an isolated mount keeps being cropped: crop, second crop, clear', async () => {
    /* a page Doop cannot read, as the server serves mounts: sandboxed by header, telling its canvas in messages */
    mountHtml = `<!doctype html><html><head><script>(${String(mountPageBridge)})('${MOUNT_PAGE_PROTOCOL}', false)</script></head>
      <body style="margin:0"><canvas style="width:100vw;height:100vh"></canvas><script>
        const canvas = document.querySelector('canvas')
        const draw = (crop) => {
          canvas.width = crop ? Math.round(crop.width * crop.scale) : innerWidth
          canvas.height = crop ? Math.round(crop.height * crop.scale) : innerHeight
        }
        const post = (m) => parent.postMessage({ protocol: 'doop-mount/v1', ...m }, '*')
        addEventListener('message', (e) => {
          if (e.data.type === 'host:setViewportCrop') requestAnimationFrame(() => draw(e.data.crop))
        })
        draw(null)
        post({ type: 'mount:ready', preview: 'Home', viewport: { width: 400, height: 300 }, capabilities: ['viewportCrop'] })
      </script></body></html>`
    mountHeaders = { 'content-security-policy': 'sandbox allow-scripts allow-forms' }
    onTestFinished(() => {
      mountHtml = ''
      mountHeaders = {}
    })
    await openMount()
    const applied = () =>
      page.$eval('[data-testid="neutral-extension-mount"]', (el) => el.getAttribute('data-mount-crop'))
    await zoomTo(2)
    await expect.poll(applied).toMatch(/@/)
    const first = await applied()
    await zoomTo(6)
    await expect.poll(applied).not.toBe(first)
    expect(await applied()).toMatch(/@/)
    await zoomTo(1)
    await expect.poll(applied).toBeNull()
  })

  it('without viewportCrop, 334% asks the server for no tile and posts no crop', async () => {
    await openMount()
    await page.evaluate(() => window.mountHarness.setZoom(3.34))
    await new Promise((r) => setTimeout(r, 500))
    expect(served.tiles).toEqual([])
    expect(await mountDoc(() => (window as unknown as { cropLog: unknown[] }).cropLog)).toEqual([])
  })

  it('at 100% the viewport and the iframe are the frame size and no crop is posted', async () => {
    await openMount()
    await new Promise((r) => setTimeout(r, 300))
    const viewport = await box('neutral-mount-viewport')
    const iframe = await box('neutral-extension-mount')
    expect({ w: viewport.width, h: viewport.height }).toEqual({ w: 400, h: 300 })
    expect(iframe).toEqual(viewport)
    expect(await mountDoc(() => (window as unknown as { cropLog: unknown[] }).cropLog)).toEqual([])
  })
  /* CHE-13044 S3: the live client crop, on the same route and the same page. */
  const cropLog = () =>
    mountDoc(
      () =>
        (window as unknown as { cropLog: { crop: { scale: number; baseWidth: number; baseHeight: number } | null }[] })
          .cropLog,
    )
  const wireLog = () =>
    mountDoc(() =>
      (window as unknown as { wireLog: { type: string; crop?: unknown }[] }).wireLog.map((m) => ({ ...m })),
    )
  /** the camera at `zoom` with the frame's top-left 100 px in from the stage's left and 50 px down: the world sits at
   *  (300, 80) in CSS px before its own zoom, so a plain `setZoom` would push the frame off stage at high zoom */
  const zoomTo = (zoom: number) =>
    page.evaluate((z) => window.mountHarness.setViewport(100 - 300 * z, 50 - 80 * z, z), zoom)
  const pageLoadId = () => mountDoc(() => (window as unknown as { pageLoadId: number }).pageLoadId)
  const until = async (what: string, ready: () => Promise<boolean>) => {
    const deadline = Date.now() + 8_000
    while (!(await ready())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
      await new Promise((r) => setTimeout(r, 40))
    }
  }

  it.each([1.5, 3.34, 16])(
    'at %s x the mount draws a crop with the frame as its base, asks for no tile and keeps its page',
    async (zoom) => {
      await readableFrames()
      await openMount('viewportCrop')
      await new Promise((r) => setTimeout(r, 400))
      const tilesBefore = served.tiles.length
      const loadId = await pageLoadId()
      // Receiving a crop request precedes drawing it; hold the draw to exercise that CI interleaving.
      await mountDoc(() => (window as unknown as { holdDraws: (all: boolean) => void }).holdDraws(true))
      await zoomTo(zoom)
      await until('a crop', async () => (await cropLog()).some((m) => m.crop !== null))
      expect(
        await page.$eval('[data-testid="neutral-extension-mount"]', (el) => el.getAttribute('data-mount-crop')),
      ).toBeNull()
      await mountDoc(() => {
        setTimeout(() => (window as unknown as { stepDraws: () => number }).stepDraws(), 200)
      })
      const sent = (await cropLog()).filter((m) => m.crop).at(-1)!.crop!
      expect(sent).toMatchObject({ baseWidth: 400, baseHeight: 300 })
      expect(sent.scale).toBeGreaterThanOrEqual(zoom)
      await page.waitForFunction(() =>
        /@/.test(
          document.querySelector('[data-testid="neutral-extension-mount"]')?.getAttribute('data-mount-crop') ?? '',
        ),
      )
      expect(
        await page.$eval('[data-testid="neutral-extension-mount"]', (el) => el.getAttribute('data-mount-crop')),
      ).toMatch(/@/)
      expect(
        await mountDoc(() => (window as unknown as { drawnCrop: { scale: number } | null }).drawnCrop),
      ).toMatchObject({ scale: sent.scale })
      await new Promise((r) => setTimeout(r, 400))
      expect(served.tiles.length, `tiles asked for: ${served.tiles.join(' | ')}`).toBe(tilesBefore)
      expect(await pageLoadId()).toBe(loadId)
    },
  )

  it('keeps one page load across 100%, 334%, 1600% and back, and posts crop null at the end', async () => {
    await openMount('viewportCrop')
    const loadId = await pageLoadId()
    for (const zoom of [3.34, 16, 1]) {
      await zoomTo(zoom)
      await new Promise((r) => setTimeout(r, 300))
      expect(await pageLoadId()).toBe(loadId)
    }
    expect((await cropLog()).at(-1)!.crop).toBeNull()
    expect(
      await page.$eval('[data-testid="neutral-extension-mount"]', (el) => el.hasAttribute('data-mount-crop')),
    ).toBe(false)
    const viewport = await box('neutral-mount-viewport')
    expect({ w: viewport.width, h: viewport.height }).toEqual({ w: 400, h: 300 })
  })

  /* RC-249 review: the clear goes out from the release crop (the whole frame at 1x) once the mount drew it */
  it('an export at 334% posts the release crop, crop null, then captureSnapshot, then the crop again', async () => {
    await openMount('viewportCrop')
    await zoomTo(3.34)
    await until('a crop', async () => (await cropLog()).some((m) => m.crop !== null))
    await mountDoc(() => void ((window as unknown as { wireLog: unknown[] }).wireLog.length = 0))
    expect(await page.evaluate(() => window.mountHarness.exportSnapshot('f', 1))).not.toBeNull()
    await until('the crop to come back', async () => (await wireLog()).length >= 4)
    const wire = await wireLog()
    expect(wire.map((m) => m.type)).toEqual([
      'setViewportCrop',
      'setViewportCrop',
      'captureSnapshot',
      'setViewportCrop',
    ])
    expect(wire[0]!.crop).toEqual({ x: 0, y: 0, width: 400, height: 300, scale: 1, baseWidth: 400, baseHeight: 300 })
    expect(wire[1]!.crop).toBeNull()
    expect(wire[3]!.crop).not.toBeNull()
  })

  /* RC-52: the frame jumped while zooming because the layout moved to a crop before the mount had drawn it, so for a
     frame the old picture sat at the new crop's place and scale. Every change of the layout's crop must land in the
     animation frame in which the mount draws that crop (the fixture draws like Compose: a dispatcher hop, then a frame).
     RC-93: a clear lands as soon as the mount has it, before its next frame lays the screen out at the window size. */
  it('moves the frame to a crop only in the animation frame where the mount draws it', async () => {
    await readableFrames()
    await openMount('viewportCrop')
    await new Promise((r) => setTimeout(r, 300))
    const iframe = (await page.$('[data-testid="neutral-extension-mount"]')) as ElementHandle<HTMLIFrameElement>
    await page.evaluate((el) => {
      const w = window as unknown as { frameCount: number; layoutLog: unknown[] }
      w.frameCount = 0
      w.layoutLog = []
      const tick = () => {
        w.frameCount++
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      const mountWin = (el as HTMLIFrameElement).contentWindow as unknown as {
        drawnCrop: { x: number; y: number; width: number; height: number; scale: number } | null
        drawnAtFrame: number
      }
      const key = (c: typeof mountWin.drawnCrop) => (c ? `${c.x},${c.y},${c.width},${c.height}@${c.scale}` : null)
      const wanted = mountWin as unknown as { wantCrop?: typeof mountWin.drawnCrop }
      new MutationObserver(() =>
        w.layoutLog.push({
          layout: el.getAttribute('data-mount-crop'),
          frame: w.frameCount,
          drawn: key(mountWin.drawnCrop),
          drawnAtFrame: mountWin.drawnAtFrame,
          received: wanted.wantCrop === undefined ? 'none' : key(wanted.wantCrop),
        }),
      ).observe(el, { attributes: true, attributeFilter: ['data-mount-crop'] })
    }, iframe)
    for (const zoom of [1.5, 3.34, 16, 12, 2.2, 1]) {
      await zoomTo(zoom)
      await new Promise((r) => setTimeout(r, 250))
    }
    /* a quick pinch: one camera step per 16 ms, so crops go out while the camera still moves */
    await page.evaluate(async () => {
      for (let i = 0; i <= 40; i++) {
        const z = 1.2 * Math.pow(10 / 1.2, i / 40)
        window.mountHarness.setViewport(100 - 300 * z, 50 - 80 * z, z)
        await new Promise((r) => setTimeout(r, 16))
      }
    })
    await new Promise((r) => setTimeout(r, 500))
    const log = await page.evaluate(
      () =>
        (
          window as unknown as {
            layoutLog: {
              layout: string | null
              frame: number
              drawn: string | null
              drawnAtFrame: number
              received: string | null
            }[]
          }
        ).layoutLog,
    )
    expect(log.length).toBeGreaterThan(4)
    const early = log.filter((e) =>
      e.layout === null ? e.received !== null : e.layout !== e.drawn || e.frame !== e.drawnAtFrame,
    )
    expect(log.some((e) => e.layout === null)).toBe(true)
    expect(early, JSON.stringify(log)).toEqual([])
  })

  type VisualSample = {
    frame: number
    scaleX: number
    scaleY: number
    driftX: number
    driftY: number
    gapRightPx: number
    gapBottomPx: number
    canvasW: number
    canvasH: number
    clientW: number
    clientH: number
    zoom: number
    crop: string | null
  }
  /** samples, every animation frame, where the canvas's landmark paints against where the frame wants it */
  async function startVisualProbe(frameW: number, frameH: number) {
    const iframe = (await page.$('[data-testid="neutral-extension-mount"]')) as ElementHandle<HTMLIFrameElement>
    await page.evaluate(
      (el, fw, fh) => {
        const w = window as unknown as {
          visualSamples: VisualSample[]
          stopVisualProbe?: () => void
        }
        w.visualSamples = []
        let running = true
        let frameNo = 0
        const mountWin = (el as HTMLIFrameElement).contentWindow as unknown as {
          __fixtureCanvas: HTMLCanvasElement
          drawnCrop: { x: number; y: number; width: number; height: number; scale: number } | null
          devicePixelRatio: number
        }
        const viewportEl = document.querySelector('[data-testid="neutral-mount-viewport"]')!
        const wrapperEl = document.querySelector('[data-testid="mount-crop-wrapper"]')!
        const sample = () => {
          if (!running) return
          frameNo++
          const canvas = mountWin.__fixtureCanvas
          const dpr = Math.max(1, mountWin.devicePixelRatio || 1)
          const ir = el.getBoundingClientRect()
          const vr = viewportEl.getBoundingClientRect()
          const wr = wrapperEl.getBoundingClientRect()
          const drawn = mountWin.drawnCrop
          if (canvas && canvas.width > 0 && canvas.height > 0 && vr.width > 0 && vr.height > 0) {
            const zoom = vr.width / fw
            /* where the landmark (fw*0.25..0.75, fh*0.25..0.75) actually paints on screen from the canvas backing buffer */
            const lx0 = fw * 0.25
            const ly0 = fh * 0.25
            const lw = fw * 0.5
            const lh = fh * 0.5
            let bx0: number, by0: number, bw: number, bh: number, contentRightBuf: number, contentBottomBuf: number
            if (drawn) {
              const s = drawn.scale * dpr
              bx0 = (lx0 - drawn.x) * s
              by0 = (ly0 - drawn.y) * s
              bw = lw * s
              bh = lh * s
              contentRightBuf = (fw - drawn.x) * s
              contentBottomBuf = (fh - drawn.y) * s
            } else {
              bx0 = canvas.width * 0.25
              by0 = canvas.height * 0.25
              bw = canvas.width * 0.5
              bh = canvas.height * 0.5
              contentRightBuf = canvas.width
              contentBottomBuf = canvas.height
            }
            const actualX0 = ir.left + (bx0 / canvas.width) * ir.width
            const actualY0 = ir.top + (by0 / canvas.height) * ir.height
            const actualW = (bw / canvas.width) * ir.width
            const actualH = (bh / canvas.height) * ir.height
            const expectedX0 = vr.left + (lx0 / fw) * vr.width
            const expectedY0 = vr.top + (ly0 / fh) * vr.height
            const expectedW = (lw / fw) * vr.width
            const expectedH = (lh / fh) * vr.height
            /* right/bottom edge of drawn frame content vs visible crop wrapper on stage (detects #f6f5f8 canvas gaps) */
            const visRight = Math.min(window.innerWidth, vr.right, wr.right)
            const visBottom = Math.min(window.innerHeight, vr.bottom, wr.bottom)
            const drawnRight = ir.left + (Math.min(canvas.width, contentRightBuf) / canvas.width) * ir.width
            const drawnBottom = ir.top + (Math.min(canvas.height, contentBottomBuf) / canvas.height) * ir.height
            const gapRightPx = Math.max(0, visRight - drawnRight)
            const gapBottomPx = Math.max(0, visBottom - drawnBottom)
            w.visualSamples.push({
              frame: frameNo,
              scaleX: actualW / expectedW,
              scaleY: actualH / expectedH,
              driftX: Math.abs(actualX0 - expectedX0),
              driftY: Math.abs(actualY0 - expectedY0),
              gapRightPx,
              gapBottomPx,
              canvasW: canvas.width,
              canvasH: canvas.height,
              clientW: canvas.clientWidth,
              clientH: canvas.clientHeight,
              zoom,
              crop: drawn ? `${drawn.x},${drawn.y},${drawn.width},${drawn.height}@${drawn.scale}` : null,
            })
          }
          requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
        w.stopVisualProbe = () => {
          running = false
        }
      },
      iframe,
      frameW,
      frameH,
    )
  }
  const stopVisualProbe = () =>
    page.evaluate(() => {
      const w = window as unknown as { stopVisualProbe?: () => void; visualSamples: VisualSample[] }
      w.stopVisualProbe?.()
      return w.visualSamples
    })

  /* RC-52 round 2: on a narrow frame (375x810 on a 1400px stage) where the iframe grows and shrinks across 100-400%
     zoom, a canvas-backed mount resizes its backing buffer on a later animation frame than the iframe's CSS box.
     Without backing-store scale compensation, growth stretches the old bitmap (1.49x) and shrink squishes the old
     larger buffer with mount-background gaps (0.67x), including across the 100% crossing. */
  /* RC-249: `&oldcanvas=1` draws each crop and the clear on the canvas before it resizes, as Compose does: the clear
     back at 100% is then drawn on the canvas the last crop had (CI saw it once under load, frame 152 of a run) */
  it.each([
    ['', ''],
    [' when the mount draws on its old canvas', '&oldcanvas=1'],
  ])(
    'keeps a canvas-backed mount unstretched and gap-free across growth, shrink and the 100% crossing%s',
    async (_label, mode) => {
      const frameW = 375
      const frameH = 810
      await readableFrames()
      await openMount('viewportCrop', { width: frameW, height: frameH }, `&canvas=1${mode}`)
      await new Promise((r) => setTimeout(r, 300))
      await startVisualProbe(frameW, frameH)
      /* step across 100% crossing UP, zoom-in growth (105->160->240->335->400), zoom-out shrink (242->162->109) and 100% DOWN */
      const anchor = (z: number) =>
        page.evaluate(
          (zoom, fw, fh) => {
            const cx = 300 + fw * 0.5
            const cy = 80 + fh * 0.5
            window.mountHarness.setViewport(700 - cx * zoom, 450 - cy * zoom, zoom)
          },
          z,
          frameW,
          frameH,
        )
      await anchor(1)
      await new Promise((r) => setTimeout(r, 200))
      const pixelChecks: {
        zoom: number
        phase: string
        bgGapPixels: number
        redWidthPx: number
        expectedRedW: number
      }[] = []
      const inspectRenderedPixels = async (zoom: number, phase: string) => {
        const box = await page.evaluate(() => {
          const vr = document.querySelector('[data-testid="neutral-mount-viewport"]')!.getBoundingClientRect()
          const wr = document.querySelector('[data-testid="mount-crop-wrapper"]')!.getBoundingClientRect()
          return {
            left: Math.max(0, Math.ceil(Math.max(vr.left, wr.left)) + 4),
            top: Math.max(0, Math.ceil(Math.max(vr.top, wr.top)) + 4),
            right: Math.min(window.innerWidth, Math.floor(Math.min(vr.right, wr.right)) - 4),
            bottom: Math.min(window.innerHeight, Math.floor(Math.min(vr.bottom, wr.bottom)) - 4),
            cx: Math.round((vr.left + vr.right) / 2),
            cy: Math.round((vr.top + vr.bottom) / 2),
          }
        })
        const png = (await page.screenshot({ type: 'png' })) as Uint8Array
        const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true })
        const ch = info.channels
        let bgGapPixels = 0
        for (let y = box.top; y < box.bottom; y += 2) {
          for (let x = box.left; x < box.right; x += 2) {
            const i = (y * info.width + x) * ch
            if (data[i]! > 235 && data[i + 1]! > 235 && data[i + 2]! > 235) bgGapPixels++
          }
        }
        /* measure actual rendered red landmark width along the vertical centerline */
        let minRedX = info.width
        let maxRedX = -1
        const scanY = Math.max(box.top, Math.min(box.bottom - 1, box.cy))
        for (let x = box.left; x < box.right; x++) {
          const i = (scanY * info.width + x) * ch
          if (data[i]! > 210 && data[i + 1]! < 70 && data[i + 2]! < 70) {
            if (x < minRedX) minRedX = x
            if (x > maxRedX) maxRedX = x
          }
        }
        const redWidthPx = maxRedX >= minRedX ? maxRedX - minRedX + 1 : 0
        const expectedRedW = Math.min(box.right - box.left, frameW * 0.5 * zoom)
        pixelChecks.push({ zoom, phase, bgGapPixels, redWidthPx, expectedRedW })
      }
      for (const z of [1.05, 1.6, 2.4, 3.35, 4.0, 2.42, 1.62, 1.09, 1.0]) {
        await anchor(z)
        if (z === 2.4 || z === 1.62) {
          await new Promise((r) => setTimeout(r, 45))
          await inspectRenderedPixels(z, z === 2.4 ? 'mid-growth' : 'mid-shrink')
        }
        await new Promise((r) => setTimeout(r, 220))
        if (z === 2.4 || z === 1.62 || z === 1.0) await inspectRenderedPixels(z, 'settled')
      }
      const samples = await stopVisualProbe()
      expect(samples.length).toBeGreaterThan(20)
      /* RC-93: the first crop from 100% is drawn before the iframe may grow (growing first would relayout the uncropped
       screen bigger), so in that one frame the far edges may show the backdrop; never stretched or moved */
      const crossing = (i: number) => i > 0 && samples[i - 1]!.crop === null && samples[i]!.crop !== null
      const bad = samples.filter(
        (s, i) =>
          Math.abs(s.scaleX - 1) > 0.03 ||
          Math.abs(s.scaleY - 1) > 0.03 ||
          s.driftX > 4 ||
          s.driftY > 4 ||
          ((s.gapRightPx > 3 || s.gapBottomPx > 3) && !crossing(i)),
      )
      expect(
        samples.filter((s, i) => crossing(i) && (s.gapRightPx > 3 || s.gapBottomPx > 3)).length,
      ).toBeLessThanOrEqual(1)
      expect(bad, JSON.stringify(bad.slice(0, 6))).toEqual([])
      for (const check of pixelChecks) {
        expect(check.bgGapPixels, JSON.stringify(check)).toBe(0)
        expect(Math.abs(check.redWidthPx - check.expectedRedW), JSON.stringify(check)).toBeLessThanOrEqual(6)
      }
    },
  )

  /* RC-249 review P1-A: from 153-155% (a crop short of the frame's height) back to 100%, a mount that draws the clear on
     its old canvas stretched it over the frame: 3.36x and 221 px off from the stage-sized window at 154%, 0.91x tall
     from a crop-sized one at 153%. The clear must only ever be drawn on a frame-sized canvas, also when the mount's
     resize comes late. 109% (a whole-frame crop) is the control. */
  it.each([
    [1.53, false],
    [1.54, false],
    [1.55, false],
    [1.55, true],
    [1.09, false],
    [1.09, true],
  ])(
    'RC-249: from %s x back to 100%, the clear lands in place on its old canvas (resize held: %s)',
    async (from, held) => {
      const frameW = 375
      const frameH = 810
      await readableFrames()
      await openMount('viewportCrop', { width: frameW, height: frameH }, '&canvas=1&oldcanvas=1')
      const centre = (z: number) =>
        page.evaluate((zz) => window.mountHarness.setViewport(700 - 487.5 * zz, 450 - 485 * zz, zz), z)
      await centre(1)
      await new Promise((r) => setTimeout(r, 200))
      await centre(from)
      await new Promise((r) => setTimeout(r, 600))
      const drawnCrop = () =>
        mountDoc(() => (window as unknown as { drawnCrop: { width: number; height: number } | null }).drawnCrop)
      /* the case: a crop short of the frame's height; the control: the whole frame */
      const start = (await drawnCrop())!
      expect(start.height < frameH, JSON.stringify(start)).toBe(from > 1.5)
      await startVisualProbe(frameW, frameH)
      const mount = (await (
        (await page.$('[data-testid="neutral-extension-mount"]')) as ElementHandle<HTMLIFrameElement>
      ).contentFrame())!
      if (held) await mount.evaluate(() => (window as unknown as { holdDraws: (all: boolean) => void }).holdDraws(true))
      await centre(1)
      if (held)
        for (let step = 0; step < 8; step++) {
          await new Promise((r) => setTimeout(r, 150))
          await mount.evaluate(() => (window as unknown as { stepDraws: () => number }).stepDraws())
        }
      await until('the clear', async () => (await drawnCrop()) === null)
      await new Promise((r) => setTimeout(r, 300))
      const samples = await stopVisualProbe()
      const bad = samples.filter(
        (s) => Math.abs(s.scaleX - 1) > 0.03 || Math.abs(s.scaleY - 1) > 0.03 || s.driftX > 4 || s.driftY > 4,
      )
      expect(samples.filter((s) => s.crop === null).length).toBeGreaterThan(5)
      expect(bad, JSON.stringify(bad.slice(0, 6))).toEqual([])
      const last = samples.at(-1)!
      expect({ crop: last.crop, clientW: last.clientW, clientH: last.clientH }).toEqual({
        crop: null,
        clientW: frameW,
        clientH: frameH,
      })
      expect(last.canvasW / last.clientW).toBeCloseTo(last.canvasH / last.clientH, 2)
    },
  )

  /* RC-249 review round 2: two 360x810 mounts at 3.1x on a 2560x1440 stage at 2 dpr. The first crop gets the stage
     window (6656x4006 device px, 26.66 MP), the second a window of its crop's size. When the wide one pans off stage
     while its mount is busy, its canvas keeps 26.66 MP until the mount draws its resize, so the other must not get a
     stage window before (both at 6656x4006 came to 53.33 MP). Measured on the mounts' real canvases, every frame. */
  it('RC-249: two cropped mounts stay within 48 MP of canvas while one releases with its draws held', async () => {
    await page.setViewport({ width: 2560, height: 1440, deviceScaleFactor: 2 })
    await readableFrames()
    const two = (['a', 'b'] as const).map((id, i) => ({
      id,
      canvasId: 'c',
      name: id,
      x: i * 500,
      y: 0,
      width: 360,
      height: 810,
      html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${mountPath('viewportCrop', `&canvas=1&tag=${id}`)}"></head><body></body></html>`,
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'u',
    }))
    await page.evaluate(
      (fs) => (window.mountHarness as unknown as { seedMany: (f: unknown) => void }).seedMany(fs),
      two,
    )
    type Fixture = { __fixtureCanvas?: HTMLCanvasElement; drawnCrop?: unknown }
    const mountOf = async (id: string) =>
      (await (
        (await page.waitForSelector(`iframe[src*="tag=${id}"]`)) as ElementHandle<HTMLIFrameElement>
      ).contentFrame())!
    const [ma, mb] = [await mountOf('a'), await mountOf('b')]
    for (const m of [ma, mb]) await m.waitForFunction(() => Boolean((window as unknown as Fixture).__fixtureCanvas))
    const camera = (dx: number, dy: number) =>
      page.evaluate((x, y) => window.mountHarness.setViewport(100 - 300 * 3.1 + x, 50 - 80 * 3.1 + y, 3.1), dx, dy)
    const canvasOf = (m: typeof ma) =>
      m.evaluate(() => {
        const c = (window as unknown as Fixture).__fixtureCanvas!
        return { w: c.width, h: c.height, crop: (window as unknown as Fixture).drawnCrop ?? null }
      })
    await camera(0, 0)
    await until('both crops drawn and their canvases sized', async () => {
      const [a, b] = [await canvasOf(ma), await canvasOf(mb)]
      return Boolean(a.crop && b.crop && a.w > 720 && b.w > 720)
    })
    await new Promise((r) => setTimeout(r, 1500))
    const [a0, b0] = [await canvasOf(ma), await canvasOf(mb)]
    /* exactly one has the stage window */
    expect(
      [a0.w, b0.w].filter((w) => w >= 6000),
      JSON.stringify([a0, b0]),
    ).toHaveLength(1)
    const wideIsA = a0.w >= 6000
    const [wide, other] = wideIsA ? [ma, mb] : [mb, ma]
    /* every animation frame from here: the two canvases' device px, and their largest sum */
    await page.evaluate(() => {
      const w = window as unknown as { rc249Max: number; rc249At: string; rc249Stop?: () => void }
      const px = (id: string) => {
        const c = (
          (document.querySelector(`iframe[src*="tag=${id}"]`) as HTMLIFrameElement | null)?.contentWindow as
            { __fixtureCanvas?: HTMLCanvasElement } | undefined
        )?.__fixtureCanvas
        return c ? [c.width, c.height] : [0, 0]
      }
      w.rc249Max = 0
      let on = true
      const tick = () => {
        if (!on) return
        const [a, b] = [px('a'), px('b')]
        const sum = a[0]! * a[1]! + b[0]! * b[1]!
        if (sum > w.rc249Max) [w.rc249Max, w.rc249At] = [sum, `${a.join('x')} + ${b.join('x')}`]
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      w.rc249Stop = () => {
        on = false
      }
    })
    await wide.evaluate(() => (window as unknown as { holdDraws: (all: boolean) => void }).holdDraws(true))
    /* the wide one leaves the stage (left for a, right for b) while the other's visible part moves: it is cropped anew */
    const dx = wideIsA ? -1400 : 1000
    await camera(dx, -300)
    await new Promise((r) => setTimeout(r, 2600))
    await camera(dx, -360)
    await new Promise((r) => setTimeout(r, 600))
    /* the busy mount draws again */
    for (let i = 0; i < 12; i++) {
      await wide.evaluate(() => (window as unknown as { stepDraws: () => number }).stepDraws())
      await new Promise((r) => setTimeout(r, 120))
    }
    await camera(dx, -420)
    await new Promise((r) => setTimeout(r, 1500))
    const peak = await page.evaluate(() => {
      const w = window as unknown as { rc249Max: number; rc249At: string; rc249Stop?: () => void }
      w.rc249Stop?.()
      return { px: w.rc249Max, at: w.rc249At }
    })
    expect(peak.px, peak.at).toBeLessThanOrEqual(48_000_000)
    const [wEnd, oEnd] = [await canvasOf(wide), await canvasOf(other)]
    expect({ w: wEnd.w, h: wEnd.h, crop: wEnd.crop }).toEqual({ w: 720, h: 1620, crop: null })
    expect(oEnd.crop).not.toBeNull()
    expect(wEnd.w * wEnd.h + oEnd.w * oEnd.h).toBeLessThanOrEqual(48_000_000)
  })

  /* RC-93: uncropped, a Compose mount lays its screen out at its window size. The picture jumped when the iframe took a
     crop's size before the mount had the crop (on the way in from 100%), or kept the crop's size after the mount had
     dropped it (on the way back to 100%). The fixture holds the mount's draws, so the screen is checked between mount
     frames: the landmark may be missing for a frame, but never anywhere it does not belong. */
  it.each([
    ['in from 100%', 1, 2.25, 450],
    ['back to 100%', 1.1, 1, 785],
    /* RC-52 P1: the last crop starts 248 px down the frame (its top is off the stage), so a stale cropped picture shown at
       the uncropped layout is 248 px off */
    ['back to 100% from a crop off the frame top', 1.25, 1, 600],
  ])('RC-93: the picture never moves under the frame on the way %s', async (_label, from, to, atY) => {
    snapshotPng = await opaquePng(375, 810)
    await readableFrames()
    await openMount('viewportCrop', { width: 375, height: 810 }, '&canvas=1&responsive=1')
    /* the landmark's centre (frame at 300, 80; landmark centre at 275, 710 inside it) held at page (700, atY) */
    const zoom = (z: number) =>
      page.evaluate((zz, y) => window.mountHarness.setViewport(700 - 575 * zz, y - 790 * zz, zz), z, atY)
    await zoom(from)
    await new Promise((r) => setTimeout(r, 600))
    const mount = (await (
      (await page.$('[data-testid="neutral-extension-mount"]')) as ElementHandle<HTMLIFrameElement>
    ).contentFrame())!
    /* on the way back the mount's resize redraw is slow too (as on a GPU-less host), so hold it as well */
    await mount.evaluate(
      (all) => (window as unknown as { holdDraws: (all: boolean) => void }).holdDraws(all),
      to < from,
    )
    /** on a full screenshot: the red landmark's pixels in and outside its place (3 px slack), and its largest edge offset */
    const check = async (step: number) => {
      const vr = await page.$eval('[data-testid="neutral-mount-viewport"]', (e) => e.getBoundingClientRect().toJSON())
      const z = vr.width / 375
      const box = { l: vr.left + 225 * z, t: vr.top + 660 * z, r: vr.left + 325 * z, b: vr.top + 760 * z }
      const shot = (await page.screenshot({ type: 'png' })) as Uint8Array
      const { data, info } = await sharp(shot).raw().toBuffer({ resolveWithObject: true })
      let [outside, inside, l, t, r, b] = [0, 0, Infinity, Infinity, -Infinity, -Infinity]
      for (let y = Math.max(0, Math.ceil(vr.top)); y < Math.min(info.height, vr.bottom); y++)
        for (let x = Math.max(0, Math.ceil(vr.left)); x < Math.min(info.width, vr.right); x++) {
          const i = (y * info.width + x) * info.channels
          if (!(data[i]! > 200 && data[i + 1]! < 80 && data[i + 2]! < 80)) continue
          if (x >= box.l - 3 && x <= box.r + 3 && y >= box.t - 3 && y <= box.b + 3) inside++
          else outside++
          ;[l, t, r, b] = [Math.min(l, x), Math.min(t, y), Math.max(r, x + 1), Math.max(b, y + 1)]
        }
      /* the landmark is either not drawn yet (the backdrop shows) or drawn exactly at its place: never moved or resized */
      const off = inside + outside ? Math.max(...[l - box.l, t - box.t, r - box.r, b - box.b].map(Math.abs)) : 0
      return {
        step,
        zoom: +z.toFixed(3),
        off: +off.toFixed(1),
        outside,
        inside,
        area: Math.round((box.r - box.l) * (box.b - box.t)),
      }
    }
    await zoom(to)
    const seen: Awaited<ReturnType<typeof check>>[] = []
    for (let step = 0; step < 4; step++) {
      await new Promise((r) => setTimeout(r, 200))
      seen.push(await check(step))
      await mount.evaluate(() => (window as unknown as { stepDraws: () => number }).stepDraws())
    }
    await new Promise((r) => setTimeout(r, 200))
    const last = await check(4)
    expect(
      seen.filter((s) => s.off > 3),
      JSON.stringify(seen),
    ).toEqual([])
    expect(last.off).toBeLessThanOrEqual(3)
    expect(last.inside).toBeGreaterThan(last.area * 0.9)
  })

  /* RC-52 P1: the real Compose mount draws a clear on its old canvas in an animation frame, then resizes the canvas and
     redraws in its resize callback, with no animation frame after it. The layout must still leave the crop as soon as
     that picture is there, not at the CROP_HANDOVER_MAX_MS fallback. */
  it('RC-52: back at 100%, the layout leaves the crop when a mount redraws in its resize callback', async () => {
    snapshotPng = await opaquePng(375, 810)
    await openMount('viewportCrop', { width: 375, height: 810 }, '&canvas=1&responsive=1&syncresize=1')
    const zoom = (z: number) =>
      page.evaluate((zz) => window.mountHarness.setViewport(700 - 575 * zz, 600 - 790 * zz, zz), z)
    const cropAttr = () =>
      page.$eval('[data-testid="neutral-extension-mount"]', (el) => el.getAttribute('data-mount-crop'))
    await zoom(1.25)
    await page.waitForFunction(
      () => document.querySelector('[data-testid="neutral-extension-mount"]')?.hasAttribute('data-mount-crop'),
      { timeout: 5000 },
    )
    await new Promise((r) => setTimeout(r, 400))
    const t0 = Date.now()
    await zoom(1)
    while ((await cropAttr()) !== null && Date.now() - t0 < 2000) await new Promise((r) => setTimeout(r, 20))
    const elapsed = Date.now() - t0
    expect(await cropAttr()).toBeNull()
    /* the hook waits 30 ms for the camera, then one mount frame and the resize: far below the 1 s fallback */
    expect(elapsed, `layout left the crop after ${elapsed} ms`).toBeLessThan(600)
  })

  it.each([
    ['with the server backdrop', false],
    ['while the backdrop is still loading', true],
  ])('RC-52: zooming back out keeps all four visible edges of the frame covered, %s', async (_label, loading) => {
    const frameW = 375
    const frameH = 810
    /* a real, opaque picture of the whole frame; or none at all: no server snapshot and a capture that never answers */
    snapshotMissing = loading
    snapshotPng = await opaquePng(frameW, frameH)
    await openMount('viewportCrop', { width: frameW, height: frameH }, loading ? '&canvas=1&nosnap=1' : '&canvas=1')
    /* zoom about the frame's centre, held at the middle of the page */
    const zoomAbout = (z: number) =>
      page.evaluate(
        (zz, fw, fh) => window.mountHarness.setViewport(700 - (fw / 2) * zz, 450 - (fh / 2) * zz, zz),
        z,
        frameW,
        frameH,
      )
    await page.evaluate(() => {
      const w = window as unknown as { edgeSamples: { edges: string; covered: boolean; crop: string }[] }
      w.edgeSamples = []
      const vp = document.querySelector('[data-testid="neutral-mount-viewport"]')!
      const iframe = document.querySelector('[data-testid="neutral-extension-mount"]')!
      const painted = (el: Element | null) =>
        el instanceof HTMLImageElement
          ? el.complete && el.naturalWidth > 1
          : el instanceof HTMLElement && getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'
      const sample = () => {
        const crop = iframe.getAttribute('data-mount-crop')
        const wrapper = document.querySelector('[data-testid="mount-crop-wrapper"]')
        if (crop && wrapper) {
          const v = vp.getBoundingClientRect()
          const r = wrapper.getBoundingClientRect()
          const x0 = Math.max(v.left, 0)
          const y0 = Math.max(v.top, 0)
          const x1 = Math.min(v.right, window.innerWidth)
          const y1 = Math.min(v.bottom, window.innerHeight)
          let edges = ''
          if (r.left > x0 + 1) edges += 'L'
          if (r.top > y0 + 1) edges += 'T'
          if (r.right < x1 - 1) edges += 'R'
          if (r.bottom < y1 - 1) edges += 'B'
          const underlays = [vp, ...vp.querySelectorAll('[data-testid="mount-crop-underlay"]')]
          w.edgeSamples.push({ edges, covered: edges === '' || underlays.some(painted), crop })
        }
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    /* in at once (the loading case starts before the 900 ms backdrop capture), then back out fast */
    await zoomAbout(16)
    await new Promise((r) => setTimeout(r, 400))
    for (let i = 1; i <= 30; i++) {
      await zoomAbout(16 * Math.pow(1.3 / 16, i / 30))
      await new Promise((r) => setTimeout(r, 16))
    }
    await new Promise((r) => setTimeout(r, 400))
    const samples = await page.evaluate(
      () => (window as unknown as { edgeSamples: { edges: string; covered: boolean; crop: string }[] }).edgeSamples,
    )
    /* the reversal does expose edges outside the crop the mount still draws... */
    expect(samples.filter((s) => s.edges !== '').length).toBeGreaterThan(0)
    /* ...and every one of them sits over a painted underlay, never the bare canvas */
    expect(samples.filter((s) => !s.covered)).toEqual([])
  })

  it('a pan keeps the visible part covered: no uncovered run over 150 ms, covered in 90% of samples', async () => {
    await openMount('viewportCrop', { width: 4000, height: 3000 })
    await zoomTo(3.34)
    await until('a crop', async () => (await cropLog()).some((m) => m.crop !== null))
    await new Promise((r) => setTimeout(r, 300))
    /* three crop widths in 2 s, one step per 16 ms, sampling the crop the host last sent against what is visible */
    const result = await page.evaluate(async () => {
      const zoom = 3.34
      const harness = window.mountHarness
      const surface = document.querySelector('[data-testid="neutral-mount-viewport"]')!
      const first = harness.state().mount!.appliedCrop!
      const travelPx = 3 * first.width * zoom
      const steps = Math.round(2000 / 16)
      const samples: boolean[] = []
      const t0 = performance.now()
      for (let i = 1; i <= steps; i++) {
        harness.setViewport(100 - 300 * zoom - (i / steps) * travelPx, 50 - 80 * zoom, zoom)
        await new Promise((r) => setTimeout(r, 16))
        const rect = surface.getBoundingClientRect()
        const crop = harness.state().mount!.appliedCrop
        const x0 = Math.max(0, -rect.left / zoom)
        const x1 = Math.min(4000, (window.innerWidth - rect.left) / zoom)
        const y0 = Math.max(0, -rect.top / zoom)
        const y1 = Math.min(3000, (window.innerHeight - rect.top) / zoom)
        samples.push(
          Boolean(crop) &&
            crop!.x <= x0 + 0.5 &&
            crop!.y <= y0 + 0.5 &&
            crop!.x + crop!.width >= x1 - 0.5 &&
            crop!.y + crop!.height >= y1 - 0.5,
        )
      }
      return { samples, perSampleMs: (performance.now() - t0) / steps }
    })
    const covered = result.samples.filter(Boolean).length / result.samples.length
    let run = 0
    let worst = 0
    for (const ok of result.samples) {
      run = ok ? 0 : run + 1
      worst = Math.max(worst, run)
    }
    expect(covered).toBeGreaterThanOrEqual(0.9)
    expect(worst * result.perSampleMs).toBeLessThanOrEqual(150)
  })
})
