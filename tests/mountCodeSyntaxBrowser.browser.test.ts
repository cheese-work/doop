import path from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import type { Frame } from '../shared/types'
import { fixtureUrl } from './browser'

const shotDir = process.env.DOOP_CODE_SHOT_DIR

const KOTLIN_FILE = [
  'package demo.checkin',
  '',
  '/* outer /* nested */ comment */',
  '@Composable',
  'fun DailyCheckin(day: Int = 7) {',
  '  // Tiếng Việt & emoji 🎉',
  '  val escaped = "He said \\"hi\\" \\\\ ${if (day == 7) "D7" else "D3"}"',
  '  val markup = "<script>alert(1)</script><img src=x onerror=alert(1)>"',
  '  val raw = """',
  '    Multiline "quoted" text & Điểm danh 🪙',
  '    <b>not html</b>',
  '  """.trimIndent()',
  `  val longLine = "${'x'.repeat(280)}" // tail comment`,
  '  val pad = 16.dp',
  '  val label = if (day == 7) "Day 7" else "Other"',
  '  Text(text = label, modifier = Modifier.padding(pad))',
  '}',
  ...Array.from({ length: 45 }, (_, i) => `// padding line ${i + 18}`),
].join('\n')

/* Real Chromium proof for RC-61: light/dark syntax colors, metric alignment, scroll sync, copy, safety, and RC-59 range. */
describe.skipIf(!findBrowserPath())('RC-61 Code Kotlin syntax highlighting (Playwright)', { timeout: 60_000 }, () => {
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
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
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

  async function openKotlinCode(readOnly = true) {
    const url = fixtureUrl('neutralMountPage.html')
    await page.evaluate((frame) => window.mountHarness.seed(frame), frameFor(url))
    await page.locator('[data-testid="neutral-extension-mount"]').waitFor()
    await page.waitForFunction((expectedUrl) => {
      const mount = window.mountHarness.state().mount
      return mount?.url === expectedUrl && mount.ready && mount.nodes.length > 0
    }, url)
    const box = (await page.locator('[data-testid="neutral-extension-mount"]').boundingBox())!
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.locator('[data-testid="mount-tab-code"]').click()
    await page.locator('[data-testid="mount-source-editor"]').waitFor()

    /* Deliver a Kotlin mount:source with RC-59 highlightRange on the selected title node. */
    await page.evaluate(
      ({ content, ro }) => {
        const iframe = document.querySelector<HTMLIFrameElement>('[data-testid="neutral-extension-mount"]')!
        const ev = new MessageEvent('message', {
          origin: new URL(iframe.src).origin,
          source: iframe.contentWindow,
          data: {
            protocol: 'doop-mount/v1',
            type: 'mount:source',
            filePath: 'DailyCheckinClean.kt',
            language: 'kotlin',
            content,
            sha256: 'sha-browser-1',
            readOnly: ro,
            nodeId: 'title',
            highlightLine: 4,
            highlightRange: { startLine: 4, startColumn: 1, endLine: 17, endColumn: 1 },
          },
        })
        window.dispatchEvent(ev)
      },
      { content: KOTLIN_FILE, ro: readOnly },
    )
    await page.locator('[data-testid="mount-source-code"]').waitFor()
  }

  it('distinguishes Kotlin syntax in light and dark themes with aligned metrics, scroll sync, copy and XSS safety', async () => {
    await openKotlinCode(true)

    const inspectMetricsAndColors = () =>
      page.evaluate(() => {
        const editor = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
        const code = document.querySelector<HTMLPreElement>('[data-testid="mount-source-code"]')!
        const ecs = getComputedStyle(editor)
        const ccs = getComputedStyle(code)
        const colorOf = (kind: string) => {
          const el = code.querySelector<HTMLElement>(`[data-token="${kind}"]`)
          return el ? getComputedStyle(el).color : null
        }
        return {
          editorColor: ecs.color,
          caretColor: ecs.caretColor,
          sameFont:
            ecs.fontFamily === ccs.fontFamily && ecs.fontSize === ccs.fontSize && ecs.lineHeight === ccs.lineHeight,
          samePadding: ecs.paddingTop === ccs.paddingTop && ecs.paddingLeft === ccs.paddingLeft,
          fontSize: ecs.fontSize,
          lineHeight: ecs.lineHeight,
          colors: {
            keyword: colorOf('keyword'),
            string: colorOf('string'),
            comment: colorOf('comment'),
            annotation: colorOf('annotation'),
            number: colorOf('number'),
            type: colorOf('type'),
          },
          injectedDom: code.querySelectorAll('script, img, b').length,
          textExact: code.textContent === editor.value,
          readOnly: editor.readOnly,
        }
      })

    const light = await inspectMetricsAndColors()
    expect(light.sameFont).toBe(true)
    expect(light.samePadding).toBe(true)
    expect(light.fontSize).toBe('11px')
    expect(light.lineHeight).toBe('16px')
    expect(light.editorColor).toBe('rgba(0, 0, 0, 0)')
    expect(light.injectedDom).toBe(0)
    expect(light.textExact).toBe(true)
    expect(light.readOnly).toBe(true)
    expect(new Set(Object.values(light.colors)).size).toBe(6)
    expect(light.colors.keyword).toBe('rgb(109, 40, 217)')
    expect(light.colors.string).toBe('rgb(12, 107, 60)')
    expect(light.colors.comment).toBe('rgb(91, 97, 106)')

    /* Verify RC-59 range band & gutter before and after caret click */
    expect(await page.locator('[data-testid="mount-source-highlight"]').getAttribute('data-start')).toBe('4')
    expect(await page.locator('[data-testid="mount-source-highlight"]').getAttribute('data-end')).toBe('17')
    expect(await page.locator('[data-testid="mount-source-line-number"][data-active]').count()).toBe(14)

    /* Horizontal + vertical scroll sync on the long line */
    const scrolled = await page.evaluate(() => {
      const editor = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      editor.scrollTop = 96
      editor.scrollLeft = 180
      editor.dispatchEvent(new Event('scroll'))
      const code = document.querySelector<HTMLElement>('[data-testid="mount-source-code"]')!
      const gutter = document.querySelector<HTMLElement>('[data-testid="mount-source-gutter"] > div')!
      return {
        scrollTop: editor.scrollTop,
        scrollLeft: editor.scrollLeft,
        codeTransform: code.style.transform,
        gutterTransform: gutter.style.transform,
      }
    })
    expect(scrolled.scrollTop).toBe(96)
    expect(scrolled.scrollLeft).toBeGreaterThan(0)
    expect(scrolled.codeTransform).toBe(`translate(${-scrolled.scrollLeft}px, -96px)`)
    expect(scrolled.gutterTransform).toBe('translateY(-96px)')

    /* Real clipboard copy (Ctrl+C -> navigator.clipboard) preserves exact verbatim text */
    const targetLine = 'val markup = "<script>alert(1)</script><img src=x onerror=alert(1)>"'
    const selectedText = await page.evaluate((target) => {
      const editor = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const idx = editor.value.indexOf(target)
      editor.focus({ preventScroll: true })
      editor.setSelectionRange(idx, idx + target.length)
      editor.scrollTop = 0
      editor.scrollLeft = 0
      editor.dispatchEvent(new Event('scroll'))
      return editor.value.slice(editor.selectionStart, editor.selectionEnd)
    }, targetLine)
    expect(selectedText).toBe(targetLine)
    await page.keyboard.press('Control+C')
    const copiedText = await page.evaluate(() => navigator.clipboard.readText())
    expect(copiedText).toBe(targetLine)
    /* Wait a frame so scrollTop=0 settles, then capture light & dark screenshots showing all token colors + RC-59 band */
    await page.evaluate(() => {
      const editor = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      editor.scrollTop = 0
      editor.scrollLeft = 0
      editor.dispatchEvent(new Event('scroll'))
    })
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'rc61-1440-light.png') })

    /* Flip to dark theme and confirm distinct dark palette + caret contrast */
    await page.evaluate(() => document.documentElement.classList.add('dark'))
    const dark = await inspectMetricsAndColors()
    expect(dark.colors.keyword).toBe('rgb(196, 181, 253)')
    expect(dark.colors.string).toBe('rgb(111, 216, 160)')
    expect(dark.colors.comment).toBe('rgb(156, 163, 175)')
    expect(dark.colors.keyword).not.toBe(light.colors.keyword)
    expect(dark.caretColor).toBe('rgb(242, 242, 242)')
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'rc61-1440-dark.png') })

    /* Narrow viewport (390px) keeps identical font metrics and alignment */
    await page.setViewportSize({ width: 390, height: 844 })
    const mobile = await inspectMetricsAndColors()
    expect(mobile.sameFont).toBe(true)
    expect(mobile.samePadding).toBe(true)
    expect(mobile.fontSize).toBe('11px')
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'rc61-390-dark.png') })
  })

  it('restores Kotlin syntax, real copy, D7->line 50->D3->D7, scroll sync, drafts and file changes in unified Inspector', async () => {
    const canvasPage = await context.newPage()
    canvasPage.on('pageerror', (e) => errors.push(String(e)))
    await canvasPage.addInitScript(() => {
      Object.defineProperty(window, 'WebSocket', {
        value: class {
          readyState = 0
          static OPEN = 1
          close() {}
        },
      })
    })
    await canvasPage.route('**/api/**', (route) => {
      const pathname = new URL(route.request().url()).pathname
      const body =
        pathname === '/api/auth/get-session'
          ? { user: { id: 'u', name: 'Tester', email: 'tester@test.dev' }, session: { id: 's', userId: 'u' } }
          : pathname === '/api/canvases/c/fonts'
            ? []
            : pathname === '/api/canvases/c/bridge'
              ? { agentRef: null, agentName: null, agents: [], watcherSeenAt: null, status: 'no_agent_selected' }
              : {}
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    await canvasPage.goto(fixtureUrl('canvasPage.html?frame=compose'))
    await canvasPage.waitForFunction(() => !!window.canvasPageHarness && !!document.querySelector('.stage'))
    await canvasPage.evaluate((mountUrl) => {
      localStorage.clear()
      window.canvasPageHarness.seed([
        {
          id: 'compose',
          canvasId: 'c',
          name: 'DailyCheckin',
          x: 80,
          y: 60,
          width: 400,
          height: 300,
          html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${mountUrl}"></head><body></body></html>`,
          createdAt: 0,
          updatedAt: 0,
          updatedBy: 'Tester',
        },
      ])
    }, fixtureUrl('neutralMountPage.html'))
    await canvasPage.locator('iframe[data-testid="neutral-extension-mount"]').waitFor()
    await canvasPage.locator('[data-testid="frame-inspector-tab-code"]').waitFor()

    /* Click Title inside the mount iframe to open the unified Inspector */
    const box = (await canvasPage.locator('iframe[data-testid="neutral-extension-mount"]').boundingBox())!
    await canvasPage.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.16)
    await canvasPage.locator('[data-testid="mount-inspector"]').waitFor()
    expect(await canvasPage.locator('[data-testid="canvas-inspector-toggle"]').count()).toBe(1)

    /* Switch to Code inside the unified Inspector and deliver Kotlin source with RC-59 range */
    await canvasPage.locator('[data-testid="mount-tab-code"]').click()
    await canvasPage.locator('[data-testid="mount-source-editor"]').waitFor()
    const sendSource = (over: Record<string, unknown>) =>
      canvasPage.evaluate((payload) => {
        const iframe = document.querySelector<HTMLIFrameElement>('iframe[data-testid="neutral-extension-mount"]')!
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: new URL(iframe.src).origin,
            source: iframe.contentWindow,
            data: {
              protocol: 'doop-mount/v1',
              type: 'mount:source',
              filePath: 'DailyCheckinClean.kt',
              language: 'kotlin',
              content: payload.content,
              sha256: 'sha-unified-1',
              readOnly: false,
              nodeId: 'title',
              highlightLine: 4,
              highlightRange: { startLine: 4, startColumn: 1, endLine: 17, endColumn: 1 },
              ...payload,
            },
          }),
        )
      }, over)

    await sendSource({ content: KOTLIN_FILE })
    await canvasPage.locator('[data-testid="mount-source-code"]').waitFor()
    expect(await canvasPage.locator('[data-testid="mount-source-highlight"]').getAttribute('data-start')).toBe('4')
    expect(await canvasPage.locator('[data-testid="mount-source-highlight"]').getAttribute('data-end')).toBe('17')

    /* RC-59 caret sequence in unified Inspector: title (D7) -> line 50 -> cta (D3) -> title (D7) */
    await canvasPage.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const idx = ta.value.indexOf('// padding line 50')
      ta.focus({ preventScroll: true })
      ta.setSelectionRange(idx, idx)
      ta.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(await canvasPage.locator('[data-testid="mount-source-highlight"]').getAttribute('data-start')).toBe('50')
    expect(await canvasPage.locator('[data-testid="mount-source-highlight"]').getAttribute('data-end')).toBe('50')
    await canvasPage.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.48)
    await canvasPage.waitForFunction(
      () => document.querySelector('[data-testid="mount-inspector-name"]')?.textContent?.trim() !== 'Title',
    )
    await sendSource({
      content: KOTLIN_FILE,
      nodeId: 'cta',
      highlightLine: 25,
      highlightRange: { startLine: 25, startColumn: 1, endLine: 30, endColumn: 1 },
    })
    expect(await canvasPage.locator('[data-testid="mount-source-highlight"]').getAttribute('data-start')).toBe('25')
    await canvasPage.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.16)
    await canvasPage.waitForFunction(
      () => document.querySelector('[data-testid="mount-inspector-name"]')?.textContent?.trim() === 'Title',
    )
    await sendSource({
      content: KOTLIN_FILE,
      nodeId: 'title',
      highlightLine: 4,
      highlightRange: { startLine: 4, startColumn: 1, endLine: 17, endColumn: 1 },
    })
    expect(await canvasPage.locator('[data-testid="mount-source-highlight"]').getAttribute('data-start')).toBe('4')
    expect(await canvasPage.locator('[data-testid="mount-source-highlight"]').getAttribute('data-end')).toBe('17')

    /* Real copy inside unified Inspector */
    const target = 'val escaped = "He said \\"hi\\" \\\\ ${if (day == 7) "D7" else "D3"}"'
    await canvasPage.evaluate((t) => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const idx = ta.value.indexOf(t)
      ta.focus({ preventScroll: true })
      ta.setSelectionRange(idx, idx + t.length)
    }, target)
    await canvasPage.keyboard.press('Control+C')
    expect(await canvasPage.evaluate(() => navigator.clipboard.readText())).toBe(target)

    /* Scroll + unsent draft -> switch Code -> Design -> Code -> close & reopen unified Inspector */
    await canvasPage.evaluate((src) => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(ta, `// unified-draft\n${src}`)
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      ta.scrollTop = 128
      ta.scrollLeft = 96
      ta.dispatchEvent(new Event('scroll'))
    }, KOTLIN_FILE)
    await canvasPage.locator('[data-testid="mount-tab-code-dirty"]').waitFor()

    await canvasPage.locator('[data-testid="mount-tab-design"]').click()
    await canvasPage.locator('[data-testid="mount-tab-code"]').click()
    await canvasPage.locator('[data-testid="mount-source-code"]').waitFor()
    await canvasPage.locator('[data-testid="canvas-inspector-toggle"]').click()
    await canvasPage.locator('[data-testid="canvas-inspector-toggle"]').click()
    await canvasPage.locator('[data-testid="mount-source-code"]').waitFor()

    const restored = await canvasPage.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
      const code = document.querySelector<HTMLElement>('[data-testid="mount-source-code"]')!
      const gutter = document.querySelector<HTMLElement>('[data-testid="mount-source-gutter"] > div')!
      return {
        startsWithDraft: ta.value.startsWith('// unified-draft\n'),
        scrollTop: ta.scrollTop,
        scrollLeft: ta.scrollLeft,
        codeTransform: code.style.transform,
        gutterTransform: gutter.style.transform,
        kwColor: getComputedStyle(code.querySelector<HTMLElement>('[data-token="keyword"]')!).color,
      }
    })
    expect(restored.startsWithDraft).toBe(true)
    expect(restored.scrollTop).toBe(128)
    expect(restored.scrollLeft).toBeGreaterThan(0)
    expect(restored.codeTransform).toBe(`translate(${-restored.scrollLeft}px, -128px)`)
    expect(restored.gutterTransform).toBe('translateY(-128px)')
    expect(restored.kwColor).toBe('rgb(109, 40, 217)')

    /* File switch clears stale scroll and updates highlighting */
    await sendSource({
      filePath: 'OtherScreen.kt',
      sha256: 'sha-unified-2',
      content: 'package demo.other\n@Composable\nfun OtherScreen() = Unit\n',
      highlightLine: 2,
      highlightRange: { startLine: 2, startColumn: 1, endLine: 3, endColumn: 1 },
    })
    const switched = await canvasPage.evaluate(() => ({
      path: document.querySelector('[data-testid="mount-source-path"]')?.textContent,
      scrollTop: document.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!.scrollTop,
      code: document.querySelector('[data-testid="mount-source-code"]')?.textContent,
    }))
    expect(switched.path).toBe('OtherScreen.kt:2–3')
    expect(switched.scrollTop).toBe(0)
    expect(switched.code).toContain('fun OtherScreen()')
    await canvasPage.close()
  })
})
