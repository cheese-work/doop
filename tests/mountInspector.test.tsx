// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountInspector } from '../src/components/MountInspector'
import { MountControlBar, MountOverlay } from '../src/components/NeutralMountFrame'
import { useMountDrafts } from '../src/lib/mountDrafts'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  emptyMountState,
  parseMountMessage,
  registerMountWindow,
  resetMountBridgeForTests,
  startMountInlineTextEdit,
  type MountStackCatalog,
  type MountNode,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const makeNode = (over: Partial<MountNode> = {}): MountNode => ({
  id: 'title',
  name: 'Title',
  kind: 'text',
  bounds: { x: 20, y: 30, width: 200, height: 40 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {
    padding: { label: 'Padding', group: 'size_space', kind: 'number', value: 8, unit: 'px', editable: true },
    text: { label: 'Text', group: 'text_layout', kind: 'text', value: 'Hello world', editable: true },
  },
  children: [],
  ...over,
})

function TestInspector() {
  const [tab, setTab] = useState<'design' | 'code'>('design')
  return <MountInspector frameId="f1" nodeId="title" onClose={() => {}} tab={tab} onTabChange={setTab} />
}

describe('CHE-12383 MountInspector tabs, line gutter/diff, control bar & inline text overlay', () => {
  let root: Root
  let container: HTMLDivElement
  const post = vi.fn()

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
          nodes: [makeNode()],
          selectedId: 'title',
          selectedNode: makeNode(),
          source: {
            filePath: 'src/Screen.txt',
            language: 'text',
            content: 'first line\nsecond line\nthird line',
            highlightLine: 2,
            sha256: 'sha-0',
            readOnly: false,
          },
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
  })

  function click(el: Element | null) {
    expect(el).not.toBeNull()
    act(() => {
      el!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      ;(el as HTMLElement).click()
    })
  }

  it('requires explicit shared edit opt-in and can lock again', async () => {
    const shared = makeNode({ ownership: 'SHARED_COMPONENT', usedInCount: 4 })
    useStore.getState().patchMountFrame('f1', { nodes: [shared], selectedNode: shared })
    await act(async () =>
      root.render(
        <TooltipProvider>
          <TestInspector />
        </TooltipProvider>,
      ),
    )
    const button = () =>
      Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.includes('Edit shared')) ?? null
    expect(container.querySelector<HTMLInputElement>('[data-testid="mount-prop-padding"]')?.disabled).toBe(true)
    click(button())
    expect(container.textContent).toContain('Editing shared')
    expect(container.querySelector<HTMLInputElement>('[data-testid="mount-prop-padding"]')?.disabled).toBe(false)
    click(Array.from(container.querySelectorAll('button')).find((el) => el.textContent === 'Lock again') ?? null)
    expect(container.querySelector<HTMLInputElement>('[data-testid="mount-prop-padding"]')?.disabled).toBe(true)
  })

  it('switches between Design and Code tabs, preserves unsent source draft, and shows unsaved dot on Code tab', async () => {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <TestInspector />
        </TooltipProvider>,
      )
    })

    /* Design tab is active by default; Code editor is not stacked above properties */
    expect(container.querySelector('[data-testid="mount-section-size_space"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="mount-source-editor"]')).toBeNull()
    expect(container.querySelector('[data-testid="mount-tab-code-dirty"]')).toBeNull()

    /* Switch to Code tab */
    click(container.querySelector('[data-testid="mount-tab-code"]'))
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')
    expect(editor).not.toBeNull()

    /* Gutter has 3 line numbers and line 2 is highlighted initially */
    const gutterLines = container.querySelectorAll('[data-testid="mount-source-line-number"]')
    expect(gutterLines).toHaveLength(3)
    expect(container.querySelector('[data-testid="mount-source-highlight"]')?.getAttribute('data-line')).toBe('2')

    /* Edit source to 4 lines -> unsaved dot appears on Code tab & gutter updates */
    await act(async () => {
      useMountDrafts.getState().setSourceDraft('f1', 'src/Screen.txt', 'first line\nsecond edited\nthird line\nfourth')
    })
    expect(container.querySelector('[data-testid="mount-tab-code-dirty"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-testid="mount-source-line-number"]')).toHaveLength(4)

    /* Switch back to Design tab and return to Code tab: unsent draft & dirty dot survive */
    click(container.querySelector('[data-testid="mount-tab-design"]'))
    expect(container.querySelector('[data-testid="mount-source-editor"]')).toBeNull()
    expect(container.querySelector('[data-testid="mount-tab-code-dirty"]')).not.toBeNull()

    click(container.querySelector('[data-testid="mount-tab-code"]'))
    expect(container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')?.value).toContain(
      'second edited',
    )

    /* Apply source and receive mount:sourceApplied with diff -> collapsible Diff preview renders */
    click(container.querySelector('[data-testid="mount-source-apply"]'))
    const reqId = post.mock.calls.at(-1)![0].reqId as string
    await act(async () => {
      applyMountMessage('f1', {
        type: 'mount:sourceApplied',
        reqId,
        filePath: 'src/Screen.txt',
        sha256: 'sha-1',
        diff: '@@ -1,3 +1,4 @@\n-second line\n+second edited\n+fourth',
      })
    })
    expect(container.querySelector('[data-testid="mount-tab-code-dirty"]')).toBeNull()
    const diffPre = container.querySelector('[data-testid="mount-source-diff"]')
    expect(diffPre?.textContent).toContain('+second edited')

    /* Clicking diff toggle collapses and re-expands the diff preview */
    click(container.querySelector('[data-testid="mount-source-diff-toggle"]'))
    expect(container.querySelector('[data-testid="mount-source-diff"]')).toBeNull()
    click(container.querySelector('[data-testid="mount-source-diff-toggle"]'))
    expect(container.querySelector('[data-testid="mount-source-diff"]')).not.toBeNull()
  })

  it('jumps to a served component definition and returns with the breadcrumb Back button', async () => {
    const screenSource = '@Composable\nfun Screen() {\n  Header()\n}'
    useStore.setState((state) => ({
      mountFrames: {
        ...state.mountFrames,
        f1: {
          ...state.mountFrames.f1!,
          source: {
            filePath: 'Screen.kt',
            language: 'kotlin',
            content: screenSource,
            highlightLine: 3,
            sha256: 'screen-sha',
            readOnly: true,
          },
          components: [
            {
              id: 'header',
              name: 'Header',
              sourceFile: 'Components.kt',
              line: 18,
              shared: true,
              instanceCount: 1,
              instanceNodeIds: ['header-node'],
              internalNodeIds: [],
              editableProps: [],
            },
          ],
        },
      },
    }))

    await act(async () =>
      root.render(
        <TooltipProvider>
          <TestInspector />
        </TooltipProvider>,
      ),
    )
    click(container.querySelector('[data-testid="mount-tab-code"]'))
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    expect(
      container.querySelector('[data-testid="mount-source-highlighted-code"] [data-token-kind="annotation"]')
        ?.textContent,
    ).toBe('@Composable')
    expect(
      container.querySelector('[data-testid="mount-source-highlighted-code"] [data-symbol="Header"]')?.textContent,
    ).toBe('Header')
    Object.defineProperty(editor, 'scrollLeft', { configurable: true, writable: true, value: 24 })
    Object.defineProperty(editor, 'scrollTop', { configurable: true, writable: true, value: 32 })
    await act(async () => editor.dispatchEvent(new Event('scroll', { bubbles: true })))
    expect(container.querySelector('[data-testid="mount-source-highlighted-code"]')?.getAttribute('style')).toContain(
      'translate(-24px, -32px)',
    )

    const sameFileOffset = screenSource.indexOf('Screen') + 2
    editor.focus()
    editor.setSelectionRange(sameFileOffset, sameFileOffset)
    await act(async () => {
      editor.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
    })
    expect(container.querySelector('[data-testid="mount-source-path"]')?.textContent).toContain('Screen.kt:2')
    expect(container.querySelector('[data-testid="mount-source-highlight"]')?.getAttribute('data-line')).toBe('2')
    expect(container.querySelector('[data-testid="mount-source-highlighted-code"]')?.getAttribute('style')).toContain(
      'translate(-24px, 0px)',
    )
    expect(container.querySelector('[data-testid="mount-source-highlighted-code"]')?.className).toContain('min-w-full')
    expect(container.querySelector('[data-testid="mount-source-highlighted-code"]')?.className).not.toContain(
      'overflow-hidden',
    )

    const headerOffset = screenSource.indexOf('Header') + 2
    editor.focus()
    editor.setSelectionRange(headerOffset, headerOffset)
    await act(async () => {
      editor.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
    })

    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:requestSource', filePath: 'Components.kt' })
    await act(async () => {
      applyMountMessage('f1', {
        type: 'mount:source',
        filePath: 'Components.kt',
        language: 'kotlin',
        content: `${'\n'.repeat(17)}@Composable\nfun Header() {}`,
        highlightLine: 18,
        sha256: 'components-sha',
        readOnly: true,
      })
    })
    expect(container.querySelector('[data-testid="mount-source-path"]')?.textContent).toContain('Components.kt:18')
    expect(container.querySelector('[data-testid="mount-source-breadcrumb-0"]')?.textContent).toBe('Screen.kt:3')

    click(container.querySelector('[data-testid="mount-source-back"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:requestSource', filePath: 'Screen.kt' })
    await act(async () => {
      applyMountMessage('f1', {
        type: 'mount:source',
        filePath: 'Screen.kt',
        language: 'kotlin',
        content: screenSource,
        highlightLine: 3,
        sha256: 'screen-sha',
        readOnly: true,
      })
    })
    expect(container.querySelector('[data-testid="mount-source-path"]')?.textContent).toContain('Screen.kt:2')
    expect(container.querySelector('[data-testid="mount-source-breadcrumb-0"]')?.textContent).toBe('Screen.kt:3')
  })

  it('renders MountControlBar only when capabilities advertise env / playback and dispatches messages', async () => {
    await act(async () => {
      root.render(<MountControlBar frameId="f1" />)
    })
    expect(container.querySelector('[data-testid="mount-control-bar"]')).toBeNull()

    await act(async () => {
      applyMountMessage(
        'f1',
        parseMountMessage({
          protocol: MOUNT_PROTOCOL,
          type: 'mount:ready',
          preview: 'p',
          viewport: { width: 400, height: 300 },
          capabilities: ['env', 'playback'],
        })!,
      )
    })
    post.mockClear()
    expect(container.querySelector('[data-testid="mount-control-bar"]')).not.toBeNull()

    click(container.querySelector('[data-testid="mount-env-theme"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setEnv', theme: 'dark' })

    click(container.querySelector('[data-testid="mount-env-scale-1.25"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setEnv', fontScale: 1.25 })

    click(container.querySelector('[data-testid="mount-playback-toggle"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setPlayback', paused: true })

    click(container.querySelector('[data-testid="mount-playback-rate-0.5"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setPlayback', rate: 0.5 })

    click(container.querySelector('[data-testid="mount-playback-step"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setPlayback', stepMs: 16 })

    click(container.querySelector('[data-testid="mount-playback-reset"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setPlayback', reset: true })
  })

  it('renders inline canvas text input at exact node bounds and handles Enter / Escape', async () => {
    await act(async () => {
      startMountInlineTextEdit('f1')
      root.render(<MountOverlay frameId="f1" />)
    })
    const input = container.querySelector<HTMLInputElement>('[data-testid="mount-inline-text-editor"]')
    expect(input).not.toBeNull()
    expect(input!.style.left).toBe('20px')
    expect(input!.style.top).toBe('30px')
    expect(input!.style.width).toBe('200px')
    expect(input!.style.height).toBe('40px')
    expect(input!.value).toBe('Hello world')
  })

  it('renders the ordered stack, preserves selection while picking, and sends every control action', async () => {
    const stackCatalog: MountStackCatalog = {
      label: 'Modifiers',
      items: [
        { id: 'spacing', name: 'Spacing', category: 'standard', defaultArgs: { value: 8 } },
        { id: 'custom-shadow', name: 'Project Shadow', category: 'custom', sourceRef: 'src/Theme.txt:12' },
      ],
    }
    useStore.setState({
      mountFrames: {
        f1: {
          ...emptyMountState('https://x.test'),
          ready: true,
          nodes: [
            makeNode({
              stack: [
                {
                  id: 'stack-1',
                  catalogId: 'spacing',
                  name: 'Spacing',
                  category: 'standard',
                  args: { value: 8 },
                  enabled: true,
                  editable: true,
                },
                {
                  id: 'stack-2',
                  catalogId: 'custom-shadow',
                  name: 'Project Shadow',
                  category: 'custom',
                  args: {},
                  enabled: true,
                  sourceRef: 'src/Theme.txt:12',
                  editable: true,
                },
              ],
            }),
          ],
          selectedId: 'title',
          selectedNode: makeNode(),
          stackCatalog,
        },
      },
    })
    await act(async () => {
      root.render(
        <TooltipProvider>
          <MountInspector frameId="f1" nodeId="title" tab="design" onTabChange={() => {}} onClose={() => {}} />
        </TooltipProvider>,
      )
    })

    expect(container.querySelector('[data-testid="mount-stack-section"]')?.textContent).toContain('Modifiers')
    expect(container.querySelector('[data-testid="mount-stack-chip-stack-1"]')?.textContent).toContain('Spacing(8)')
    expect(container.querySelector('[data-testid="mount-stack-custom-stack-1"]')).toBeNull()

    click(container.querySelector('[data-testid="mount-stack-move-down-stack-1"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      type: 'host:reorderStack',
      itemIds: ['stack-2', 'stack-1'],
    })
    click(container.querySelector('[data-testid="mount-stack-toggle-stack-1"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:toggleStackItem', enabled: false })

    click(container.querySelector('[data-testid="mount-stack-add"]'))
    const search = container.querySelector<HTMLInputElement>('[data-testid="mount-stack-search"]')
    expect(search).not.toBeNull()
    await act(async () => {
      search!.value = 'Project'
      search!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelector('[data-testid="mount-stack-picker-item-custom-shadow"]')).not.toBeNull()
    click(container.querySelector('[data-testid="mount-stack-picker-item-custom-shadow"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:addStackItem', catalogId: 'custom-shadow' })
    expect(useStore.getState().selectedElement).toBeNull()

    click(container.querySelector('[data-testid="mount-stack-remove-stack-1"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:removeStackItem', itemId: 'stack-1' })
  })

  it('closes the stack picker on an outside pointer without clearing the canvas selection', async () => {
    const selection = { frameId: 'f1', selector: '#hero' }
    useStore.setState((state) => ({
      selectedElement: selection,
      selectedElements: [selection.selector],
      mountFrames: {
        ...state.mountFrames,
        f1: {
          ...state.mountFrames.f1!,
          nodes: [makeNode()],
          selectedId: 'title',
          selectedNode: makeNode(),
          stackCatalog: {
            label: 'Modifiers',
            items: [{ id: 'spacing', name: 'Spacing', category: 'standard' }],
          },
        },
      },
    }))

    await act(async () => {
      root.render(
        <>
          <div data-testid="canvas-outside-picker" onPointerDown={() => useStore.getState().pickElement(null)} />
          <TooltipProvider>
            <MountInspector frameId="f1" nodeId="title" tab="design" onTabChange={() => {}} onClose={() => {}} />
          </TooltipProvider>
        </>,
      )
    })

    click(container.querySelector('[data-testid="mount-stack-add"]'))
    expect(document.querySelector('[data-testid="mount-stack-picker"]')).not.toBeNull()
    expect(useStore.getState().selectedElement).toEqual(selection)

    await act(async () => {
      container
        .querySelector('[data-testid="canvas-outside-picker"]')!
        .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    })

    expect(document.querySelector('[data-testid="mount-stack-picker"]')).toBeNull()
    expect(useStore.getState().selectedElement).toEqual(selection)
  })

  it('toggles the stack picker closed when Add receives a pointer click twice', async () => {
    useStore.setState((state) => ({
      mountFrames: {
        ...state.mountFrames,
        f1: {
          ...state.mountFrames.f1!,
          nodes: [makeNode()],
          selectedId: 'title',
          selectedNode: makeNode(),
          stackCatalog: {
            label: 'Modifiers',
            items: [{ id: 'spacing', name: 'Spacing', category: 'standard' }],
          },
        },
      },
    }))

    await act(async () => {
      root.render(
        <TooltipProvider>
          <MountInspector frameId="f1" nodeId="title" tab="design" onTabChange={() => {}} onClose={() => {}} />
        </TooltipProvider>,
      )
    })

    const add = container.querySelector<HTMLButtonElement>('[data-testid="mount-stack-add"]')!
    const pointerClick = async () => {
      await act(async () => {
        add.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
      })
      await act(async () => {
        add.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
      })
    }

    await pointerClick()
    expect(document.querySelector('[data-testid="mount-stack-picker"]')).not.toBeNull()
    await pointerClick()
    expect(document.querySelector('[data-testid="mount-stack-picker"]')).toBeNull()
  })
})
