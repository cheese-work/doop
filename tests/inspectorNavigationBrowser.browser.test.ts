import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

const LONG_SOURCE = Array.from(
  { length: 70 },
  (_, i) => `line ${String(i + 1).padStart(2, '0')} = "${'horizontal-scroll-payload-'.repeat(6)}${i + 1}"`,
).join('\n')

describe.skipIf(!findBrowserPath())('RC-62 unified Inspector canvas control (browser)', { timeout: 45_000 }, () => {
  const pages = pagePerTest()
  let page: Page

  const COMPOSE = () => ({
    ...canvasFrame({ id: 'compose', name: 'Compose', x: 80, y: 60, width: 400, height: 300 }),
    html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${fixtureUrl('neutralMountPage.html')}"></head><body></body></html>`,
  })
  const HTML_CARD = () => ({
    ...canvasFrame({ id: 'html-card', name: 'HTML Card', x: 560, y: 60, width: 320, height: 240 }),
    html: '<!doctype html><html><body><div id="hero"><h1>Hello HTML</h1></div></body></html>',
  })

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(15_000)
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(page)
    await page.goto(fixtureUrl('canvasPage.html'))
    await page.evaluate((src) => {
      localStorage.clear()
      sessionStorage.setItem('nextSourceText', src)
    }, LONG_SOURCE)
  })

  async function selectMountTitle(p: Page) {
    /* wait for the mount iframe to finish handshake & report its nodes */
    await p.waitForSelector('iframe[data-testid="neutral-extension-mount"]')
    await p.waitForSelector('[data-testid="frame-inspector-tab-code"]')
    const box = await p.$eval('iframe[data-testid="neutral-extension-mount"]', (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
    /* #title sits at x: 20..220 (5%..55%) and y: 30..70 (10%..23%) inside the 400x300 mount */
    await p.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.16)
    await p.waitForSelector('[data-testid="mount-inspector"]')
    await p.waitForFunction(
      () => document.querySelector('[data-testid="mount-inspector-name"]')?.textContent?.trim() === 'Title',
    )
  }

  it('switches Design/Code from one canvas control with keyboard, focus, scroll, drafts, HTML panels and steady camera', async () => {
    await page.setViewport({ width: 1440, height: 640 })
    await showCanvasPage(page, [COMPOSE(), HTML_CARD()], '?frame=compose')
    await selectMountTitle(page)

    /* exactly one Inspector toggle in Canvas panels; no separate Design or Code buttons on the canvas toolbar */
    const canvasPanelInfo = await page.evaluate(() => {
      const toggles = document.querySelectorAll('[data-testid="canvas-inspector-toggle"]')
      const toolbarButtons = [...document.querySelectorAll('[aria-label="Canvas panels"] button')].map((b) =>
        b.getAttribute('aria-label'),
      )
      return {
        toggleCount: toggles.length,
        pressed: toggles[0]?.getAttribute('aria-pressed'),
        separateDesignCode: toolbarButtons.filter((l) => l && /\b(design|code)\b/i.test(l)),
      }
    })
    expect(canvasPanelInfo).toEqual({ toggleCount: 1, pressed: 'true', separateDesignCode: [] })

    const cameraBefore = await page.evaluate(() => {
      const iframe = document.querySelector('iframe[data-testid="neutral-extension-mount"]')!
      const r = iframe.getBoundingClientRect()
      const world = document.querySelector<HTMLElement>('.world')
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
        worldTransform: world ? getComputedStyle(world).transform : '',
      }
    })

    /* type an unsent property draft in Design and record Design scroll */
    await page.focus('[data-testid="mount-prop-text"]')
    /* select() and not Ctrl+A, which does not select all on macOS */
    await page.$eval('[data-testid="mount-prop-text"]', (el) => (el as HTMLInputElement).select())
    await page.keyboard.type('Draft title')
    const designScrollBefore = await page.evaluate(() => {
      const body = document.querySelector<HTMLElement>('[data-testid="mount-inspector"] [data-slot="panel-body"]')!
      body.scrollTop = 90
      body.dispatchEvent(new Event('scroll'))
      return Math.round(body.scrollTop)
    })
    expect(designScrollBefore).toBeGreaterThan(0)

    /* keyboard switch: Design -> Code via ArrowRight on the active tab */
    await page.focus('[data-testid="mount-tab-design"]')
    await page.keyboard.press('ArrowRight')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    const codeFocus = await page.evaluate(() => ({
      activeId: document.activeElement?.getAttribute('data-testid'),
      tabState: document.querySelector('[data-testid="mount-tab-code"]')?.getAttribute('data-state'),
    }))
    expect(codeFocus).toEqual({ activeId: 'mount-tab-code', tabState: 'active' })

    /* enter a long unsent code draft so the textarea overflows vertically & horizontally, then scroll */
    await page.evaluate((src) => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      /* the fixture refuses FAIL, so live apply can never turn this draft into the source */
      setter.call(ta, `// rc62-draft FAIL\n${src}`)
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    }, LONG_SOURCE)
    await page.waitForSelector('[data-testid="mount-tab-code-dirty"]')
    /* the refusal is the last thing live apply does with this draft: from here on nothing moves by itself */
    await page.waitForSelector('[data-testid="mount-source-status"][data-status="error"]')
    const codeScrollBefore = await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      ta.scrollTop = 160
      ta.scrollLeft = 48
      ta.dispatchEvent(new Event('scroll'))
      return { scrollTop: Math.round(ta.scrollTop), scrollLeft: Math.round(ta.scrollLeft) }
    })
    expect(codeScrollBefore.scrollTop).toBeGreaterThan(0)
    expect(codeScrollBefore.scrollLeft).toBeGreaterThan(0)

    /* close Inspector via Close button -> focus returns to the single canvas toggle, node stays selected */
    await page.click('[data-inspector-panel] [aria-label="Close"]')
    await page.waitForFunction(() => !document.querySelector('[data-inspector-panel]'))
    const afterClose = await page.evaluate(() => ({
      focusedTestId: document.activeElement?.getAttribute('data-testid'),
      pressed: document.querySelector('[data-testid="canvas-inspector-toggle"]')?.getAttribute('aria-pressed'),
    }))
    expect(afterClose).toEqual({ focusedTestId: 'canvas-inspector-toggle', pressed: 'false' })

    /* reopen Inspector from keyboard Enter on the single canvas control */
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'mount-tab-code', {
      timeout: 3_000,
    })
    const afterReopen = await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      return {
        name: document.querySelector('[data-testid="mount-inspector-name"]')?.textContent?.trim(),
        tabState: document.querySelector('[data-testid="mount-tab-code"]')?.getAttribute('data-state'),
        dirty: !!document.querySelector('[data-testid="mount-tab-code-dirty"]'),
        hasDraft: ta.value.includes('// rc62-draft'),
        scrollTop: Math.round(ta.scrollTop),
        scrollLeft: Math.round(ta.scrollLeft),
      }
    })
    expect(afterReopen).toEqual({
      name: 'Title',
      tabState: 'active',
      dirty: true,
      hasDraft: true,
      scrollTop: codeScrollBefore.scrollTop,
      scrollLeft: codeScrollBefore.scrollLeft,
    })

    /* keyboard switch back to Design via ArrowLeft -> prop draft, Design scroll + dirty dot survive */
    await page.keyboard.press('ArrowLeft')
    await page.waitForSelector('[data-testid="mount-prop-text"]')
    /* RC-300: read only once the panel has narrowed from Code width back to Design width, so the
       text reflow it causes cannot move the restored scroll after the assertion has passed */
    await page.waitForFunction(() => document.querySelector('[data-inspector-panel]')?.getAnimations().length === 0, {
      timeout: 3_000,
    })
    await page.waitForFunction(
      () =>
        (document.querySelector<HTMLElement>(
          '[data-testid="mount-inspector"] [data-state="active"] [data-slot="panel-body"]',
        )?.scrollTop ?? 0) > 0,
      { timeout: 3_000 },
    )
    const backInDesign = await page.evaluate(() => ({
      propDraft: document.querySelector<HTMLInputElement>('[data-testid="mount-prop-text"]')?.value,
      designScrollTop: Math.round(
        document.querySelector<HTMLElement>(
          '[data-testid="mount-inspector"] [data-state="active"] [data-slot="panel-body"]',
        )?.scrollTop ?? 0,
      ),
      dirty: !!document.querySelector('[data-testid="mount-tab-code-dirty"]'),
    }))
    expect(backInDesign).toEqual({
      propDraft: 'Draft title',
      designScrollTop: designScrollBefore,
      dirty: true,
    })

    /* RC-300: Tab into the pane scrolls the focused control into view, and a later resize keeps it there */
    const designBody = '[data-testid="mount-inspector"] [data-state="active"] [data-slot="panel-body"]'
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('data-testid') === 'mount-section-toggle-modifiers',
    )
    const paneHeight = () => page.$eval(designBody, (el) => el.clientHeight)
    const tallPane = await paneHeight()
    const nextFrames = () =>
      page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await page.setViewport({ width: 1440, height: 590 })
    await page.waitForFunction((sel, h) => document.querySelector(sel)!.clientHeight < h, {}, designBody, tallPane)
    await nextFrames()
    const afterResize = await page.$eval(designBody, (body) => {
      const pane = body.getBoundingClientRect()
      const focused = document.activeElement!.getBoundingClientRect()
      return {
        scrollTop: Math.round(body.scrollTop),
        focusedVisible: focused.top >= pane.top && focused.bottom <= pane.bottom,
      }
    })
    expect(afterResize).toEqual({ scrollTop: 0, focusedVisible: true })
    await page.setViewport({ width: 1440, height: 640 })
    await page.waitForFunction((sel, h) => document.querySelector(sel)!.clientHeight === h, {}, designBody, tallPane)

    /* RC-300: a Design place below what the wider Code panel can scroll to comes back whole once the panel narrows */
    const designBottom = await page.$eval(designBody, (body) => {
      body.scrollTop = body.scrollHeight
      body.dispatchEvent(new Event('scroll'))
      return Math.round(body.scrollTop)
    })
    const panelSettled = () =>
      page.waitForFunction(() => document.querySelector('[data-inspector-panel]')?.getAnimations().length === 0, {
        timeout: 3_000,
      })
    await page.focus('[data-testid="mount-tab-design"]')
    await page.keyboard.press('ArrowRight')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    await panelSettled()
    await page.keyboard.press('ArrowLeft')
    await page.waitForSelector('[data-testid="mount-prop-text"]')
    await panelSettled()
    expect(await page.$eval(designBody, (body) => Math.round(body.scrollTop))).toBe(designBottom)

    /* toggling the single canvas Inspector button closes and reopens cleanly on the last view */
    await page.click('[data-testid="canvas-inspector-toggle"]')
    await page.waitForFunction(() => !document.querySelector('[data-inspector-panel]'))
    await page.click('[data-testid="canvas-inspector-toggle"]')
    await page.waitForSelector('[data-testid="mount-prop-text"]')
    expect(await page.$eval('[data-testid="mount-prop-text"]', (el) => (el as HTMLInputElement).value)).toBe(
      'Draft title',
    )

    /* camera / frame position never moved */
    const cameraAfter = await page.evaluate(() => {
      const iframe = document.querySelector('iframe[data-testid="neutral-extension-mount"]')!
      const r = iframe.getBoundingClientRect()
      const world = document.querySelector<HTMLElement>('.world')
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
        worldTransform: world ? getComputedStyle(world).transform : '',
      }
    })
    expect(cameraAfter).toEqual(cameraBefore)

    /* HTML frame inspector & element panel remain unaffected */
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll<HTMLElement>('button, [role="treeitem"]')].find(
        (el) => el.textContent?.trim() === 'HTML Card',
      )
      btn?.click()
    })
    await page.waitForFunction(() => !document.querySelector('[data-testid="mount-inspector"]'))
    if (!(await page.$('[data-inspector-panel]'))) {
      await page.click('[data-testid="canvas-inspector-toggle"]')
    }
    await page.waitForSelector('[data-inspector-panel]')
    /* upstream v0.16.0 keeps an HTML frame's editor always open under a plain "Code" heading, so the panel's
       Code section is that heading and its editor rather than a fold toggle button */
    const htmlInspector = await page.evaluate(() => ({
      hasMountTabs: !!document.querySelector('[data-testid="frame-inspector-tab-code"]'),
      hasCodeSection:
        [...document.querySelectorAll('[data-inspector-panel] h3')].some((h) => h.textContent?.trim() === 'Code') &&
        !!document.querySelector('[data-inspector-panel] textarea[aria-label="Edit the HTML"]'),
    }))
    expect(htmlInspector).toEqual({ hasMountTabs: false, hasCodeSection: true })
  })

  it('reveals the reselected layer range in Code instead of restoring stale scroll from before another layer', async () => {
    await page.setViewport({ width: 1440, height: 640 })
    await showCanvasPage(page, [COMPOSE()], '?frame=compose')
    await selectMountTitle(page)

    await page.click('[data-testid="mount-tab-code"]')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    /* make the source tall enough to scroll line 2 completely out of view */
    await page.evaluate((src) => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(ta, src)
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      ta.scrollTop = 480
      ta.dispatchEvent(new Event('scroll'))
    }, LONG_SOURCE)
    const scrolledAway = await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const hl = document.querySelector('[data-testid="mount-source-highlight"]')!
      return {
        scrollTop: Math.round(ta.scrollTop),
        hlTop: hl.getBoundingClientRect().top,
        edTop: ta.getBoundingClientRect().top,
      }
    })
    expect(scrolledAway.scrollTop).toBeGreaterThan(200)
    expect(scrolledAway.hlTop).toBeLessThan(scrolledAway.edTop)

    /* select CTA (another layer), then return to Title: Title's highlighted range must be visible */
    const box = await page.$eval('iframe[data-testid="neutral-extension-mount"]', (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.48)
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mount-inspector-name"]')?.textContent?.trim() === 'CTA',
    )
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.16)
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mount-inspector-name"]')?.textContent?.trim() === 'Title',
    )
    await page.waitForFunction(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')
      const hl = document.querySelector('[data-testid="mount-source-highlight"]')
      if (!ta || !hl) return false
      const edR = ta.getBoundingClientRect()
      const hlR = hl.getBoundingClientRect()
      return hlR.top >= edR.top && hlR.bottom <= edR.bottom
    })
    const afterReturn = await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const hl = document.querySelector('[data-testid="mount-source-highlight"]')!
      const edR = ta.getBoundingClientRect()
      const hlR = hl.getBoundingClientRect()
      return {
        scrollTop: Math.round(ta.scrollTop),
        visible: hlR.top >= edR.top && hlR.bottom <= edR.bottom,
      }
    })
    expect(afterReturn).toEqual({ scrollTop: 0, visible: true })
  })

  it('reveals the selected range in Code when switching source files A -> B -> A on the same node', async () => {
    await page.setViewport({ width: 1440, height: 640 })
    await showCanvasPage(page, [COMPOSE()], '?frame=compose')
    await selectMountTitle(page)

    await page.click('[data-testid="mount-tab-code"]')
    await page.waitForSelector('[data-testid="mount-source-editor"]')

    const postMountSource = async (filePath: string, highlightLine: number) => {
      const iframe = await page.$('iframe[data-testid="neutral-extension-mount"]')
      const frame = (await iframe?.contentFrame())!
      await frame.evaluate((msg) => window.parent.postMessage(msg, '*'), {
        protocol: 'doop-mount/v1',
        type: 'mount:source',
        filePath,
        language: 'kotlin',
        content: LONG_SOURCE,
        highlightLine,
        sha256: `sha-${filePath}-${highlightLine}`,
        readOnly: false,
      })
    }

    /* load file A highlighting line 55, then scroll away near line 5 (48px) */
    await postMountSource('src/FileA.kt', 55)
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mount-source-highlight"]')?.getAttribute('data-line') === '55',
    )
    await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      ta.scrollTop = 48
      ta.dispatchEvent(new Event('scroll'))
    })
    const scrolledAway = await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const hl = document.querySelector('[data-testid="mount-source-highlight"]')!
      return {
        scrollTop: Math.round(ta.scrollTop),
        hlTop: hl.getBoundingClientRect().top,
        edBottom: ta.getBoundingClientRect().bottom,
      }
    })
    expect(scrolledAway.scrollTop).toBe(48)
    expect(scrolledAway.hlTop).toBeGreaterThan(scrolledAway.edBottom)

    /* same node opens file B, then returns to file A: highlighted line 55 must be back in view */
    await postMountSource('src/Other.kt', 10)
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mount-source-highlight"]')?.getAttribute('data-line') === '10',
    )
    await postMountSource('src/FileA.kt', 55)
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mount-source-highlight"]')?.getAttribute('data-line') === '55',
    )
    const afterFileReturn = await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const hl = document.querySelector('[data-testid="mount-source-highlight"]')!
      const edR = ta.getBoundingClientRect()
      const hlR = hl.getBoundingClientRect()
      return {
        scrollTop: Math.round(ta.scrollTop),
        visible: hlR.top >= edR.top && hlR.bottom <= edR.bottom,
      }
    })
    expect(afterFileReturn.scrollTop).toBeGreaterThan(500)
    expect(afterFileReturn.visible).toBe(true)
  })

  it('opens and retains Design/Code state from one Inspector control on a 390px small screen', async () => {
    await page.setViewport({ width: 390, height: 844 })
    await showCanvasPage(page, [COMPOSE()], '?frame=compose')
    await page.waitForSelector('[data-testid="canvas-inspector-toggle"]')

    /* mobile sheet opens from the single Inspector control and switches Design -> Code */
    const mobileToggle = await page.$('[data-testid="canvas-inspector-toggle"]')
    expect(mobileToggle).not.toBeNull()
    /* a link picks the frame; the sheet waits for the control, so the canvas stays in view */
    expect(await page.$('[data-inspector-panel]')).toBeNull()
    await mobileToggle!.click()
    /* The Code tab moves with the opening sheet, so click after it settles. */
    await page.waitForFunction(() => {
      const sheet = document.querySelector('[data-slot="sheet-content"][data-side="bottom"][data-state="open"]')
      return !!sheet && sheet.getAnimations().every((animation) => animation.playState === 'finished')
    })
    await page.click('[data-testid="frame-inspector-tab-code"]')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    await page.focus('[data-testid="mount-source-editor"]')
    await page.keyboard.type('// mobile-draft FAIL\n')
    await page.waitForSelector('[data-testid="mount-source-status"][data-status="error"]')

    /* close sheet via header Close -> returns focus to single toggle; reopen retains Code + draft */
    await page.click('[data-inspector-panel] [aria-label="Close"]')
    await page.waitForFunction(() => !document.querySelector('[data-inspector-panel]'))
    await page.click('[data-testid="canvas-inspector-toggle"]')
    await page.waitForSelector('[data-testid="mount-source-editor"]')
    const mobileReopen = await page.evaluate(() => ({
      tabState: document.querySelector('[data-testid="frame-inspector-tab-code"]')?.getAttribute('data-state'),
      hasDraft:
        document
          .querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')
          ?.value.includes('// mobile-draft') ?? false,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    }))
    expect(mobileReopen).toEqual({ tabState: 'active', hasDraft: true, overflowX: false })
  })
})
