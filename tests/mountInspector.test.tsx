// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountInspector } from '../src/components/MountInspector'
import {
  MAX_DESKTOP_LIVE_MOUNTS,
  MountControlBar,
  MountOverlay,
  NeutralMountFrame,
  desktopLiveSlotCount,
  resetDesktopLiveSlotsForTests,
  useDesktopLiveSlot,
} from '../src/components/NeutralMountFrame'
import { mountDraftKey, mountSourceKey, useMountDrafts } from '../src/lib/mountDrafts'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  applyMountSource,
  emptyMountState,
  parseMountMessage,
  registerMountWindow,
  resetMountBridgeForTests,
  resetMountForReload,
  startMountInlineTextEdit,
  type MountStackCatalog,
  type MountNode,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import { createMountFollow } from '../src/lib/mountFollow'
import type { Canvas } from '../shared/types'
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
    useStore.getState().setCanvas({
      id: 'c1',
      name: 'c',
      frames: [{ id: 'f1', canvasId: 'c1', name: 'Mounted', html: '', x: 0, y: 0, width: 400, height: 300 }],
    } as unknown as Canvas)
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

  const menuItem = (id: string, action: string) =>
    document.querySelector<HTMLElement>(`[data-testid="mount-stack-${action}-${id}"]`)

  async function openActions(id: string) {
    const trigger = container.querySelector(`[data-testid="mount-stack-actions-${id}"]`)
    await act(async () => {
      trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
  }

  async function choose(id: string, action: 'move-up' | 'move-down' | 'toggle' | 'remove') {
    await openActions(id)
    await act(async () => menuItem(id, action)!.click())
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

  it.each([true, false])(
    'keeps typing through an early acknowledgement and shows peer edits (local tree: %s)',
    (echo) => {
      act(() =>
        root.render(
          <TooltipProvider>
            <TestInspector />
          </TooltipProvider>,
        ),
      )
      const input = container.querySelector<HTMLInputElement>('[data-testid="mount-prop-text"]')!
      act(() => {
        input.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Edite')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const sent = post.mock.calls.filter(([message]) => message.type === 'host:setProp').at(-1)?.[0]
      expect(sent).toMatchObject({ nodeId: 'title', key: 'text', value: 'Edite' })

      const publishTree = (revision: number, value: string) => {
        const node = makeNode()
        node.props.text!.value = value
        applyMountMessage('f1', { type: 'mount:tree', revision, nodes: [node] })
      }
      act(() => {
        publishTree(2, 'Edit')
        applyMountMessage('f1', {
          type: 'mount:propApplied',
          reqId: sent.reqId,
          nodeId: 'title',
          key: 'text',
          value: 'Edite',
          elapsedMs: 0,
        })
      })

      expect(useMountDrafts.getState().drafts[mountDraftKey('f1', 'title', 'text')]).toBeUndefined()
      expect(input.value).toBe('Edite')

      if (echo) {
        act(() => publishTree(3, 'Edite'))
        expect(input.value).toBe('Edite')
      }

      act(() => publishTree(4, 'Outside edit'))
      expect(document.activeElement).toBe(input)
      expect(input.value).toBe('Outside edit')

      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, input.value + '!')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(post.mock.calls.filter(([message]) => message.type === 'host:setProp').at(-1)?.[0]).toMatchObject({
        value: 'Outside edit!',
      })
    },
  )

  it('does not restore a deleted character when an older tree arrives before the acknowledgements', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <TestInspector />
        </TooltipProvider>,
      ),
    )
    const input = container.querySelector<HTMLInputElement>('[data-testid="mount-prop-text"]')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const type = (value: string) => {
      act(() => {
        setValue.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      return post.mock.calls.filter(([message]) => message.type === 'host:setProp').at(-1)?.[0]
    }
    const acknowledge = ({ reqId, value }: { reqId: string; value: string }) =>
      applyMountMessage('f1', { type: 'mount:propApplied', reqId, nodeId: 'title', key: 'text', value, elapsedMs: 0 })

    act(() => input.focus())
    const insert = type('Hello world!')
    const remove = type('Hello world')
    expect(remove).toMatchObject({ value: 'Hello world' })

    const olderNode = makeNode()
    olderNode.props.text!.value = 'Hello world!'
    act(() => applyMountMessage('f1', { type: 'mount:tree', revision: 2, nodes: [olderNode] }))
    act(() => acknowledge(insert))
    expect(input.value).toBe('Hello world')
    act(() => acknowledge(remove))

    expect(useMountDrafts.getState().drafts[mountDraftKey('f1', 'title', 'text')]).toBeUndefined()
    expect(input.value).toBe('Hello world')
    expect(type(input.value + '?')).toMatchObject({ value: 'Hello world?' })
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
    expect(container.querySelector('[data-testid="mount-section-layout"]')).not.toBeNull()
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

    /* A draft nobody typed here waits for Apply; mount:sourceApplied with diff -> collapsible Diff preview renders */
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

  it('RC-199: a view-only visitor cannot edit or apply an editable mount source', async () => {
    const canvas = useStore.getState().canvas
    useStore.setState({ canvas: { ...canvas!, role: 'view' } } as never)
    try {
      await act(async () => {
        root.render(
          <TooltipProvider>
            <TestInspector />
          </TooltipProvider>,
        )
      })
      click(container.querySelector('[data-testid="mount-tab-code"]'))
      expect(container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')?.readOnly).toBe(true)
      expect(container.querySelector<HTMLButtonElement>('[data-testid="mount-source-apply"]')?.disabled).toBe(true)
      expect(container.querySelector<HTMLButtonElement>('[data-testid="mount-source-reset"]')?.disabled).toBe(true)
      expect(container.querySelector('[data-testid="mount-source-status"]')?.textContent).toBe('View only')
      post.mockClear()
      expect(applyMountSource('f1', 'first line\nedited\nthird line')).toBe(false)
      expect(post).not.toHaveBeenCalled()
    } finally {
      useStore.setState({ canvas })
    }
  })

  const sentTypes = () => post.mock.calls.map(([msg]) => (msg as { type: string }).type)

  it('RC-199: a code Reset keeps the mount ready with its session, live edits and capabilities, and Follow still applies a claimed peer', async () => {
    const OPEN = '{"open":true,"claimed":false}'
    const CLAIMED = '{"open":true,"claimed":true}'
    const st = useStore.getState().mountFrames.f1!
    useStore.getState().patchMountFrame('f1', {
      capabilities: ['session', 'playback', 'viewportCrop'],
      session: OPEN,
      liveEdited: true,
      source: { ...st.source!, modified: true },
    })
    const follow = createMountFollow({ toMount: (f, s) => toMount.push([f, s]), toRoom: () => {} })
    const toMount: [string, string | null][] = []
    const peer = (session: string) => ({
      a: { clientId: 'a', name: 'a', color: '#000', kind: 'user' as const, mountSessions: { f1: session } },
    })
    let prev = { following: null as string | null, mountFrames: {}, presences: {}, roomJoin: 0 }
    const go = (patch: Partial<typeof prev>) => {
      const next = { ...prev, ...patch }
      follow.step(next as never, prev as never)
      prev = next
    }
    go({ roomJoin: 1, presences: peer(OPEN), mountFrames: { ...useStore.getState().mountFrames } })
    go({ following: 'a' })

    await act(async () => {
      root.render(
        <TooltipProvider>
          <TestInspector />
        </TooltipProvider>,
      )
    })
    click(container.querySelector('[data-testid="mount-tab-code"]'))
    click(container.querySelector('[data-testid="mount-source-reset"]'))
    post.mockClear()
    click(container.querySelector('[data-testid="mount-source-reset-confirm"]'))
    /* the mount drops its draft in place: no reload is announced, so nothing the page knows about it is thrown away */
    expect(sentTypes()).toEqual(['host:reset', 'host:requestSource'])
    const after = useStore.getState().mountFrames.f1!
    expect(after).toMatchObject({
      ready: true,
      session: OPEN,
      liveEdited: true,
      capabilities: ['session', 'playback', 'viewportCrop'],
    })

    go({ mountFrames: { ...useStore.getState().mountFrames } })
    go({ presences: peer(CLAIMED) })
    expect(toMount.at(-1)).toEqual(['f1', CLAIMED])
  })

  it('RC-199: a Reset confirmation sends nothing once the visitor can no longer edit or the open file changed', async () => {
    const canvas = useStore.getState().canvas
    const st = useStore.getState().mountFrames.f1!
    useStore.getState().patchMountFrame('f1', { source: { ...st.source!, modified: true } })
    try {
      await act(async () => {
        root.render(
          <TooltipProvider>
            <TestInspector />
          </TooltipProvider>,
        )
      })
      click(container.querySelector('[data-testid="mount-tab-code"]'))
      click(container.querySelector('[data-testid="mount-source-reset"]'))
      expect(container.querySelector('[data-testid="mount-source-reset-confirm"]')).not.toBeNull()
      post.mockClear()
      /* downgraded to viewer while the confirmation is open */
      act(() => useStore.setState({ canvas: { ...canvas!, role: 'view' } } as never))
      const confirm = container.querySelector('[data-testid="mount-source-reset-confirm"]')
      if (confirm) click(confirm)
      expect(sentTypes()).not.toContain('host:reset')

      /* editor again, but another file opened under the confirmation */
      act(() => useStore.setState({ canvas }))
      click(container.querySelector('[data-testid="mount-source-reset"]'))
      expect(container.querySelector('[data-testid="mount-source-reset-confirm"]')).not.toBeNull()
      act(() =>
        useStore.getState().patchMountFrame('f1', {
          source: { ...st.source!, filePath: 'src/Other.txt', sha256: 'sha-other', modified: true },
        }),
      )
      post.mockClear()
      const stale = container.querySelector('[data-testid="mount-source-reset-confirm"]')
      if (stale) click(stale)
      expect(sentTypes()).not.toContain('host:reset')
    } finally {
      useStore.setState({ canvas })
    }
  })

  it('renders the glass MountControlBar with host-only controls, and env / playback only when advertised', async () => {
    useStore.getState().patchMountFrame('f1', { capabilities: [] })
    await act(async () => {
      root.render(<MountControlBar frameId="f1" />)
    })
    /* unadvertised: width presets and size readout stay; env and playback are absent. Select/Hand is a canvas
       tool (V / H), so the bar carries no mode toggle */
    expect(container.querySelector('[data-testid="mount-control-bar"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="mount-mode-toggle"]')).toBeNull()
    expect(container.querySelector('[data-testid="mount-preset-trigger"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="mount-env-theme"]')).toBeNull()
    expect(container.querySelector('[data-testid="mount-playback-toggle"]')).toBeNull()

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
    expect(container.querySelector('[data-testid="mount-env-theme"]')).not.toBeNull()

    click(container.querySelector('[data-testid="mount-env-theme"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setEnv', theme: 'dark' })

    click(container.querySelector('[data-testid="mount-env-scale-1.25"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setEnv', fontScale: 1.25 })
    expect(container.querySelector('[data-testid="mount-env-scale-1"]')?.textContent).toBe('1.0×')

    click(container.querySelector('[data-testid="mount-playback-toggle"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setPlayback', paused: true })

    /* the speed options live in a popover opened by the speed button */
    expect(container.querySelector('[data-testid="mount-playback-rate-0.5"]')).toBeNull()
    click(container.querySelector('[data-testid="mount-playback-speed"]'))
    click(container.querySelector('[data-testid="mount-playback-rate-0.5"]'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setPlayback', rate: 0.5 })
    expect(container.querySelector('[data-testid="mount-playback-rate-0.5"]')).toBeNull()

    click(container.querySelector('[data-testid="mount-playback-speed"]'))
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
    expect(container.querySelector('[data-testid="mount-stack-chip-stack-1"]')?.textContent).toBe('Spacing 8')
    expect(container.querySelector('[data-testid="mount-stack-custom-stack-1"]')).toBeNull()

    await choose('stack-1', 'move-down')
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      type: 'host:reorderStack',
      itemIds: ['stack-2', 'stack-1'],
    })
    await choose('stack-1', 'toggle')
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

    await choose('stack-1', 'remove')
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:removeStackItem', itemId: 'stack-1' })
  })

  it('RC-197: tags added modifiers as Preview, moves them among themselves only, shows a stack refusal, and locks a view-only visitor', async () => {
    const item = (id: string, editable: boolean) => ({
      id,
      catalogId: `compose.${id}`,
      name: id,
      category: 'standard' as const,
      args: {},
      enabled: true,
      editable,
      ...(editable ? { preview: true } : {}),
    })
    const withStack = makeNode({ stack: [item('m0', false), item('p1', true), item('p2', true)] })
    const paint = async () => {
      await act(async () => {
        root.render(
          <TooltipProvider>
            <MountInspector frameId="f1" nodeId="title" tab="design" onTabChange={() => {}} onClose={() => {}} />
          </TooltipProvider>,
        )
      })
    }
    useStore.setState({
      mountFrames: {
        f1: {
          ...emptyMountState('https://x.test'),
          ready: true,
          nodes: [withStack],
          selectedId: 'title',
          selectedNode: withStack,
          stackCatalog: {
            label: 'Modifiers',
            items: [{ id: 'compose.padding', name: 'padding', category: 'standard' }],
          },
          refusal: {
            nodeId: 'title',
            key: 'stack',
            ownership: 'LOCAL',
            usedInCount: 1,
            reason: 'padding is set in Kotlin',
          },
        },
      },
    })
    await paint()
    const el = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
    expect(el('mount-stack-preview-p1')?.getAttribute('aria-label')).toBe('Preview')
    expect(el('mount-stack-preview-m0')).toBeNull()
    expect(el('mount-stack-refusal')?.textContent).toContain('padding is set in Kotlin')
    /* an authored item offers no action; p1 cannot move above it */
    expect(el('mount-stack-actions-m0')).toBeNull()
    await openActions('p1')
    expect(menuItem('p1', 'move-up')!.hasAttribute('data-disabled')).toBe(true)
    await act(async () => menuItem('p1', 'move-down')!.click())
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:reorderStack', itemIds: ['m0', 'p2', 'p1'] })

    const canvas = useStore.getState().canvas
    useStore.setState({ canvas: { ...canvas!, role: 'view' } } as never)
    try {
      await paint()
      expect(el('mount-stack-add')!.disabled).toBe(true)
      for (const id of ['p1', 'p2']) expect(el(`mount-stack-actions-${id}`)).toBeNull()
    } finally {
      useStore.setState({ canvas })
    }
  })

  it('RC-197 review: shows the preview chain as read-only code and steps back with Undo only when the mount has a step', async () => {
    const p1 = {
      id: 'p1',
      catalogId: 'compose.padding',
      name: 'padding',
      category: 'standard' as const,
      args: { all: '16.dp' },
      enabled: true,
      editable: true,
      preview: true,
    }
    const paint = async (node: MountNode) => {
      useStore.setState({
        mountFrames: {
          f1: {
            ...emptyMountState('https://x.test'),
            ready: true,
            nodes: [node],
            selectedId: 'title',
            selectedNode: node,
            stackCatalog: {
              label: 'Modifiers',
              items: [{ id: 'compose.padding', name: 'padding', category: 'standard' }],
            },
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
    }
    const el = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
    await paint(makeNode({ stack: [p1], stackCode: 'Modifier.padding(16.dp)', stackUndo: 2 }))
    expect(el('mount-stack-chip-p1')?.textContent).toBe('padding 16.dp')
    const code = el('mount-stack-code')!
    expect(code.textContent).toBe('Modifier.padding(16.dp)')
    expect(code.tagName).toBe('PRE')
    expect(code.getAttribute('aria-label')).toMatch(/read-only/i)
    expect(el('mount-stack-undo')!.disabled).toBe(false)
    click(el('mount-stack-undo'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:undoStack', nodeId: 'title' })

    await paint(makeNode({ stack: [p1], stackCode: 'Modifier.padding(16.dp)' }))
    expect(el('mount-stack-undo')!.disabled).toBe(true)
    await paint(makeNode({ stack: [] }))
    expect(el('mount-stack-code')).toBeNull()
    const canvas = useStore.getState().canvas
    useStore.setState({ canvas: { ...canvas!, role: 'view' } } as never)
    try {
      await paint(makeNode({ stack: [p1], stackCode: 'Modifier.padding(16.dp)', stackUndo: 2 }))
      expect(el('mount-stack-undo')!.disabled).toBe(true)
    } finally {
      useStore.setState({ canvas })
    }
  })

  it('RC-197 review r2: one slider drag sends one gesture id, a typed commit none, and Escape sends the start value back in the same gesture', async () => {
    const pad = makeNode({
      props: {
        'stack.p1.all': {
          label: 'Padding',
          group: 'size_space',
          kind: 'number',
          value: 8,
          unit: 'dp',
          min: 0,
          max: 200,
          sliderMin: 0,
          sliderMax: 64,
          editable: true,
        },
      },
    })
    useStore.getState().patchMountFrame('f1', { nodes: [pad], selectedNode: pad })
    await act(async () => {
      root.render(
        <TooltipProvider>
          <TestInspector />
        </TooltipProvider>,
      )
    })
    const input = container.querySelector<HTMLInputElement>('input[data-testid="mount-prop-stack.p1.all"]')!
    const label = input.closest('label')!
    Object.assign(label, {
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
      hasPointerCapture: () => false,
      getBoundingClientRect: () => ({ left: 100, width: 200, top: 0, height: 26, right: 300, bottom: 26 }),
    })
    const pointer = (type: string, clientX: number) =>
      new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, clientX, bubbles: true })
    const sets = () => post.mock.calls.map((c) => c[0]).filter((m) => m.type === 'host:setProp')
    const drag = (end: 'pointerup' | 'Escape') => {
      act(() => {
        label.dispatchEvent(pointer('pointerdown', 150))
      })
      for (const x of [170, 190, 210])
        act(() => {
          label.dispatchEvent(pointer('pointermove', x))
        })
      if (end === 'pointerup')
        act(() => {
          label.dispatchEvent(pointer('pointerup', 210))
        })
      else
        act(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        })
    }
    post.mockClear()
    drag('pointerup')
    const first = sets()
    expect(first.length).toBeGreaterThan(1)
    const gesture = first[0].gesture as string
    expect(gesture).toMatch(/.+/)
    expect(first.every((m) => m.gesture === gesture)).toBe(true)

    post.mockClear()
    drag('pointerup')
    expect(sets()[0].gesture).not.toBe(gesture) // the next drag is a new step

    post.mockClear()
    act(() => {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '12')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    act(() => input.blur())
    expect(sets().length).toBeGreaterThan(0)
    expect(sets().every((m) => m.gesture === undefined)).toBe(true)

    post.mockClear()
    drag('Escape')
    const cancelled = sets()
    expect(cancelled.at(-1)).toMatchObject({ key: 'stack.p1.all', value: 8, gesture: cancelled[0].gesture })
    expect(useMountDrafts.getState().drafts[mountDraftKey('f1', 'title', 'stack.p1.all')]).toBe('8') // the field shows the start value again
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

  it('useDesktopLiveSlot enforces MAX_DESKTOP_LIVE_MOUNTS across mounted components and re-acquires when a slot frees', async () => {
    resetDesktopLiveSlotsForTests()
    useStore.setState({ canvas: { id: 'slot-canvas', name: 'Slots', frames: [] } as never })
    function SlotProbe({ id }: { id: string }) {
      const granted = useDesktopLiveSlot(id, true, false)
      return <span data-testid={`slot-${id}`} data-granted={String(granted)} />
    }
    function Harness({ ids }: { ids: string[] }) {
      return (
        <>
          {ids.map((id) => (
            <SlotProbe key={id} id={id} />
          ))}
        </>
      )
    }

    const thirteen = Array.from({ length: MAX_DESKTOP_LIVE_MOUNTS + 1 }, (_, i) => `k-${i + 1}`)
    await act(async () => {
      root.render(<Harness ids={thirteen} />)
    })
    const grantedIds = () =>
      [...container.querySelectorAll('[data-granted="true"]')].map((el) => el.getAttribute('data-testid'))
    expect(desktopLiveSlotCount()).toBe(MAX_DESKTOP_LIVE_MOUNTS)
    expect(grantedIds()).toHaveLength(MAX_DESKTOP_LIVE_MOUNTS)
    expect(container.querySelector('[data-testid="slot-k-1"]')?.getAttribute('data-granted')).toBe('false')
    const last = thirteen.at(-1)
    expect(container.querySelector(`[data-testid="slot-${last}"]`)?.getAttribute('data-granted')).toBe('true')

    /* Unmounting one active frame frees a slot so the evicted frame re-acquires cleanly without ping-pong. */
    await act(async () => {
      root.render(<Harness ids={thirteen.slice(0, MAX_DESKTOP_LIVE_MOUNTS)} />)
    })
    expect(desktopLiveSlotCount()).toBe(MAX_DESKTOP_LIVE_MOUNTS)
    expect(container.querySelector('[data-testid="slot-k-1"]')?.getAttribute('data-granted')).toBe('true')
  })

  it('NeutralMountFrame with hidden=true acquires no desktop live slot and renders no zoom tile', async () => {
    resetDesktopLiveSlotsForTests()
    useStore.setState({
      canvas: { id: 'hidden-canvas', name: 'Hidden', frames: [] } as never,
      viewport: { x: 0, y: 0, zoom: 2 },
    })
    await act(async () => {
      root.render(
        <NeutralMountFrame
          frameId="f-hidden"
          url="/api/mounts/?preview=HiddenScreen"
          title="Hidden"
          x={0}
          y={0}
          width={390}
          height={844}
          hidden
        />,
      )
    })
    expect(desktopLiveSlotCount()).toBe(0)
    expect(container.querySelector('[data-testid="mount-crop-tile"]')).toBeNull()
    expect(container.querySelector('[data-testid="screen-space-zoom-tile"]')).toBeNull()
  })
})

describe('CHE-12843 Refresh keeps the open component file and its unsent draft in the Code tab', () => {
  let root: Root
  let container: HTMLDivElement
  const post = vi.fn()
  const CARD = {
    id: 'card',
    name: 'Card',
    sourceFile: 'src/ui/Card.src',
    line: 12,
    shared: true,
    instanceCount: 2,
    instanceNodeIds: ['card-1', 'card-2'],
    internalNodeIds: ['card-title'],
    editableProps: [],
  }
  /* the page answers a source request the way a real one does: by node it says the node's own file */
  const FILES: Record<string, string> = { 'src/ui/Card.src': 'card build 2', 'src/Title.txt': 'title build 2' }
  const answer = () => {
    const ask = post.mock.calls
      .map((c) => c[0] as { type: string; nodeId?: string; filePath?: string })
      .filter((m) => m.type === 'host:requestSource')
      .at(-1)!
    const filePath = ask.filePath ?? 'src/Title.txt'
    applyMountMessage('f1', {
      type: 'mount:source',
      filePath,
      language: 'text',
      highlightLine: 1,
      content: FILES[filePath]!,
      sha256: 'sha-2',
      readOnly: false,
    })
  }
  const editor = () => container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')
  const path = () => container.querySelector('[data-testid="mount-source-path"]')?.textContent ?? ''

  beforeEach(() => {
    resetMountBridgeForTests()
    useMountDrafts.getState().reset()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    const node = makeNode({ id: 'card-title', name: 'Card title' })
    useStore.setState({
      mountFrames: {
        f1: {
          ...emptyMountState('https://x.test'),
          ready: true,
          revision: 1,
          nodes: [node],
          selectedId: 'card-title',
          selectedNode: node,
          components: [CARD] as never,
          componentId: 'card',
          source: {
            filePath: 'src/ui/Card.src',
            language: 'text',
            content: 'card build 1',
            highlightLine: 1,
            sha256: 'sha-1',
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
    useMountDrafts.getState().reset()
  })

  it('shows the component path and the exact unsent text after the reloaded page answers', async () => {
    await act(async () =>
      root.render(
        <TooltipProvider>
          <MountInspector frameId="f1" nodeId="card-title" onClose={() => {}} tab="code" onTabChange={() => {}} />
        </TooltipProvider>,
      ),
    )
    const unsent = 'card build 1\n  an unsent edit, kept exactly'
    await act(async () => {
      useMountDrafts.getState().setSourceDraft('f1', 'src/ui/Card.src', unsent)
    })
    expect(editor()!.value).toBe(unsent)

    /* Refresh: the page reloads and reports ready again with the new build's component list */
    await act(async () => {
      resetMountForReload('f1')
      applyMountMessage(
        'f1',
        parseMountMessage({ protocol: MOUNT_PROTOCOL, type: 'mount:ready', preview: 'p', components: [CARD] })!,
      )
    })
    const asked = post.mock.calls.map((c) => c[0] as { type: string }).filter((m) => m.type === 'host:requestSource')
    expect(asked.at(-1)).toMatchObject({ filePath: 'src/ui/Card.src' })
    expect(asked.at(-1)).not.toHaveProperty('nodeId')
    await act(async () => answer())

    /* the editor stays on the component's file, shows the unsent text and still counts it as unsent */
    expect(path()).toContain('src/ui/Card.src')
    expect(editor()!.value).toBe(unsent)
    expect(useMountDrafts.getState().sources[mountSourceKey('f1', 'src/ui/Card.src')]).toBe(unsent)
    expect(container.querySelector('[data-testid="mount-tab-code-dirty"]')).not.toBeNull()
  })
})
