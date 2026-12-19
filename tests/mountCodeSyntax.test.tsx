// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountInspector } from '../src/components/MountInspector'
import { useMountDrafts } from '../src/lib/mountDrafts'
import { resetMountInspectorScrollForTests, type MountInspectorTab } from '../src/lib/mountInspectorView'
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
    resetMountInspectorScrollForTests()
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

  it('preserves Kotlin syntax, D7->line 50->D3->D7, RC-60 Design props, scroll sync, drafts and file switch in unified Inspector', async () => {
    const longKotlin = [
      ...KOTLIN_SAMPLE.split('\n'),
      ...Array.from({ length: 42 }, (_, i) => `  val row${i + 19} = "line-${i + 19}-${'z'.repeat(80)}" // r${i + 19}`),
    ].join('\n')
    const d7Node: MountNode = {
      ...makeNode('DailyCheckin.D7'),
      props: {
        fill: {
          kind: 'text',
          group: 'visual',
          label: 'Fill',
          value: 'Unavailable (LinearGradient)',
          editable: false,
          unavailable: true,
        },
      },
      stack: [
        {
          id: 'm1',
          catalogId: 'padding',
          name: 'padding',
          category: 'standard',
          args: { all: '12.dp' },
          enabled: true,
          editable: false,
        },
        {
          id: 'm2',
          catalogId: 'background',
          name: 'background',
          category: 'standard',
          args: { color: '#FFF' },
          enabled: true,
          editable: false,
        },
      ],
    }
    const d3Node = makeNode('DailyCheckin.D3')
    useStore.setState({
      mountFrames: {
        f1: {
          ...emptyMountState('https://x.test'),
          ready: true,
          revision: 1,
          nodes: [d3Node, d7Node],
          selectedId: d7Node.id,
          selectedNode: d7Node,
        },
      },
    })

    let currentTab: MountInspectorTab = 'design'
    let currentNodeId = d7Node.id
    const rerender = async () => {
      await act(async () =>
        root.render(
          <TooltipProvider>
            <MountInspector
              frameId="f1"
              nodeId={currentNodeId}
              onClose={() => {}}
              tab={currentTab}
              onTabChange={(next) => {
                currentTab = next
              }}
            />
          </TooltipProvider>,
        ),
      )
    }

    await rerender()
    /* RC-60 Design tab: unavailable prop + numbered read-only modifier stack remain intact */
    expect(q('[data-testid="mount-prop-fill"]')?.getAttribute('data-unavailable')).toBe('true')
    expect(q('[data-testid="mount-stack-item-m1"]')?.textContent).toContain('1.')
    expect(q('[data-testid="mount-stack-item-m2"]')?.textContent).toContain('2.')

    /* Switch to Code tab with Kotlin source & RC-59 range on D7 */
    currentTab = 'code'
    await rerender()
    await act(async () =>
      applyMountMessage(
        'f1',
        reply({
          content: longKotlin,
          readOnly: false,
          nodeId: d7Node.id,
          highlightLine: 4,
          highlightRange: { startLine: 4, startColumn: 1, endLine: 17, endColumn: 1 },
        }),
      ),
    )
    expect(q('[data-testid="mount-source-code"]')?.getAttribute('data-highlighted')).toBe('kotlin')
    expect(q('[data-testid="mount-source-highlight"]')?.getAttribute('data-start')).toBe('4')
    expect(q('[data-testid="mount-source-highlight"]')?.getAttribute('data-end')).toBe('17')

    /* RC-59 caret sequence: D7 -> line 50 -> D3 -> D7 restores D7's owning range, not line 50 */
    const area1 = q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    const line50Offset = longKotlin.indexOf('val row50')
    await act(async () => {
      area1.selectionStart = line50Offset
      area1.selectionEnd = line50Offset
      area1.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(q('[data-testid="mount-source-highlight"]')?.getAttribute('data-start')).toBe('50')
    expect(q('[data-testid="mount-source-highlight"]')?.getAttribute('data-end')).toBe('50')

    currentNodeId = d3Node.id
    useStore.getState().patchMountFrame('f1', { selectedId: d3Node.id, selectedNode: d3Node })
    await rerender()
    await act(async () =>
      applyMountMessage(
        'f1',
        reply({
          content: longKotlin,
          readOnly: false,
          nodeId: d3Node.id,
          highlightLine: 25,
          highlightRange: { startLine: 25, startColumn: 1, endLine: 31, endColumn: 1 },
        }),
      ),
    )
    expect(q('[data-testid="mount-source-highlight"]')?.getAttribute('data-start')).toBe('25')
    expect(q('[data-testid="mount-source-highlight"]')?.getAttribute('data-end')).toBe('31')

    currentNodeId = d7Node.id
    useStore.getState().patchMountFrame('f1', { selectedId: d7Node.id, selectedNode: d7Node })
    await rerender()
    await act(async () =>
      applyMountMessage(
        'f1',
        reply({
          content: longKotlin,
          readOnly: false,
          nodeId: d7Node.id,
          highlightLine: 4,
          highlightRange: { startLine: 4, startColumn: 1, endLine: 17, endColumn: 1 },
        }),
      ),
    )
    expect(q('[data-testid="mount-source-highlight"]')?.getAttribute('data-start')).toBe('4')
    expect(q('[data-testid="mount-source-highlight"]')?.getAttribute('data-end')).toBe('17')

    /* RC-62 unified Inspector: scroll + unsent Kotlin draft survive Code -> Design -> Code with synced backdrop */
    const draftText = `// unified-draft\n${longKotlin}`
    await act(async () => useMountDrafts.getState().setSourceDraft('f1', 'DailyCheckinClean.kt', draftText))
    const area2 = q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    await act(async () => {
      area2.scrollTop = 96
      area2.scrollLeft = 120
      area2.dispatchEvent(new Event('scroll'))
    })
    currentTab = 'design'
    await rerender()
    expect(q('[data-testid="mount-source-editor"]')).toBeNull()
    expect(q('[data-testid="mount-tab-code-dirty"]')).not.toBeNull()

    currentTab = 'code'
    await rerender()
    const restoredArea = q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    const restoredCode = q<HTMLElement>('[data-testid="mount-source-code"]')!
    const restoredGutter = q<HTMLElement>('[data-testid="mount-source-gutter"] > div')!
    expect(restoredArea.value).toBe(draftText)
    expect(restoredCode.getAttribute('data-highlighted')).toBe('kotlin')
    expect(restoredCode.textContent).toBe(draftText)
    expect(restoredArea.scrollTop).toBe(96)
    expect(restoredArea.scrollLeft).toBe(120)
    expect(restoredCode.style.transform).toBe('translate(-120px, -96px)')
    expect(restoredGutter.style.transform).toBe('translateY(-96px)')

    /* File change clears stale scroll and updates highlighting cleanly */
    await act(async () =>
      applyMountMessage(
        'f1',
        reply({
          filePath: 'SecondScreen.kt',
          content: 'package demo.second\n@Composable\nfun SecondScreen() = Unit\n',
          sha256: 'sha-k2',
          readOnly: true,
          nodeId: d7Node.id,
          highlightLine: 2,
          highlightRange: { startLine: 2, startColumn: 1, endLine: 3, endColumn: 1 },
        }),
      ),
    )
    expect(q('[data-testid="mount-source-path"]')?.textContent).toBe('SecondScreen.kt:2–3')
    expect(q('[data-testid="mount-source-code"]')?.textContent).toContain('fun SecondScreen()')
    expect(q<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!.scrollTop).toBe(0)
  })
})
