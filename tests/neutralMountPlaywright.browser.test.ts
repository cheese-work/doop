import path from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import type { Frame } from '../shared/types'
import { fixtureUrl } from './browser'

const shotDir = process.env.DOOP_MOUNT_SCREENSHOT_DIR

/* Real Playwright Chromium end-to-end verification of all 4 CHE-12383 neutral UX upgrades. */
describe.skipIf(!findBrowserPath())('CHE-12383 neutral mount UX upgrades (Playwright)', { timeout: 60_000 }, () => {
  let browser: Browser
  let context: BrowserContext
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

  beforeAll(async () => {
    const rig = inject('browserRig')
    if (!rig) throw new Error('missing browserRig')
    browser = await chromium.connectOverCDP(rig.wsEndpoint)
  })

  afterAll(async () => {
    await browser?.close()
  })

  beforeEach(async () => {
    errors.length = 0
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
    page = await context.newPage()
    page.on('pageerror', (e) => errors.push(String(e)))
    const session = await context.newCDPSession(page)
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => typeof window.mountHarness === 'object')
  })

  afterEach(async () => {
    await context?.close()
    expect(errors).toEqual([])
  })

  async function seedMount(query = '') {
    const url = `${fixtureUrl('neutralMountPage.html')}${query}`
    await page.evaluate((frame) => window.mountHarness.seed(frame), frameFor(url))
    await page.locator('[data-testid="neutral-extension-mount"]').waitFor()
    await page.waitForFunction((expectedUrl) => {
      const mount = window.mountHarness.state().mount
      return mount?.url === expectedUrl && mount.ready && mount.nodes.length > 0
    }, url)
  }

  it('1 & 2: Design | Code tabs preserve unsent drafts with dirty dot, synced line gutter, active line & collapsible Diff', async () => {
    await seedMount()
    const iframeBox = (await page.locator('[data-testid="neutral-extension-mount"]').boundingBox())!
    await page.mouse.click(iframeBox.x + 60, iframeBox.y + 45)

    /* Design tab opens by default without stacked Code editor */
    await page.locator('[data-testid="mount-inspector"]').waitFor()
    expect(await page.locator('[data-testid="mount-section-layout"]').count()).toBe(1)
    expect(await page.locator('[data-testid="mount-source-editor"]').count()).toBe(0)
    expect(await page.locator('[data-testid="mount-tab-code-dirty"]').count()).toBe(0)

    /* Switch to Code tab: line numbers & active line highlight render */
    await page.locator('[data-testid="mount-tab-code"]').click()
    const editor = page.locator('[data-testid="mount-source-editor"]')
    await editor.waitFor()
    expect(await page.locator('[data-testid="mount-source-highlight"]').getAttribute('data-line')).toBe('2')
    const initialLines = await page.locator('[data-testid="mount-source-line-number"]').count()
    expect(initialLines).toBeGreaterThanOrEqual(3)

    /* The fixture refuses FAIL, so the live apply leaves this draft unsent */
    /* Type multi-line source so editor can scroll and verify gutter scroll sync + active line update */
    const manyLines = Array.from(
      { length: 100 },
      (_, i) => `row ${i + 1}${i === 0 ? ' FAIL' : i === 1 ? ' updated' : ''}`,
    ).join('\n')
    await editor.fill(manyLines)
    expect(await page.locator('[data-testid="mount-tab-code-dirty"]').count()).toBe(1)
    expect(await page.locator('[data-testid="mount-source-line-number"]').count()).toBe(100)

    /* Move caret to line 1 with real keyboard input -> active line highlight updates to 1 */
    await editor.focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home')
    await expect
      .poll(async () => page.locator('[data-testid="mount-source-highlight"]').getAttribute('data-line'))
      .toBe('1')
    await page.keyboard.press('ArrowDown')
    await expect
      .poll(async () => page.locator('[data-testid="mount-source-highlight"]').getAttribute('data-line'))
      .toBe('2')

    /* Scroll editor -> gutter inner transform syncs to scrollTop */
    const synced = await editor.evaluate((el: HTMLTextAreaElement) => {
      el.scrollTop = 48
      el.dispatchEvent(new Event('scroll'))
      const gutterInner = document.querySelector('[data-testid="mount-source-gutter"] > div') as HTMLElement | null
      return { scrollTop: el.scrollTop, transform: gutterInner?.style.transform ?? '' }
    })
    expect(synced.scrollTop).toBe(48)
    expect(synced.transform).toBe('translateY(-48px)')

    /* Switch to Design tab and back to Code tab: unsent draft & dirty dot persist */
    await page.locator('[data-testid="mount-tab-design"]').click()
    expect(await page.locator('[data-testid="mount-source-editor"]').count()).toBe(0)
    expect(await page.locator('[data-testid="mount-tab-code-dirty"]').count()).toBe(1)

    await page.locator('[data-testid="mount-tab-code"]').click()
    expect(await editor.inputValue()).toBe(manyLines)

    /* Fixed source applies as typed -> mount:sourceApplied returns diff -> collapsible Diff preview appears */
    await editor.fill(manyLines.replace(' FAIL', ''))
    await page.locator('[data-testid="mount-source-diff"]').waitFor()
    expect(await page.locator('[data-testid="mount-tab-code-dirty"]').count()).toBe(0)
    expect(await page.locator('[data-testid="mount-source-diff"]').textContent()).toContain('+row 2 updated')
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'p1c-code-tabs-diff.png') })

    /* Collapse and expand Diff preview */
    await page.locator('[data-testid="mount-source-diff-toggle"]').click()
    expect(await page.locator('[data-testid="mount-source-diff"]').count()).toBe(0)
    await page.locator('[data-testid="mount-source-diff-toggle"]').click()
    expect(await page.locator('[data-testid="mount-source-diff"]').count()).toBe(1)
  })

  it('3: Floating glass toolbar shows env and playback only when advertised and drives host:setEnv / host:setPlayback', async () => {
    /* Unadvertised capabilities -> the bar carries the width presets, but no env or playback controls */
    await seedMount()
    const box1 = (await page.locator('[data-testid="neutral-extension-mount"]').boundingBox())!
    await page.mouse.click(box1.x + 60, box1.y + 45)
    await page.locator('[data-testid="mount-control-bar"]').waitFor()
    expect(await page.locator('[data-testid="mount-control-bar"]').count()).toBe(1)
    expect(await page.locator('[data-testid="mount-preset-trigger"]').count()).toBe(1)
    expect(await page.locator('[data-testid="mount-env-theme"]').count()).toBe(0)
    expect(await page.locator('[data-testid="mount-playback-toggle"]').count()).toBe(0)

    /* Advertised env + playback capabilities -> mini-bar renders above selected frame */
    await seedMount('?caps=env,playback')
    const box2 = (await page.locator('[data-testid="neutral-extension-mount"]').boundingBox())!
    await page.mouse.click(box2.x + 60, box2.y + 45)
    const bar = page.locator('[data-testid="mount-control-bar"]')
    await bar.waitFor()
    const barBox = (await bar.boundingBox())!
    expect(barBox.y + barBox.height).toBeLessThanOrEqual(box2.y)

    /* Toggle Light -> Dark & switch Font Scale to 1.5x */
    await page.locator('[data-testid="mount-env-theme"]').click()
    await page.locator('[data-testid="mount-env-scale-1.5"]').click()
    const frameLoc = page.frameLocator('[data-testid="neutral-extension-mount"]')
    await expect
      .poll(async () => frameLoc.locator('#title').evaluate(() => (window as unknown as { lastEnv?: unknown }).lastEnv))
      .toMatchObject({ type: 'host:setEnv', fontScale: 1.5 })
    await expect
      .poll(async () => frameLoc.locator('#title').evaluate((el) => getComputedStyle(el).fontSize))
      .toBe('36px')
    expect(await frameLoc.locator('#root').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
      'rgb(18, 19, 22)',
    )

    /* Playback controls: Pause, Speed 0.25x, Step +16ms, Reset */
    await page.locator('[data-testid="mount-playback-toggle"]').click()
    await page.locator('[data-testid="mount-playback-speed"]').click()
    await page.locator('[data-testid="mount-playback-rate-0.25"]').click()
    await page.locator('[data-testid="mount-playback-speed"]').click()
    await page.locator('[data-testid="mount-playback-step"]').click()
    await expect
      .poll(async () => page.evaluate(() => window.mountHarness.state().mount?.playback))
      .toEqual({ paused: true, rate: 0.25, frameTimeMs: 16 })
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'p1c-env-playback-bar.png') })

    await page.locator('[data-testid="mount-playback-reset"]').click()
    await expect.poll(async () => page.evaluate(() => window.mountHarness.state().mount?.playback?.frameTimeMs)).toBe(0)
  })

  it('4: Direct canvas inline text edit on double-click positions at exact bounds, commits on Enter & restores on Escape', async () => {
    await seedMount()
    const iframeBox = (await page.locator('[data-testid="neutral-extension-mount"]').boundingBox())!
    const frameLoc = page.frameLocator('[data-testid="neutral-extension-mount"]')

    /* Select LOCAL text node 'title' (bounds: x=20, y=30, w=200, h=40) and double-click */
    await page.mouse.click(iframeBox.x + 60, iframeBox.y + 45)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'title')
    await page.mouse.dblclick(iframeBox.x + 60, iframeBox.y + 45)

    const inlineInput = page.locator('[data-testid="mount-inline-text-editor"]')
    await inlineInput.waitFor()
    const inputBox = (await inlineInput.boundingBox())!
    expect(Math.abs(inputBox.x - (iframeBox.x + 20))).toBeLessThan(1.5)
    expect(Math.abs(inputBox.y - (iframeBox.y + 30))).toBeLessThan(1.5)
    expect(Math.abs(inputBox.width - 200)).toBeLessThan(1.5)
    expect(Math.abs(inputBox.height - 40)).toBeLessThan(1.5)

    /* Live edit updates iframe via host:setProp, Escape cancels and restores original text */
    await page.keyboard.type('Temporary text')
    await expect.poll(async () => frameLoc.locator('#title').textContent()).toBe('Temporary text')
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'p1c-inline-text-edit.png') })
    await page.keyboard.press('Escape')
    expect(await inlineInput.count()).toBe(0)
    await expect.poll(async () => frameLoc.locator('#title').textContent()).toBe('Hello mount')

    /* Double-click again, type new text, and press Enter to commit */
    await page.mouse.dblclick(iframeBox.x + 60, iframeBox.y + 45)
    await inlineInput.waitFor()
    await page.keyboard.type('Committed on canvas')
    await page.keyboard.press('Enter')
    expect(await inlineInput.count()).toBe(0)
    await expect.poll(async () => frameLoc.locator('#title').textContent()).toBe('Committed on canvas')

    /* Non-LOCAL SHARED_COMPONENT node 'cta' refuses inline canvas text edit */
    await page.mouse.click(iframeBox.x + 60, iframeBox.y + 140)
    await page.waitForFunction(() => window.mountHarness.state().mount?.selectedId === 'cta')
    await page.mouse.dblclick(iframeBox.x + 60, iframeBox.y + 140)
    expect(await inlineInput.count()).toBe(0)
  })

  it('5: Ordered stack drag and controls preserve the selected mount node', async () => {
    await seedMount()
    const iframeBox = (await page.locator('[data-testid="neutral-extension-mount"]').boundingBox())!
    await page.mouse.click(iframeBox.x + 60, iframeBox.y + 45)
    await page.locator('[data-testid="mount-stack-section"]').waitFor()

    const stack = () => page.evaluate(() => window.mountHarness.state().mount?.selectedNode?.stack ?? [])
    await expect.poll(async () => (await stack()).map((item) => item.id)).toEqual(['stack-spacing', 'stack-shadow'])

    await page
      .locator('[data-testid="mount-stack-item-stack-shadow"]')
      .dragTo(page.locator('[data-testid="mount-stack-item-stack-spacing"]'))
    await expect.poll(async () => (await stack()).map((item) => item.id)).toEqual(['stack-shadow', 'stack-spacing'])
    expect(await page.evaluate(() => window.mountHarness.state().mount?.selectedId)).toBe('title')

    await page.locator('[data-testid="mount-stack-actions-stack-shadow"]').click()
    await page.locator('[data-testid="mount-stack-toggle-stack-shadow"]').click()
    await expect.poll(async () => (await stack()).find((item) => item.id === 'stack-shadow')?.enabled).toBe(false)

    await page.locator('[data-testid="mount-stack-add"]').click()
    await page.locator('[data-testid="mount-stack-search"]').fill('Project')
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'p1e-stack-picker.png') })
    await page.locator('[data-testid="mount-stack-picker-item-custom-shadow"]').click()
    // The optimistic `opt-` id is replaced once the mount answers, detaching its row: wait for the mount's id.
    const addedItem = async () => (await stack()).find((item) => item.id.startsWith('stack-added-'))
    await expect.poll(async () => (await addedItem())?.catalogId).toBe('custom-shadow')
    expect(await page.evaluate(() => window.mountHarness.state().mount?.selectedId)).toBe('title')

    const added = (await addedItem())!
    await page.locator(`[data-testid="mount-stack-actions-${added.id}"]`).click()
    await page.locator(`[data-testid="mount-stack-remove-${added.id}"]`).click()
    await expect.poll(async () => (await stack()).some((item) => item.id === added.id)).toBe(false)
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'p1e-stack-final.png') })
  })

  it('6: Responsive presets resize the mounted iframe to 360 / 412 / 680 / 960 and update the breakpoint badge', async () => {
    await seedMount('?caps=env,playback')
    const iframe = page.locator('[data-testid="neutral-extension-mount"]')
    const box = (await iframe.boundingBox())!
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.locator('[data-testid="mount-control-bar"]').waitFor()
    const expected = [
      [360, 'Compact'],
      [412, 'Compact'],
      [680, 'Medium'],
      [960, 'Expanded'],
    ] as const
    for (const [width, klass] of expected) {
      await page.locator('[data-testid="mount-preset-trigger"]').click()
      await page.locator(`[data-testid="mount-preset-${width}"]`).click()
      await expect.poll(async () => iframe.evaluate((el) => (el as HTMLIFrameElement).offsetWidth)).toBe(width)
      await expect.poll(async () => page.locator('[data-testid="mount-breakpoint"]').textContent()).toBe(klass)
      expect(await page.locator('[data-testid="mount-size-readout"]').textContent()).toBe(`${width}×300 dp`)
    }
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'che-12503-glass-toolbar.png') })
    /* two clusters, split by a hairline, floating above the frame */
    expect(await page.locator('[data-testid="mount-bar-divider"]').count()).toBe(1)
    const bar = (await page.locator('[data-testid="mount-control-bar"]').boundingBox())!
    const now = (await iframe.boundingBox())!
    expect(bar.y + bar.height).toBeLessThanOrEqual(now.y)
  })

  it('7: Dragging a frame edge handle resizes the mounted iframe live and moves the breakpoint badge', async () => {
    await seedMount()
    const iframe = page.locator('[data-testid="neutral-extension-mount"]')
    /* a click on the frame's name selects the frame itself, which wears the edge grips */
    await page.locator('[data-frame-title]').click()
    await page.locator('[data-testid="mount-control-bar"]').waitFor()
    const width = () => iframe.evaluate((el) => (el as HTMLIFrameElement).offsetWidth)
    const start = await width()
    expect(await page.locator('[data-testid="mount-breakpoint"]').textContent()).toBe('Compact')
    /* the east edge: halfway down the frame's right side */
    const grip = (await page.locator('[data-frame-resize-handle="e"]').boundingBox())!
    const x = grip.x + grip.width / 2
    const y = grip.y + grip.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    const seen: number[] = []
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(x + i * 40, y)
      seen.push(await width())
    }
    /* the iframe follows the pointer on every move, before release */
    expect(seen[0]).toBeGreaterThan(start)
    expect(new Set(seen).size).toBeGreaterThan(5)
    expect(seen.at(-1)).toBeGreaterThanOrEqual(start + 300)
    await expect.poll(async () => page.locator('[data-testid="mount-breakpoint"]').textContent()).toBe('Medium')
    expect(await page.locator('[data-testid="mount-size-readout"]').textContent()).toContain(`${seen.at(-1)}×`)
    await page.mouse.up()
  })
})
