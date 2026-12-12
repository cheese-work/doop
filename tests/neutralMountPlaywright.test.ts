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
    expect(await page.locator('[data-testid="mount-section-size_space"]').count()).toBe(1)
    expect(await page.locator('[data-testid="mount-source-editor"]').count()).toBe(0)
    expect(await page.locator('[data-testid="mount-tab-code-dirty"]').count()).toBe(0)

    /* Switch to Code tab: line numbers & active line highlight render */
    await page.locator('[data-testid="mount-tab-code"]').click()
    const editor = page.locator('[data-testid="mount-source-editor"]')
    await editor.waitFor()
    expect(await page.locator('[data-testid="mount-source-highlight"]').getAttribute('data-line')).toBe('2')
    const initialLines = await page.locator('[data-testid="mount-source-line-number"]').count()
    expect(initialLines).toBeGreaterThanOrEqual(3)

    /* Type multi-line source so editor can scroll and verify gutter scroll sync + active line update */
    const manyLines = Array.from({ length: 100 }, (_, i) => `row ${i + 1}${i === 1 ? ' updated' : ''}`).join('\n')
    await editor.fill(manyLines)
    expect(await page.locator('[data-testid="mount-tab-code-dirty"]').count()).toBe(1)
    expect(await page.locator('[data-testid="mount-source-line-number"]').count()).toBe(100)

    /* Move caret to line 1 with real keyboard input -> active line highlight updates to 1 */
    await editor.focus()
    await page.keyboard.press('Control+Home')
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

    /* Apply source -> mount:sourceApplied returns diff -> collapsible Diff preview appears */
    await page.locator('[data-testid="mount-source-apply"]').click()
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

  it('3: Neutral Environment & Playback Mini-Bar renders only when advertised and drives host:setEnv / host:setPlayback', async () => {
    /* Unadvertised capabilities -> mini-bar absent even when frame is selected */
    await seedMount()
    const box1 = (await page.locator('[data-testid="neutral-extension-mount"]').boundingBox())!
    await page.mouse.click(box1.x + 60, box1.y + 45)
    await page.locator('[data-testid="mount-mode-toggle"]').waitFor()
    expect(await page.locator('[data-testid="mount-control-bar"]').count()).toBe(0)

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
    await page.locator('[data-testid="mount-playback-rate-0.25"]').click()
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

    await page.locator('[data-testid="mount-stack-toggle-stack-shadow"]').click()
    await expect.poll(async () => (await stack()).find((item) => item.id === 'stack-shadow')?.enabled).toBe(false)

    await page.locator('[data-testid="mount-stack-add"]').click()
    await page.locator('[data-testid="mount-stack-search"]').fill('Project')
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'p1e-stack-picker.png') })
    await page.locator('[data-testid="mount-stack-picker-item-custom-shadow"]').click()
    await expect.poll(async () => (await stack()).some((item) => item.catalogId === 'custom-shadow')).toBe(true)
    expect(await page.evaluate(() => window.mountHarness.state().mount?.selectedId)).toBe('title')

    const added = (await stack()).find((item) => item.catalogId === 'custom-shadow' && item.id !== 'stack-shadow')!
    await page.locator(`[data-testid="mount-stack-remove-${added.id}"]`).click()
    await expect.poll(async () => (await stack()).some((item) => item.id === added.id)).toBe(false)
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'p1e-stack-final.png') })
  })
  it('6: Library insert renders an Unwired preview node and Wire with Agent hands off the structured task', async () => {
    await seedMount('?library')
    const iframeBox = (await page.locator('[data-testid="neutral-extension-mount"]').boundingBox())!
    await page.mouse.click(iframeBox.x + 60, iframeBox.y + 45)
    await page.locator('[data-testid="mount-inspector"]').waitFor()
    await page.evaluate(() => {
      const w = window as unknown as {
        wireTasks: unknown[]
        mountHarness: { onWire: (fn: (t: unknown) => Promise<void>) => void }
      }
      w.wireTasks = []
      w.mountHarness.onWire((task) => {
        w.wireTasks.push(task)
        return Promise.resolve()
      })
    })

    /* the Library tab lists the modifiers and the reported composable */
    await page.locator('[data-testid="mount-tab-library"]').click()
    expect(await page.locator('[data-testid="mount-library-modifier"]').count()).toBe(8)
    expect(await page.locator('[data-testid="mount-library-component"]').count()).toBe(1)

    /* a real HTML5 drag from the Library row onto the frame sends host:insertPreviewComponent */
    const row = (await page.locator('[data-testid="mount-library-component"]').boundingBox())!
    await page.mouse.move(row.x + 20, row.y + row.height / 2)
    await page.mouse.down()
    await page.mouse.move(iframeBox.x + 200, iframeBox.y + 200, { steps: 12 })
    await page.locator('[data-testid="mount-drop-layer"]').waitFor()
    await page.mouse.move(iframeBox.x + 300, iframeBox.y + 250, { steps: 4 })
    await page.mouse.up()
    await page.locator('[data-testid="mount-drop-layer"]').waitFor({ state: 'detached' })
    const frameLoc = page.frameLocator('[data-testid="neutral-extension-mount"]')
    await expect
      .poll(async () =>
        frameLoc.locator('#root').evaluate(() => (window as unknown as { lastInsert?: unknown }).lastInsert),
      )
      .toMatchObject({
        type: 'host:insertPreviewComponent',
        parentNodeId: 'root',
        componentId: 'comp:Chip',
        defaultProps: { label: 'Chip' },
      })
    await expect.poll(async () => frameLoc.locator('#chip-1').textContent()).toBe('Chip')

    /* the node is reported unwired: banner and canvas badge say so */
    await page.locator('[data-testid="mount-tab-design"]').click()
    await page.locator('[data-testid="mount-unwired-banner"]').waitFor()
    expect(await page.locator('[data-testid="mount-unwired-banner"]').textContent()).toContain(
      'Component inserted in preview only — state/callbacks are not yet wired into Kotlin source.',
    )
    expect(await page.locator('[data-testid="mount-wired-flag"] [data-testid="mount-unwired-badge"]').count()).toBe(1)
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'che-12505-unwired.png') })

    /* Wire with Agent emits the exact structured payload, then the badge reads Wired */
    await page.locator('[data-testid="mount-wire-with-agent"]').click()
    await expect
      .poll(async () => page.evaluate(() => (window as unknown as { wireTasks: unknown[] }).wireTasks.length))
      .toBe(1)
    const task = await page.evaluate(() => (window as unknown as { wireTasks: unknown[] }).wireTasks[0])
    expect(task).toMatchObject({
      frameId: 'f',
      parentSourceRef: null,
      componentFqn: 'app.ui.Chip',
      currentProps: expect.any(Object),
      missingBindings: ['onClick'],
    })
    expect(Object.keys(task as object).sort()).toEqual([
      'componentFqn',
      'currentProps',
      'frameId',
      'insertIndex',
      'missingBindings',
      'parentSourceRef',
    ])
    await page.locator('[data-testid="mount-wired-badge"]').first().waitFor()
    expect(await page.locator('[data-testid="mount-unwired-banner"]').count()).toBe(0)
  })
})
