// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountInspector } from '../src/components/MountInspector'
import {
  emptyMountState,
  registerMountWindow,
  resetMountBridgeForTests,
  type MountNode,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const modeOptions = ['wrapContent', 'matchParent', 'fixed']
const num = (label: string, value: number, extra = {}) =>
  ({ label, group: 'size_space', kind: 'number', value, unit: 'dp', editable: true, ...extra }) as const

const makeNode = (over: Partial<MountNode> = {}): MountNode => ({
  id: 'card',
  name: 'Card',
  kind: 'box',
  bounds: { x: 0, y: 0, width: 320, height: 120 },
  padding: { top: 8, right: 16, bottom: 8, left: 16 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {
    widthMode: {
      label: 'Width mode',
      group: 'size_space',
      kind: 'select',
      value: 'fixed',
      options: modeOptions,
      editable: true,
    },
    heightMode: {
      label: 'Height mode',
      group: 'size_space',
      kind: 'select',
      value: 'wrapContent',
      options: modeOptions,
      editable: true,
    },
    widthDp: num('Width', 320),
    heightDp: num('Height', 120),
    radius: num('Radius', 12),
    padding: num('Padding', 8),
    fill: { label: 'Fill', group: 'visual', kind: 'color', value: '#112233', editable: true },
    color: { label: 'Color', group: 'typography', kind: 'color', value: '#ffffff', editable: true },
  },
  children: [],
  ...over,
})

describe('CHE-12503 ergonomic Inspector', () => {
  let root: Root
  let container: HTMLDivElement
  const post = vi.fn()
  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  function click(el: Element | null) {
    expect(el).not.toBeNull()
    act(() => {
      ;(el as HTMLElement).click()
    })
  }
  async function render(node: MountNode) {
    useStore.setState({
      mountFrames: {
        f1: {
          ...emptyMountState('https://x.test'),
          ready: true,
          nodes: [node],
          selectedId: node.id,
          selectedNode: node,
        },
      },
    })
    await act(async () =>
      root.render(
        <TooltipProvider>
          <MountInspector frameId="f1" nodeId={node.id} onClose={() => {}} tab="design" onTabChange={() => {}} />
        </TooltipProvider>,
      ),
    )
  }

  beforeEach(() => {
    localStorage.clear()
    resetMountBridgeForTests()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('puts W / H, Radius and Padding in a compact two-column grid', async () => {
    await render(makeNode())
    const grid = q('mount-grid-layout')!
    expect(grid.className).toContain('grid-cols-2')
    expect(Array.from(grid.querySelectorAll('input')).map((i) => i.getAttribute('data-testid'))).toEqual([
      'mount-prop-widthDp',
      'mount-prop-heightDp',
      'mount-prop-radius',
      'mount-prop-padding',
    ])
    expect(grid.textContent).toContain('W')
    expect(grid.textContent).toContain('H')
    expect(grid.textContent).toContain('Radius')
  })

  it('RC-195: shows a view-only visitor every value but no editable field', async () => {
    const canvas = useStore.getState().canvas
    useStore.setState({ canvas: { frames: [], ...canvas, role: 'view' } } as never)
    try {
      await render(makeNode())
      const inputs = Array.from(q('mount-grid-layout')!.querySelectorAll('input'))
      expect(inputs.length).toBeGreaterThan(0)
      expect(inputs.every((i) => i.disabled)).toBe(true)
    } finally {
      useStore.setState({ canvas })
    }
    await render(makeNode())
    expect(Array.from(q('mount-grid-layout')!.querySelectorAll('input')).some((i) => !i.disabled)).toBe(true)
  })

  it('draws Hug | Fill | Fixed as segmented pills and sends the picked mode', async () => {
    await render(makeNode())
    const group = q('mount-prop-heightMode')!
    expect(group.getAttribute('role')).toBe('radiogroup')
    expect(Array.from(group.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Hug', 'Fill', 'Fixed'])
    expect(q('mount-prop-heightMode-wrapContent')!.getAttribute('aria-checked')).toBe('true')
    /* the fixed width pill is on, so the width field is live; height is hugging, so its field waits */
    expect((q('mount-prop-widthDp') as HTMLInputElement).disabled).toBe(false)
    expect((q('mount-prop-heightDp') as HTMLInputElement).disabled).toBe(true)
    click(q('mount-prop-heightMode-fixed'))
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      type: 'host:setProp',
      nodeId: 'card',
      key: 'heightMode',
      value: 'fixed',
    })
  })

  it('draws the padding as a box model with each side', async () => {
    await render(makeNode())
    expect(q('mount-box-model')).not.toBeNull()
    expect(['top', 'right', 'bottom', 'left'].map((s) => q(`mount-box-model-${s}`)!.textContent)).toEqual([
      '8',
      '16',
      '8',
      '16',
    ])
    expect(q('mount-box-model')!.textContent).toContain('320 × 120')
  })

  it('folds each section and remembers it', async () => {
    await render(makeNode())
    expect(q('mount-grid-layout')).not.toBeNull()
    click(q('mount-section-toggle-layout'))
    expect(q('mount-section-layout')!.getAttribute('data-open')).toBe('false')
    expect(q('mount-grid-layout')).toBeNull()
    expect(q('mount-box-model')).toBeNull()
    expect(q('mount-section-toggle-layout')!.getAttribute('aria-expanded')).toBe('false')
    /* the other sections stay open, and the fold survives a new selection */
    expect(q('mount-prop-fill')).not.toBeNull()
    await render(makeNode({ id: 'other', name: 'Other' }))
    expect(q('mount-section-layout')!.getAttribute('data-open')).toBe('false')
    click(q('mount-section-toggle-layout'))
    expect(q('mount-grid-layout')).not.toBeNull()
  })

  it('names Layout, Appearance and Typography, and folds the Modifiers stack too', async () => {
    await render(makeNode({ stack: [] }))
    for (const id of ['layout', 'appearance', 'typography']) expect(q(`mount-section-toggle-${id}`)).not.toBeNull()
    expect(['layout', 'appearance', 'typography'].map((id) => q(`mount-section-toggle-${id}`)!.textContent)).toEqual([
      'Layout',
      'Appearance',
      'Typography',
    ])
    expect(q('mount-section-toggle-modifiers')!.textContent).toBe('Modifiers')
    click(q('mount-section-toggle-modifiers'))
    expect(q('mount-stack-section')!.getAttribute('data-open')).toBe('false')
    expect(q('mount-stack-add')).toBeNull()
  })

  it('pills each value Local, Shared or Token, with a lock while a shared edit is refused', async () => {
    await render(makeNode())
    expect(q('mount-prop-origin-radius')!.getAttribute('data-pill')).toBe('Local')
    expect(q('mount-prop-origin-radius')!.getAttribute('data-locked')).toBeNull()

    const shared = makeNode({ ownership: 'SHARED_COMPONENT', usedInCount: 4 })
    await render(shared)
    expect(q('mount-prop-origin-radius')!.getAttribute('data-pill')).toBe('Shared')
    expect(q('mount-prop-origin-radius')!.getAttribute('data-locked')).toBe('true')
    expect(q('mount-prop-origin-radius')!.querySelector('svg')).not.toBeNull()

    const token = makeNode({
      props: {
        ...makeNode().props,
        fill: {
          label: 'Fill',
          group: 'visual',
          kind: 'color',
          value: '#112233',
          editable: true,
          provenance: { origin: 'THEME_TOKEN', summary: 'brand.primary', chain: [] },
        },
      },
    })
    await render(token)
    expect(q('mount-prop-origin-fill')!.getAttribute('data-pill')).toBe('Token')
    /* a pill that has provenance opens its trace */
    click(q('mount-prop-origin-fill'))
    expect(q('mount-prop-trace-fill')).not.toBeNull()
  })

  it('RC-60: renders unavailable props explicitly without fake colors, keeps read-only modifier stack non-reorderable, and formats multi-arg chips', async () => {
    const ctaNode = makeNode({
      id: 'DailyCheckin.cta',
      name: 'Check In button',
      padding: undefined,
      props: {
        widthMode: {
          label: 'Width mode',
          group: 'size_space',
          kind: 'select',
          value: 'matchParent',
          options: modeOptions,
          editable: false,
        },
        heightDp: num('Height', 52, { editable: false }),
        cornerRadius: {
          label: 'Corner radius',
          group: 'visual',
          kind: 'number',
          value: 16,
          unit: 'dp',
          editable: false,
        },
        fill: {
          label: 'Fill',
          group: 'visual',
          kind: 'text',
          value: 'Unavailable (LinearGradient)',
          editable: false,
          unavailable: true,
        },
        clickable: {
          label: 'Clickable',
          group: 'visual',
          kind: 'text',
          value: 'Enabled',
          editable: false,
        },
        text: {
          label: 'Text',
          group: 'typography',
          kind: 'text',
          value: 'Check In · +20',
          editable: false,
        },
        fontSize: {
          label: 'Font size',
          group: 'typography',
          kind: 'number',
          value: 16,
          unit: 'sp',
          editable: false,
        },
      },
      stack: [
        {
          id: 'm0',
          catalogId: 'compose.fillMaxWidth',
          name: 'fillMaxWidth',
          category: 'standard',
          args: {},
          enabled: true,
          editable: false,
        },
        {
          id: 'm1',
          catalogId: 'compose.padding',
          name: 'padding',
          category: 'standard',
          args: { top: '6 dp', bottom: '6 dp' },
          enabled: true,
          editable: false,
        },
        {
          id: 'm2',
          catalogId: 'compose.clickable',
          name: 'clickable',
          category: 'standard',
          args: { enabled: true },
          enabled: true,
          editable: false,
        },
        {
          id: 'm3',
          catalogId: 'app.pressable',
          name: 'pressable',
          category: 'custom',
          args: { enabled: true },
          enabled: true,
          editable: false,
        },
        {
          id: 'm4',
          catalogId: 'compose.background',
          name: 'background',
          category: 'standard',
          /* a solid background reports its colour twice: under its own name and as `color` */
          args: { background: '#101014', color: '#101014', cornerRadius: 12, shape: 'Rounded 12dp' },
          enabled: true,
          editable: false,
        },
      ],
    })
    await render(ctaNode)
    /* omitted padding must not show a fake zero box model */
    expect(q('mount-box-model')).toBeNull()
    /* unavailable gradient fill is marked unavailable and never rendered as a color picker */
    const fill = q('mount-prop-fill')!
    expect(fill.getAttribute('data-unavailable')).toBe('true')
    expect(fill.textContent).toContain('Unavailable (LinearGradient)')
    expect(q('mount-prop-fill-swatch')).toBeNull()
    /* read-only modifier stack preserves exact order and disables drag/move controls */
    expect(['m0', 'm1', 'm2', 'm3', 'm4'].map((id) => q(`mount-stack-chip-${id}`)!.textContent)).toEqual([
      'fillMaxWidth',
      'padding top 6 dp · bottom 6 dp',
      'clickable',
      'pressable enabled',
      'background #101014 · cornerRadius 12 …',
    ])
    expect(q('mount-stack-item-m1')!.getAttribute('draggable')).toBe('false')
    expect(q('mount-stack-actions-m1')).toBeNull()
    /* RC-477: opening a row shows every value, defaults included, and Copy writes the whole call */
    const written = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    click(q('mount-stack-open-m2'))
    expect(q('mount-stack-details-m2')!.textContent).toContain('enabledtrue')
    await act(async () => q('mount-stack-copy-m2')!.click())
    expect(written).toHaveBeenCalledWith('clickable(enabled=true)')
    written.mockRestore()
    expect(post).not.toHaveBeenCalled()
  })

  it('RC-60: renders legacy mount with no properties or padding cleanly without fake zeroes', async () => {
    const legacy = makeNode({
      id: 'legacy-root',
      name: 'LegacyRoot',
      padding: undefined,
      props: {},
      stack: undefined,
    })
    await render(legacy)
    expect(q('mount-box-model')).toBeNull()
    expect(q('mount-stack-section')).toBeNull()
    expect(container.textContent).toContain('This node reports no properties.')
  })
})
