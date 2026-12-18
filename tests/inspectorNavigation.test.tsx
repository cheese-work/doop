// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Frame } from '../shared/types'

vi.mock('../src/App', () => ({ navigate: vi.fn() }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() }, openSupportChat: vi.fn() }))
vi.mock('../src/lib/comments', () => ({ useOpenThreadCount: () => 0 }))
vi.mock('../src/components/PeerAvatars', () => ({ PresenceFace: () => null }))
vi.mock('../src/components/ui/tooltip', () => ({ Tooltip: ({ children }: { children: ReactNode }) => children }))

const { ElementPanel } = await import('../src/components/ElementPanel')
const { Inspector } = await import('../src/components/Inspector')
const { MobilePanelTabs, SideRail } = await import('../src/components/SideRail')
const { useStore } = await import('../src/lib/store')
const { useMountDrafts } = await import('../src/lib/mountDrafts')
const { resetMountInspectorScrollForTests } = await import('../src/lib/mountInspectorView')
const { emptyMountState, registerMountWindow, resetMountBridgeForTests } = await import('../src/lib/neutralMountBridge')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const MOUNT_FRAME: Frame = {
  id: 'f-mount',
  canvasId: 'c1',
  name: 'Compose Screen',
  html: '<!doctype html><html><head><meta name="doop-extension-mount" content="https://mount.test/"></head><body></body></html>',
  x: 100,
  y: 80,
  width: 375,
  height: 810,
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'Tester',
}

const HTML_FRAME: Frame = {
  id: 'f-html',
  canvasId: 'c1',
  name: 'HTML Card',
  html: '<!doctype html><html><body><div id="hero"><h1>Hello</h1></div></body></html>',
  x: 540,
  y: 80,
  width: 375,
  height: 600,
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'Tester',
}

const SOURCE_LINES = Array.from(
  { length: 80 },
  (_, i) => `val line${i + 1} = "text-${i + 1}" // comment ${i + 1}`,
).join('\n')

let container: HTMLDivElement
let root: Root
let post: ReturnType<typeof vi.fn>

function click(el: Element | null) {
  if (!el) throw new Error('element not found')
  act(() => {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
  })
}

function seedMountState() {
  resetMountBridgeForTests()
  post = vi.fn()
  registerMountWindow(MOUNT_FRAME.id, { postMessage: post } as unknown as Window)
  const d7 = {
    id: 'd7',
    name: 'D7',
    kind: 'box',
    bounds: { x: 20, y: 40, width: 44, height: 64 },
    padding: { top: 4, right: 4, bottom: 4, left: 4 },
    ownership: 'LOCAL' as const,
    usedInCount: 1,
    props: {
      padding: {
        label: 'Padding',
        group: 'size_space' as const,
        kind: 'number' as const,
        value: 8,
        unit: 'dp',
        editable: true,
      },
      text: { label: 'Text', group: 'text_layout' as const, kind: 'text' as const, value: 'Day 7', editable: true },
    },
    children: [],
  }
  const d3 = {
    id: 'd3',
    name: 'D3',
    kind: 'box',
    bounds: { x: 20, y: 120, width: 44, height: 64 },
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    ownership: 'LOCAL' as const,
    usedInCount: 1,
    props: {
      text: { label: 'Text', group: 'text_layout' as const, kind: 'text' as const, value: 'Day 3', editable: true },
    },
    children: [],
  }
  useStore.setState({
    canvas: { id: 'c1', name: 'Test', frames: [MOUNT_FRAME, HTML_FRAME], role: 'edit', createdAt: 0, updatedAt: 0 },
    selectedId: MOUNT_FRAME.id,
    selectedIds: [MOUNT_FRAME.id],
    selectedElement: { frameId: MOUNT_FRAME.id, selector: 'mount:d7' },
    selectedElements: ['mount:d7'],
    elementPanelOpen: true,
    inspectorOpen: false,
    inspectorHidden: false,
    viewport: { x: 40, y: 20, zoom: 1 },
    mountFrames: {
      [MOUNT_FRAME.id]: {
        ...emptyMountState('https://mount.test'),
        ready: true,
        revision: 1,
        capabilities: ['env'],
        nodes: [d7, d3],
        selectedId: 'd7',
        selectedNode: d7,
        source: {
          filePath: 'src/DailyCheckinClean.kt',
          language: 'kotlin',
          content: SOURCE_LINES,
          highlightLine: 25,
          sha256: 'sha-test',
          readOnly: false,
        },
      },
    },
  })
}

beforeEach(() => {
  localStorage.clear()
  useMountDrafts.getState().reset()
  resetMountInspectorScrollForTests()
  useStore.getState().setMountInspectorTab('design')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  seedMountState()
})

afterEach(() => {
  act(() => root.unmount())
  resetMountBridgeForTests()
  container.remove()
  localStorage.clear()
  useMountDrafts.getState().reset()
})

describe('RC-62 inspector panel navigation', () => {
  it('retains the last Design/Code view across close/reopen and node-to-frame inspector switch', async () => {
    await act(async () => {
      root.render(<ElementPanel frame={MOUNT_FRAME} selector="mount:d7" />)
    })
    expect(container.querySelector('[data-testid="mount-tab-design"]')?.getAttribute('data-state')).toBe('active')
    expect(container.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBeTruthy()

    /* switch to Code, then close (unmount) and reopen (remount) */
    click(container.querySelector('[data-testid="mount-tab-code"]'))
    expect(container.querySelector('[data-testid="mount-tab-code"]')?.getAttribute('data-state')).toBe('active')
    expect(container.querySelector('[data-testid="mount-source-editor"]')).not.toBeNull()

    await act(async () => root.render(null))
    await act(async () => {
      root.render(<ElementPanel frame={MOUNT_FRAME} selector="mount:d7" />)
    })
    expect(container.querySelector('[data-testid="mount-tab-code"]')?.getAttribute('data-state')).toBe('active')
    expect(container.querySelector('[data-testid="mount-source-editor"]')).not.toBeNull()

    /* frame-level Inspector shares the same last view */
    await act(async () => {
      root.render(<Inspector frame={MOUNT_FRAME} />)
    })
    expect(container.querySelector('[data-testid="frame-inspector-tab-code"]')?.getAttribute('data-state')).toBe(
      'active',
    )
  })

  it('preserves Design and Code scroll positions and drafts across tab switches and reopen', async () => {
    await act(async () => {
      root.render(<ElementPanel frame={MOUNT_FRAME} selector="mount:d7" />)
    })
    const designBody = container.querySelector<HTMLElement>('[data-slot="panel-body"]')!
    designBody.scrollTop = 180
    act(() => {
      designBody.dispatchEvent(new Event('scroll'))
    })
    await act(async () => {
      useMountDrafts.getState().setDraft(MOUNT_FRAME.id, 'd7', 'text', 'Day 7 draft')
    })

    /* switch to Code, scroll vertically and horizontally, and edit a source draft */
    click(container.querySelector('[data-testid="mount-tab-code"]'))
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    editor.scrollTop = 128
    editor.scrollLeft = 44
    act(() => {
      editor.dispatchEvent(new Event('scroll'))
    })
    await act(async () => {
      useMountDrafts.getState().setSourceDraft(MOUNT_FRAME.id, 'src/DailyCheckinClean.kt', `${SOURCE_LINES}\n// draft`)
    })

    /* switch back to Design: Design scroll and prop draft survive, Code dirty dot stays visible */
    click(container.querySelector('[data-testid="mount-tab-design"]'))
    expect(container.querySelector<HTMLElement>('[data-slot="panel-body"]')?.scrollTop).toBe(180)
    expect(container.querySelector<HTMLInputElement>('[data-testid="mount-prop-text"]')?.value).toBe('Day 7 draft')
    expect(container.querySelector('[data-testid="mount-tab-code-dirty"]')).not.toBeNull()

    /* switch back to Code: Code scroll (vertical + horizontal) and source draft survive */
    click(container.querySelector('[data-testid="mount-tab-code"]'))
    const editorAfterSwitch = container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    expect(editorAfterSwitch.scrollTop).toBe(128)
    expect(editorAfterSwitch.scrollLeft).toBe(44)
    expect(editorAfterSwitch.value).toContain('// draft')

    /* close (unmount) and reopen (remount): Code view, scroll, and draft survive */
    await act(async () => root.render(null))
    await act(async () => {
      root.render(<ElementPanel frame={MOUNT_FRAME} selector="mount:d7" />)
    })
    const editorAfterReopen = container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    expect(editorAfterReopen.scrollTop).toBe(128)
    expect(editorAfterReopen.scrollLeft).toBe(44)
    expect(editorAfterReopen.value).toContain('// draft')
  })

  it('clears stale Code scroll when switching to another layer and returning so the reselected range stays visible', async () => {
    await act(async () => {
      root.render(<ElementPanel frame={MOUNT_FRAME} selector="mount:d7" />)
    })
    click(container.querySelector('[data-testid="mount-tab-code"]'))
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    /* scroll away from D7's highlighted line 25 (352px) up to line 5 (64px) */
    editor.scrollTop = 64
    act(() => {
      editor.dispatchEvent(new Event('scroll'))
    })
    /* switch to another layer (D3, line 12), then return to D7 (line 25) */
    await act(async () => {
      const prev = useStore.getState().mountFrames[MOUNT_FRAME.id]!
      useStore.setState({
        mountFrames: {
          [MOUNT_FRAME.id]: {
            ...prev,
            selectedId: 'd3',
            source: { ...prev.source!, highlightLine: 12 },
          },
        },
      })
      root.render(<ElementPanel frame={MOUNT_FRAME} selector="mount:d3" />)
    })
    await act(async () => {
      const prev = useStore.getState().mountFrames[MOUNT_FRAME.id]!
      useStore.setState({
        mountFrames: {
          [MOUNT_FRAME.id]: {
            ...prev,
            selectedId: 'd7',
            source: { ...prev.source!, highlightLine: 25 },
          },
        },
      })
      root.render(<ElementPanel frame={MOUNT_FRAME} selector="mount:d7" />)
    })
    /* returning to D7 jumps back to D7's highlighted line 25 ((25 - 3) * 16 = 352px), not stale 64px */
    expect(container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')?.scrollTop).toBe(
      (25 - 3) * 16,
    )
  })

  it('clears stale Code scroll when switching to another source file and returning on the same node', async () => {
    await act(async () => {
      root.render(<ElementPanel frame={MOUNT_FRAME} selector="mount:d7" />)
    })
    click(container.querySelector('[data-testid="mount-tab-code"]'))
    const editor = container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')!
    /* scroll away from line 25 to line 5 (64px) in file A */
    await act(async () => {
      editor.scrollTop = 64
      editor.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    /* same node D7 opens file B, then returns to file A */
    await act(async () => {
      const prev = useStore.getState().mountFrames[MOUNT_FRAME.id]!
      useStore.setState({
        mountFrames: {
          [MOUNT_FRAME.id]: {
            ...prev,
            source: { ...prev.source!, filePath: 'src/Other.kt', highlightLine: 12 },
          },
        },
      })
    })
    await act(async () => {
      const prev = useStore.getState().mountFrames[MOUNT_FRAME.id]!
      useStore.setState({
        mountFrames: {
          [MOUNT_FRAME.id]: {
            ...prev,
            source: { ...prev.source!, filePath: 'src/DailyCheckinClean.kt', highlightLine: 25 },
          },
        },
      })
    })
    /* returning to file A lands at highlighted line 25 (352px), not stale 64px */
    expect(container.querySelector<HTMLTextAreaElement>('[data-testid="mount-source-editor"]')?.scrollTop).toBe(
      (25 - 3) * 16,
    )
  })

  it('exposes a single Inspector control in SideRail and MobilePanelTabs while open or closed', async () => {
    const onToggle = vi.fn()
    await act(async () => {
      root.render(
        <SideRail
          style={{}}
          agentsOpen
          inspectorOpen
          inspectorAvailable
          inspectTarget="frame"
          onToggleAgents={() => {}}
          onToggleInspector={onToggle}
          me={{ name: 'Tester', color: '#000' }}
          onRenameSelf={() => {}}
        />,
      )
    })
    const desktopBtn = container.querySelector<HTMLButtonElement>('[data-testid="canvas-inspector-toggle"]')
    expect(desktopBtn).not.toBeNull()
    expect(desktopBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(desktopBtn?.getAttribute('aria-expanded')).toBe('true')
    /* no separate Design or Code buttons in the canvas panels toolbar */
    const labels = [...container.querySelectorAll('[aria-label="Canvas panels"] button')].map((b) =>
      b.getAttribute('aria-label'),
    )
    expect(labels.filter((l) => l && /design|code/i.test(l))).toEqual([])
    click(desktopBtn)
    expect(onToggle).toHaveBeenCalledOnce()

    const onMobileToggle = vi.fn()
    await act(async () => {
      root.render(
        <MobilePanelTabs onOpen={() => {}} inspector={{ open: false, target: 'frame', onToggle: onMobileToggle }} />,
      )
    })
    const mobileBtn = container.querySelector<HTMLButtonElement>('[data-testid="canvas-inspector-toggle"]')
    expect(mobileBtn).not.toBeNull()
    expect(mobileBtn?.getAttribute('aria-pressed')).toBe('false')
    click(mobileBtn)
    expect(onMobileToggle).toHaveBeenCalledOnce()
  })

  it('preserves HTML element and frame inspector panels and keeps selection when Inspector uses onClose', async () => {
    await act(async () => {
      root.render(<ElementPanel frame={HTML_FRAME} selector="body > div#hero" />)
    })
    const htmlTabs = [...container.querySelectorAll('[role="tab"]')].map((el) => el.textContent?.trim())
    expect(htmlTabs).toEqual(['Design', 'HTML', 'Prototype'])

    const onClose = vi.fn()
    useStore.setState({ selectedId: HTML_FRAME.id, selectedIds: [HTML_FRAME.id] })
    await act(async () => {
      root.render(<Inspector frame={HTML_FRAME} onClose={onClose} />)
    })
    const closeBtn = container.querySelector<HTMLButtonElement>('[aria-label="Close"]')
    click(closeBtn)
    expect(onClose).toHaveBeenCalledOnce()
    /* frame stays selected when caller supplies onClose */
    expect(useStore.getState().selectedId).toBe(HTML_FRAME.id)
  })
})
