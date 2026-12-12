import { beforeEach, describe, expect, it } from 'vitest'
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
      setMounted: (mounted: boolean) => void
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
  /* the frame is selected by a click on its surface: that is what shows its header toggle */
  async function selectFrame() {
    const box = await iframeBox()
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-mode-toggle"]')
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
    /* the toggle sits above the frame, outside its surface */
    const toggle = (await (await page.$('[data-testid="mount-mode-toggle"]'))!.boundingBox())!
    expect(toggle.y + toggle.height).toBeLessThanOrEqual(box.y)
  })

  it('shows padding and parent distances when a layer is hovered', async () => {
    const box = await iframeBox()
    await page.mouse.move(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-padding-top"]')
    expect(await page.$eval('[data-testid="mount-padding-top"]', (el) => el.textContent)).toContain('4 dp')
    expect(await page.$eval('[data-testid="mount-distance-top"]', (el) => el.textContent)).toContain('30 dp')
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.mouse.move(box.x + 70, box.y + 130)
    await page.waitForSelector('[data-testid="mount-distance-selection"]')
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
    await page.select('[data-testid="mount-prop-heightMode"] select', 'fixed')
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

  it('shows a timeout when the preview never becomes ready', async () => {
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
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mount-loading"]')?.textContent?.includes('failed'),
      { timeout: 25_000 },
    )
    await mountDoc(() => {
      window.parent.postMessage(
        { protocol: 'doop-mount/v1', type: 'mount:ready', preview: 'test', viewport: { width: 400, height: 300 } },
        '*',
      )
    })
    await page.waitForFunction(() => window.mountHarness.state().mount?.ready === true)
    await page.evaluate(() => window.mountHarness.setMounted(false))
    await page.waitForFunction(() => !document.querySelector('[data-testid="neutral-extension-mount"]'))
    await page.evaluate(() => window.mountHarness.setMounted(true))
    await page.waitForSelector('[data-testid="neutral-extension-mount"]')
    expect(await page.$eval('[data-testid="mount-loading"]', (el) => el.textContent)).toContain('Loading preview')
  })

  it('Interact mode lifts the shield so the live page takes the pointer', async () => {
    await selectFrame()
    await page.click('[data-testid="mount-mode-interact"]')
    expect(await page.$('[data-testid="mount-pointer-shield"]')).toBeNull()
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
    await page.click('[data-testid="mount-mode-select"]')
    expect(await page.$('[data-testid="mount-pointer-shield"]')).not.toBeNull()
  })

  it('clears the hover outline when the pointer leaves the frame and when Interact is chosen (CHE-12284 review P2-1)', async () => {
    const box = await iframeBox()
    await page.mouse.move(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-hover-outline"]')
    await page.mouse.move(box.x + box.width + 150, box.y + box.height + 150)
    await page.waitForFunction(() => !document.querySelector('[data-testid="mount-hover-outline"]'))
    expect(await page.evaluate(() => window.mountHarness.state().mount?.hoverId)).toBeNull()
    /* hover again, then switch to Interact via the toggle */
    await page.mouse.move(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-hover-outline"]')
    await selectFrame()
    await page.mouse.move(box.x + 60, box.y + 140) // the title is now the pick, so hover the button
    await page.waitForSelector('[data-testid="mount-hover-outline"]')
    await page.click('[data-testid="mount-mode-interact"]')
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
    await page.waitForSelector('[data-testid="mount-section-size_space"]')
    for (const g of ['size_space', 'visual', 'typography', 'text_layout'])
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

  it('(CHE-12365) shows the header toggle only on the selected frame, inline in the header', async () => {
    expect(await page.$('[data-testid="mount-mode-toggle"]')).toBeNull()
    await selectFrame()
    const box = await iframeBox()
    const toggle = (await (await page.$('[data-testid="mount-mode-toggle"]'))!.boundingBox())!
    const title = (await (await page.$('[data-frame-title]'))!.boundingBox())!
    expect(toggle.y + toggle.height).toBeLessThanOrEqual(box.y)
    expect(toggle.y).toBeGreaterThanOrEqual(title.y - 1)
    expect(toggle.y + toggle.height).toBeLessThanOrEqual(title.y + title.height + 1)
    expect(toggle.height).toBeLessThan(24)
    /* deselecting the frame removes it */
    await page.evaluate(() => (window as never as { mountHarness: { deselect: () => void } }).mountHarness.deselect())
    await page.waitForFunction(() => !document.querySelector('[data-testid="mount-mode-toggle"]'))
  })

  it('(CHE-12365) draws the mount badge on the frame title and the Layers frame row, tooltip = label', async () => {
    await page.waitForSelector('[data-frame-title] [data-testid="mount-badge"]')
    await page.waitForSelector('[data-row-key="f"] [data-testid="mount-badge"]')
    for (const where of ['[data-frame-title]', '[data-row-key="f"]']) {
      const t = await page.$eval(`${where} [data-testid="mount-badge"]`, (el) => ({
        title: el.getAttribute('title'),
        path: el.querySelector('path')?.getAttribute('d'),
        script: el.querySelectorAll('script, foreignObject').length,
      }))
      expect(t).toEqual({ title: 'Fixture runtime', path: 'M6 1L11 6L6 11L1 6Z', script: 0 })
    }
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
    await page.waitForFunction(
      () =>
        !(document.querySelector('[data-testid="mount-source-editor"]') as HTMLTextAreaElement | null)?.value.includes(
          ' unsent',
        ),
    )
    expect(await mountDoc(() => JSON.parse(sessionStorage.getItem('lastSourceReset')!))).toMatchObject({
      type: 'host:reset',
      filePath: 'src/Title.txt',
    })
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

  describe('(CHE-12553) deep-zoom viewport crop', () => {
    const surfaceBox = async () => {
      const el = (await page.$('[data-testid="mount-surface"]')) as ElementHandle<HTMLElement>
      return (await el.boundingBox())!
    }
    const cropLog = () => mountDoc(() => (window as unknown as { cropLog?: unknown[] }).cropLog ?? [])
    const reseed = async (caps: string) => {
      await page.evaluate(() => window.mountHarness.clear())
      await page.evaluate(
        (frame) => window.mountHarness.seed(frame),
        frameFor(`${fixtureUrl('neutralMountPage.html')}?caps=${caps}`) as never,
      )
      await page.waitForFunction(() => window.mountHarness.state().mount?.ready === true)
    }

    it('sends the exact visible frame-local bounds at 1600%, repositions the iframe under the pixel grid and restores null at 100%', async () => {
      await reseed('viewportCrop')
      expect(await cropLog()).toEqual([])
      await page.evaluate(() => window.mountHarness.setZoom(16))
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="neutral-extension-mount"]')?.hasAttribute('data-mount-crop'),
      )
      const sent = (await cropLog()) as ({
        x: number
        y: number
        width: number
        height: number
        scale: number
      } | null)[]
      expect(sent).toHaveLength(1)
      const crop = sent[0]!
      /* the visible part, worked out here from the surface's own on-screen box: window 1400x900 */
      const surface = await surfaceBox()
      const vis = { x1: (1400 - surface.x) / 16, y1: (900 - surface.y) / 16 }
      expect(crop).toEqual({
        x: 0,
        y: 0,
        width: Math.min(400, Math.ceil(vis.x1 * 1.15)),
        height: Math.min(300, Math.ceil(vis.y1 * 1.15)),
        scale: 16,
      })
      /* the iframe sits where the crop is, in the frame's own coordinates */
      const box = await iframeBox()
      expect(box.x - surface.x).toBeCloseTo(crop.x * 16, 0)
      expect(box.y - surface.y).toBeCloseTo(crop.y * 16, 0)
      expect(box.width).toBeCloseTo(crop.width * 16, 0)
      expect(box.height).toBeCloseTo(crop.height * 16, 0)
      /* the grid and the overlay still span the whole frame */
      const grid = (await (await page.$('[data-testid="mount-surface"] [data-pixel-grid="frame"]'))!.boundingBox())!
      expect(grid.width).toBeCloseTo(surface.width, 0)
      expect(grid.height).toBeCloseTo(surface.height, 0)
      expect(errors).toEqual([])

      /* hit-testing stays in whole-frame coordinates: the title is at (20..220, 30..70) */
      await page.mouse.move(surface.x + 60 * 16, surface.y + 45 * 16)
      await page.waitForFunction(() => window.mountHarness.state().mount?.hoverId === 'title')

      /* back to 100%: the whole frame again */
      await page.evaluate(() => window.mountHarness.setZoom(1))
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="neutral-extension-mount"]')?.hasAttribute('data-mount-crop'),
      )
      expect(((await cropLog()) as unknown[]).at(-1)).toBeNull()
      const whole = await iframeBox()
      const frameBox = await surfaceBox()
      expect(whole.x).toBeCloseTo(frameBox.x, 0)
      expect(whole.width).toBeCloseTo(frameBox.width, 0)
      expect(whole.height).toBeCloseTo(frameBox.height, 0)
    })

    it('never sends host:setViewportCrop to a mount that does not advertise viewportCrop', async () => {
      await reseed('env')
      await page.evaluate(() => window.mountHarness.setZoom(16))
      await new Promise((r) => setTimeout(r, 500))
      expect(await cropLog()).toEqual([])
      expect(await page.$('[data-mount-crop]')).toBeNull()
    })
  })
})
