import { beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import type { ElementHandle, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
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
      seedMany: (frames: Frame[]) => void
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

  beforeEach(async () => {
    errors.length = 0
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.setViewport({ width: 1400, height: 900 })
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => typeof window.mountHarness === 'object')
    /* isolate persisted Design/Code preference between tests without disturbing in-test reload assertions */
    const resetTab = await page.evaluate(() => {
      const had = localStorage.getItem('doop:mount-inspector-tab') !== null
      localStorage.removeItem('doop:mount-inspector-tab')
      return had
    })
    if (resetTab) {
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

    await page.click('[data-testid="mount-prop-padding"]', { count: 3 })
    await page.keyboard.type('24')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () =>
        (
          document.querySelector('[data-testid="neutral-extension-mount"]') as HTMLIFrameElement
        ).contentDocument!.getElementById('title')!.style.padding === '24px',
    )
    const text = await page.$('[data-testid="mount-prop-text"]')
    await text!.click({ count: 3 })
    await page.keyboard.type('Edited live')
    await page.waitForFunction(
      () =>
        (
          document.querySelector('[data-testid="neutral-extension-mount"]') as HTMLIFrameElement
        ).contentDocument!.getElementById('title')!.textContent === 'Edited live',
    )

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
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mount-source-status"]')?.textContent === 'Unsent edits',
    )
    /* switching selection and back keeps the unsent edit */
    await page.mouse.click(box.x + 60, box.y + 140)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'cta')
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'title')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    expect(
      await page.$eval('[data-testid="mount-source-editor"]', (el) => (el as HTMLTextAreaElement).value),
    ).toContain(' edited')
    await page.click('[data-testid="mount-source-apply"]')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mount-source-status"]')?.getAttribute('data-status') === 'applied',
    )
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
    await page.click('[data-testid="mount-source-apply"]')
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
    await page.click('[data-testid="mount-source-editor"]')
    await page.keyboard.type(' unsent')
    const edited = await page.$eval('[data-testid="mount-source-editor"]', (el) => (el as HTMLTextAreaElement).value)
    await page.click('[data-testid="mount-source-reset"]')
    expect(await page.$eval('[data-testid="mount-source-editor"]', (el) => (el as HTMLTextAreaElement).value)).toBe(
      edited,
    )
    await page.click('[data-testid="mount-source-reset-cancel"]')
    expect(await page.$eval('[data-testid="mount-source-editor"]', (el) => (el as HTMLTextAreaElement).value)).toBe(
      edited,
    )
    await page.click('[data-testid="mount-source-reset"]')
    await page.click('[data-testid="mount-source-reset-confirm"]')
    /* the reloaded build's editor is there, and holds exactly the original text: no editor at all is a failure */
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="mount-source-editor"]') as HTMLTextAreaElement | null)?.value ===
        'line one\nTitle line\nButton line\n',
    )
    expect(await mountDoc(() => JSON.parse(sessionStorage.getItem('lastSourceReset')!))).toMatchObject({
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
    await page.click('[data-testid="mount-source-editor"]')
    await page.keyboard.type(' unsent')
    await mountDoc(() => sessionStorage.setItem('nextSourceText', 'new build\nTitle line v2\nButton line v2\n'))
    await page.click('[data-testid="mount-source-reset"]')
    await page.click('[data-testid="mount-source-reset-confirm"]')
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="mount-source-editor"]') as HTMLTextAreaElement | null)?.value ===
        'new build\nTitle line v2\nButton line v2\n',
    )
    await mountDoc(() => sessionStorage.removeItem('nextSourceText'))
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
    await page.waitForFunction(
      () =>
        (
          document.querySelector('[data-testid="neutral-extension-mount"]') as HTMLIFrameElement
        ).contentDocument!.getElementById('title')!.style.padding === '10px',
    )
    await page.focus('[data-testid="mount-prop-padding"]')
    const r = await page.$eval('[data-testid="mount-prop-padding"]', (el) => {
      const b = el.getBoundingClientRect()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    })
    await page.mouse.move(r.x, r.y)
    await page.mouse.wheel({ deltaY: -100 })
    await page.waitForFunction(
      () =>
        (
          document.querySelector('[data-testid="neutral-extension-mount"]') as HTMLIFrameElement
        ).contentDocument!.getElementById('title')!.style.padding === '11px',
    )
    expect(await padding()).toBe(11)
    await page.keyboard.press('ArrowDown')
    await page.waitForFunction(
      () =>
        (
          document.querySelector('[data-testid="neutral-extension-mount"]') as HTMLIFrameElement
        ).contentDocument!.getElementById('title')!.style.padding === '10px',
    )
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
})

/* A mount URL that is not a `.html` file: the shape of a real Compose mount (`/api/mounts/<app>/?screen=<key>`), which
   is what `isHtmlVectorMount` and `parseStaticMountTarget` take for a screen with a server backdrop and deep-zoom
   tiles. The Chromium rig serves only files, so the page intercepts that route: the document is the built mount
   fixture, and the tile and snapshot requests get a counted 1x1 PNG. */
describe.skipIf(!findBrowserPath())('neutral mount on the mounts route (doop-mount/v1)', { timeout: 60_000 }, () => {
  const MOUNT_ROUTE = '/api/mounts/fixture/'
  const MOUNT_URL = `${MOUNT_ROUTE}?screen=Home`
  const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  )
  const pages = pagePerTest()
  let page: Page
  /** every request the route answered, by what it was for */
  let served: { tiles: string[]; snapshots: string[] }
  let mountHtml: string

  /** `caps` is the mount's advertised capabilities (the fixture reads `?caps=`) */
  const mountPath = (caps?: string) => (caps ? `${MOUNT_URL}&caps=${caps}` : MOUNT_URL)

  async function openMount(caps?: string, size = { width: 400, height: 300 }) {
    const frame: Frame = {
      id: 'f',
      canvasId: 'c',
      name: 'Mounted',
      x: 0,
      y: 0,
      ...size,
      html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${mountPath(caps)}"></head><body></body></html>`,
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

  beforeEach(async () => {
    served = { tiles: [], snapshots: [] }
    /* the built fixture page, read once from the shared fixture server (its own scripts are inline or absolute) */
    mountHtml ||= await (await fetch(fixtureUrl('neutralMountPage.html'))).text()
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    await page.setViewport({ width: 1400, height: 900 })
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (!url.pathname.startsWith(MOUNT_ROUTE)) return void request.continue()
      const rest = url.pathname.slice(MOUNT_ROUTE.length)
      if (rest === 'tile') {
        served.tiles.push(url.search)
        return void request.respond({ status: 200, contentType: 'image/png', body: PNG_1X1 })
      }
      if (/^snapshots\/(Home|Screen\d)\.png$/.test(rest)) {
        served.snapshots.push(url.search)
        return void request.respond({ status: 200, contentType: 'image/png', body: PNG_1X1 })
      }
      if (rest === '') return void request.respond({ status: 200, contentType: 'text/html', body: mountHtml })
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

  /* CHE-13184: eight mounts of eight different screens boot one after another, so most frames sit without an iframe for
     seconds. Each of them shows the server snapshot of its own screen in that time, never the grey shimmer. */
  it('(CHE-13184) every frame shows the server snapshot while it waits for its boot slot', async () => {
    const many: Frame[] = Array.from({ length: 8 }, (_, i) => ({
      id: `m${i}`,
      canvasId: 'c',
      name: `Mounted ${i}`,
      x: i * 420,
      y: 0,
      width: 400,
      height: 300,
      html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${MOUNT_ROUTE}?screen=Screen${i}&neverReady"></head><body></body></html>`,
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'u',
    }))
    const seededAt = Date.now()
    await page.evaluate((fs) => window.mountHarness.seedMany(fs), many as never)
    /* no mount ever says ready, so the queue's one slot is held for its 8 s timeout: the other seven have no iframe */
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="mount-surface"]').length === 8)
    const painted = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="mount-surface"]')].map((surface) => ({
          iframe: surface.querySelector('[data-testid="neutral-extension-mount"]') !== null,
          picture: [...surface.querySelectorAll('img')].some((img) => /\/snapshots\/Screen\d\.png/.test(img.src)),
          shimmer: surface.querySelector('[data-testid="mount-loading"]') !== null,
        })),
      )
    /* the issue asks every visible frame to be painted within 3 s of boot, with a warm cache */
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-testid="mount-surface"]')].every(
          (s) => s.querySelector('img') && !s.querySelector('[data-testid="mount-loading"]'),
        ),
      { timeout: 3_000 },
    )
    console.info(`CHE-13184 all 8 frames painted ${Date.now() - seededAt} ms after seeding`)
    await new Promise((r) => setTimeout(r, 3_000))
    const frames = await painted()
    expect(
      frames.some((f) => !f.iframe),
      'some frame still waits for its boot slot',
    ).toBe(true)
    expect(frames.filter((f) => !f.picture || f.shimmer)).toEqual([])
    expect(served.snapshots.length).toBeGreaterThan(0)
  })

  it('without viewportCrop, 334% falls back to server tiles and posts no crop (today)', async () => {
    await openMount()
    await page.evaluate(() => window.mountHarness.setZoom(3.34))
    /* the 100% load already asked for a scale=4 tile; only the zoomed one (scale=12 from 250% to 400%) proves the
       fallback ran at 334% */
    const zoomedTile = () =>
      served.tiles.find((search) => search.includes('screen=Home') && search.includes('scale=12'))
    const deadline = Date.now() + 10_000
    while (!zoomedTile() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    expect(zoomedTile(), `tiles asked for: ${served.tiles.join(' | ')}`).toBeDefined()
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
      await openMount('viewportCrop')
      await new Promise((r) => setTimeout(r, 400))
      const tilesBefore = served.tiles.length
      const loadId = await pageLoadId()
      await zoomTo(zoom)
      await until('a crop', async () => (await cropLog()).some((m) => m.crop !== null))
      const sent = (await cropLog()).filter((m) => m.crop).at(-1)!.crop!
      expect(sent).toMatchObject({ baseWidth: 400, baseHeight: 300 })
      expect(sent.scale).toBeGreaterThanOrEqual(zoom)
      expect(
        await page.$eval('[data-testid="neutral-extension-mount"]', (el) => el.getAttribute('data-mount-crop')),
      ).toMatch(/@/)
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

  it('an export at 334% posts crop null, then captureSnapshot, then the crop again', async () => {
    await openMount('viewportCrop')
    await zoomTo(3.34)
    await until('a crop', async () => (await cropLog()).some((m) => m.crop !== null))
    await mountDoc(() => void ((window as unknown as { wireLog: unknown[] }).wireLog.length = 0))
    expect(await page.evaluate(() => window.mountHarness.exportSnapshot('f', 1))).not.toBeNull()
    await until('the crop to come back', async () => (await wireLog()).length >= 3)
    const wire = await wireLog()
    expect(wire.map((m) => m.type)).toEqual(['setViewportCrop', 'captureSnapshot', 'setViewportCrop'])
    expect(wire[0]!.crop).toBeNull()
    expect(wire[2]!.crop).not.toBeNull()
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
