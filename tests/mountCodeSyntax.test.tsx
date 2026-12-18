// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountInspector } from '../src/components/MountInspector'
import { useMountDrafts } from '../src/lib/mountDrafts'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  emptyMountState,
  parseMountMessage,
  registerMountWindow,
  resetMountBridgeForTests,
  type MountNode,
  type MountToHost,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* RC-61: Code distinguishes Kotlin syntax in both themes while preserving RC-59 range, gutter, scroll, copy, drafts and safety. */
const KOTLIN_SAMPLE = [
  'package demo.checkin',
  '',
  '/* outer /* nested */ comment */',
  '@Composable',
  'fun DailyCheckin(day: Int = 7) {',
  '  // Tiếng Việt & emoji 🎉 line comment',
  '  val escaped = "He said \\"hi\\" \\\\ ${if (day == 7) "D7" else "D3"}"',
  '  val markup = "<script>alert(1)</script><img src=x onerror=alert(1)>"',
  '  val raw = """',
  '    Multiline "quoted" text & Điểm danh 🪙',
  '    <b>not html</b>',
  '  """.trimIndent()',
  '  val longLine = "' + 'x'.repeat(260) + '" // tail comment',
  '  val pad = 16.dp',
  '  val label = if (day == 7) "Day 7" else "Other"',
  '  val `fun` = true',
  '  Text(text = label, modifier = Modifier.padding(pad))',
  '}',
].join('\n')

const makeNode = (id: string): MountNode => ({
  id,
  name: id.split('.').at(-1)!,
  kind: 'scope',
  bounds: { x: 0, y: 0, width: 10, height: 10 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {},
  children: [],
})

type SourceReply = Extract<MountToHost, { type: 'mount:source' }>
const reply = (over: Record<string, unknown> = {}) =>
  parseMountMessage({
    protocol: MOUNT_PROTOCOL,
    type: 'mount:source',
    filePath: 'DailyCheckinClean.kt',
    language: 'kotlin',
    content: KOTLIN_SAMPLE,
    sha256: 'sha-k1',
    readOnly: true,
    highlightLine: 4,
    highlightRange: { startLine: 4, startColumn: 1, endLine: 17, endColumn: 1 },
    nodeId: 'DailyCheckin.D7',
    ...over,
  }) as SourceReply

describe('RC-61 Code highlights Kotlin syntax safely while preserving editor semantics', () => {
  let root: Root
  let container: HTMLDivElement
  const post = vi.fn()
  const q = <E extends Element = Element>(sel: string) => container.querySelector<E>(sel)
  const qa = <E extends Element = Element>(sel: string) => [...container.querySelectorAll<E>(sel)]

  beforeEach(() => {
    resetMountBridgeForTests()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    useStore.setState({
      mountFrames: {
        f1: {
          ...emptyMountState('https://x.test'),
          ready: true,
          revision: 1,
          nodes: [makeNode('DailyCheckin.D3'), makeNode('DailyCheckin.D7')],
          selectedId: 'DailyCheckin.D7',
          selectedNode: makeNode('DailyCheckin.D7'),
        },
      },
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    useMountDrafts.getState().reset()
  })

  const renderCode = async (sourceOver: Record<string, unknown> = {}) => {
    await act(async () =>
      root.render(
        <TooltipProvider>
          <MountInspector frameId="f1" nodeId="DailyCheckin.D7" onClose={() => {}} tab="code" onTabChange={() => {}} />
        </TooltipProvider>,
      ),
    )
    await act(async () => applyMountMessage('f1', reply(sourceOver)))
  }

  it('highlights Kotlin keywords, strings, comments, annotations, numbers and types with exact text fidelity', async () => {
    await renderCode()
    const layer = q<HTMLPreElement>('[data-testid="mount-source-code"]')
    const area = q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    expect(layer).not.toBeNull()
    expect(layer!.getAttribute('aria-hidden')).toBe('true')
    expect(layer!.textContent).toBe(KOTLIN_SAMPLE)
    expect(area.value).toBe(KOTLIN_SAMPLE)
    expect(area.readOnly).toBe(true)

    const tokensByKind = (kind: string) =>
      qa(`[data-testid="mount-source-code"] [data-token="${kind}"]`).map((el) => el.textContent)

    expect(tokensByKind('keyword')).toEqual(expect.arrayContaining(['package', 'fun', 'val', 'if', 'else', 'true']))
    /* backtick-escaped identifier `fun` must stay plain, not a keyword */
    expect(tokensByKind('keyword').filter((t) => t === 'fun')).toHaveLength(1)
    expect(tokensByKind('annotation')).toContain('@Composable')
    expect(tokensByKind('comment')).toEqual(
      expect.arrayContaining([
        '/* outer /* nested */ comment */',
        '// Tiếng Việt & emoji 🎉 line comment',
        '// tail comment',
      ]),
    )
    expect(tokensByKind('string').some((s) => s === '"He said \\"hi\\" \\\\ ${if (day == 7) "D7" else "D3"}"')).toBe(
      true,
    )
    expect(tokensByKind('string').some((s) => s?.includes('Multiline "quoted" text & Điểm danh 🪙'))).toBe(true)
    expect(tokensByKind('number')).toEqual(expect.arrayContaining(['7', '16']))
    expect(tokensByKind('type')).toEqual(expect.arrayContaining(['Int', 'Text', 'Modifier']))

    /* theme CSS variables are wired so light and dark themes both style tokens cleanly */
    const kwEl = q<HTMLElement>('[data-testid="mount-source-code"] [data-token="keyword"]')!
    const strEl = q<HTMLElement>('[data-testid="mount-source-code"] [data-token="string"]')!
    const cmtEl = q<HTMLElement>('[data-testid="mount-source-code"] [data-token="comment"]')!
    expect(kwEl.style.color).toBe('var(--syntax-keyword)')
    expect(strEl.style.color).toBe('var(--syntax-string)')
    expect(cmtEl.style.color).toBe('var(--syntax-comment)')
  })

  it('renders markup-like strings safely as literal text without injecting DOM elements', async () => {
    await renderCode()
    const layer = q<HTMLPreElement>('[data-testid="mount-source-code"]')!
    expect(layer.querySelector('script')).toBeNull()
    expect(layer.querySelector('img')).toBeNull()
    expect(layer.querySelector('b')).toBeNull()
    expect(layer.textContent).toContain('<script>alert(1)</script><img src=x onerror=alert(1)>')
    expect(layer.textContent).toContain('<b>not html</b>')
  })

  it('keeps non-Kotlin files plain while preserving RC-59 range, gutter, scroll sync, drafts and Escape reset', async () => {
    await renderCode({ language: 'text', filePath: 'Notes.txt', content: 'fun not kotlin\nline 2\nline 3' })
    expect(q('[data-testid="mount-source-code"]')).toBeNull()
    expect(q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!.getAttribute('data-syntax')).toBe('plain')

    /* Switch back to editable Kotlin and verify RC-59 band, scroll sync (vertical + horizontal), draft & Escape */
    await renderCode({ readOnly: false })
    const band = () => q('[data-testid="mount-source-highlight"]')
    expect(band()?.getAttribute('data-start')).toBe('4')
    expect(band()?.getAttribute('data-end')).toBe('17')
    expect(qa('[data-testid="mount-source-line-number"][data-active]')).toHaveLength(14)

    const area = q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    await act(async () => {
      area.scrollTop = 64
      area.scrollLeft = 120
      area.dispatchEvent(new Event('scroll'))
    })
    const gutterInner = q<HTMLElement>('[data-testid="mount-source-gutter"] > div')!
    const codeLayer = q<HTMLElement>('[data-testid="mount-source-code"]')!
    expect(gutterInner.style.transform).toBe('translateY(-64px)')
    expect(codeLayer.style.transform).toBe('translate(-120px, -64px)')

    /* Unsent draft updates highlighted tokens live and hides stale RC-59 band; Escape restores both */
    const edited = `// edited draft\n${KOTLIN_SAMPLE}`
    await act(async () => useMountDrafts.getState().setSourceDraft('f1', 'DailyCheckinClean.kt', edited))
    expect(band()).toBeNull()
    expect(q('[data-testid="mount-source-code"]')!.textContent).toBe(edited)
    expect(
      qa('[data-testid="mount-source-code"] [data-token="comment"]').some((el) => el.textContent === '// edited draft'),
    ).toBe(true)

    await act(async () => {
      area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(q('[data-testid="mount-source-code"]')!.textContent).toBe(KOTLIN_SAMPLE)
    expect(band()?.getAttribute('data-start')).toBe('4')
  })

  it('handles large Kotlin files cleanly and falls back to plain text above the safety limit', async () => {
    const bigKotlin = Array.from({ length: 1500 }, (_, i) => `val item${i} = "value ${i}" // row ${i + 1}`).join('\n')
    const t0 = performance.now()
    await renderCode({ content: bigKotlin, highlightRange: null, highlightLine: 1 })
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(2000)
    expect(q('[data-testid="mount-source-code"]')?.textContent).toBe(bigKotlin)
    expect(qa('[data-testid="mount-source-line-number"]')).toHaveLength(1500)

    const hugeKotlin = `val x = "${'a'.repeat(120)}"\n`.repeat(2200)
    await renderCode({ content: hugeKotlin, highlightRange: null, highlightLine: 1 })
    expect(q('[data-testid="mount-source-code"]')).toBeNull()
    expect(q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!.value).toBe(hugeKotlin)
  })
})
