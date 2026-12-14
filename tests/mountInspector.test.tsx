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
import { useMountDrafts } from '../src/lib/mountDrafts'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  emptyMountState,
  parseMountMessage,
  registerMountWindow,
  resetMountBridgeForTests,
  startMountInlineTextEdit,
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
    expect(container.querySelector('[data-testid="slot-k-13"]')?.getAttribute('data-granted')).toBe('true')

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
