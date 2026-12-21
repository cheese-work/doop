// @vitest-environment happy-dom
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountInspector } from '../src/components/MountInspector'
import { MountComponentList, sourceFileName } from '../src/components/MountComponents'
import { api } from '../src/lib/api'
import { componentPopoutFrameInput, popOutMountComponent } from '../src/lib/mountComponents'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  componentPopoutUrl,
  detectMountUrl,
  emptyMountState,
  mountEditRefusal,
  parseMountMessage,
  registerMountWindow,
  resetMountBridgeForTests,
  resetMountForReload,
  setMountProp,
  type MountComponent,
  type MountNode,
  type MountToHost,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import type { Frame } from '../shared/types'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RAW_COMPONENTS = [
  {
    id: 'card',
    name: 'Card',
    sourceFile: 'src/ui/Card.src',
    line: 12,
    shared: true,
    instanceCount: 4,
    instanceNodeIds: ['card-1', 'card-2', 'card-3', 'card-4'],
    internalNodeIds: ['card-title', 'card-body'],
    editableProps: ['padding', 'text'],
  },
  {
    id: 'badge',
    name: 'Badge',
    sourceFile: 'src/ui/Badge.src',
    line: 3,
    shared: true,
    instanceCount: 3,
    instanceNodeIds: ['b1', 'b2', 'b3'],
    internalNodeIds: ['badge-label'],
    editableProps: [],
  },
  {
    id: 'header',
    name: 'Header',
    sourceFile: 'src/Header.src',
    line: 1,
    shared: false,
    instanceCount: 1,
    instanceNodeIds: ['hdr'],
    internalNodeIds: [],
    editableProps: [],
  },
]

const node = (id: string, over: Partial<MountNode> = {}): MountNode => ({
  id,
  name: id,
  kind: 'text',
  bounds: { x: 0, y: 0, width: 10, height: 10 },
  ownership: 'SHARED_COMPONENT',
  usedInCount: 4,
  props: {
    padding: { label: 'Padding', group: 'size_space', kind: 'number', value: 8, unit: 'px', editable: true },
    opacity: { label: 'Opacity', group: 'visual', kind: 'number', value: 1, editable: true },
  },
  children: [],
  ...over,
})

const frame = (over: Partial<Frame> = {}): Frame =>
  ({
    id: 'f1',
    canvasId: 'c1',
    name: 'Home',
    x: 100,
    y: 50,
    width: 390,
    height: 800,
    html: '',
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'u',
    ...over,
  }) as Frame

describe('CHE-12418 neutral components[] parsing', () => {
  it('parses components from mount:ready and mount:state', () => {
    const ready = parseMountMessage({
      protocol: MOUNT_PROTOCOL,
      type: 'mount:ready',
      preview: 'p',
      viewport: { width: 1, height: 1 },
      components: RAW_COMPONENTS,
    })
    expect(ready).toMatchObject({ type: 'mount:ready' })
    const comps = (ready as { components: MountComponent[] }).components
    expect(comps).toHaveLength(3)
    expect(comps[0]).toEqual(RAW_COMPONENTS[0])

    const state = parseMountMessage({ protocol: MOUNT_PROTOCOL, type: 'mount:state', components: RAW_COMPONENTS })
    expect((state as { components: MountComponent[] }).components.map((c) => c.id)).toEqual(['card', 'badge', 'header'])
  })

  it('falls back gracefully when components[] is absent or malformed', () => {
    const ready = parseMountMessage({ protocol: MOUNT_PROTOCOL, type: 'mount:ready', preview: 'p' })
    expect(ready).not.toHaveProperty('components')
    const state = parseMountMessage({ protocol: MOUNT_PROTOCOL, type: 'mount:state' })
    expect(state).toEqual({ type: 'mount:state' })
    const messy = parseMountMessage({
      protocol: MOUNT_PROTOCOL,
      type: 'mount:state',
      components: [{ id: 'a', name: 'A' }, { id: '', name: 'x' }, 7, { id: 'a', name: 'dup' }, { name: 'no id' }],
    }) as { components: MountComponent[] }
    expect(messy.components).toEqual([
      {
        id: 'a',
        name: 'A',
        sourceFile: '',
        line: null,
        shared: false,
        instanceCount: 1,
        instanceNodeIds: [],
        internalNodeIds: [],
        editableProps: [],
      },
    ])
  })

  it('does not scan component node ids beyond the input cap', () => {
    const internalNodeIds = [...Array.from({ length: 5000 }, () => null), 'late-node']
    const parsed = parseMountMessage({
      protocol: MOUNT_PROTOCOL,
      type: 'mount:state',
      components: [{ id: 'bounded', name: 'Bounded', internalNodeIds }],
    }) as { components: MountComponent[] }
    expect(parsed.components[0]?.internalNodeIds).toEqual([])
  })

  it('keeps the previous list when a message omits components, and replaces it when present', () => {
    resetMountBridgeForTests()
    useStore.setState({ mountFrames: { f1: emptyMountState('https://x.test') } })
    const comps = parseMountMessage({ protocol: MOUNT_PROTOCOL, type: 'mount:state', components: RAW_COMPONENTS })!
    applyMountMessage('f1', comps)
    expect(useStore.getState().mountFrames.f1!.components).toHaveLength(3)
    applyMountMessage('f1', { type: 'mount:state' })
    expect(useStore.getState().mountFrames.f1!.components).toHaveLength(3)
    applyMountMessage('f1', { type: 'mount:state', components: [] })
    expect(useStore.getState().mountFrames.f1!.components).toHaveLength(0)
  })
})

describe('CHE-12418 pop-out URL construction', () => {
  it('adds ?component=<id> to a plain URL', () => {
    expect(componentPopoutUrl('https://m.test/app', 'card')).toBe('https://m.test/app?component=card')
  })
  it('keeps existing query and hash, and replaces a previous component param', () => {
    expect(componentPopoutUrl('https://m.test/app?a=1#top', 'card')).toBe('https://m.test/app?a=1&component=card#top')
    expect(componentPopoutUrl('https://m.test/app?component=old', 'new')).toBe('https://m.test/app?component=new')
  })
  it('encodes unsafe ids', () => {
    expect(componentPopoutUrl('https://m.test/', 'a b&c')).toBe('https://m.test/?component=a+b%26c')
  })
  it('builds a sibling frame the mount detector recognises', () => {
    const { url, input } = componentPopoutFrameInput(frame({ pageId: 'p1' }), 'https://m.test/app', {
      id: 'card',
      name: 'Card',
    })
    expect(url).toBe('https://m.test/app?component=card')
    expect(detectMountUrl(input.html)).toBe(url)
    expect(input).toMatchObject({ name: 'Home › Card', x: 538, y: 50, width: 390, height: 800, pageId: 'p1' })
  })
})

describe('CHE-12418 Components used panel, drill-in & pop-out', () => {
  let root: Root
  let container: HTMLDivElement
  const post = vi.fn()

  const state = () => ({
    ...emptyMountState('https://m.test/app'),
    ready: true,
    revision: 1,
    nodes: [
      node('card-title'),
      node('card-body'),
      node('badge-label', { ownership: 'SHARED_TOKEN' }),
      node('x', { ownership: 'LOCAL', usedInCount: 1 }),
    ],
    components: RAW_COMPONENTS.map((c) => ({ ...c })) as MountComponent[],
  })

  beforeEach(() => {
    resetMountBridgeForTests()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    useStore.setState({
      canvas: {
        id: 'c1',
        frames: [frame({ html: '<meta name="doop-extension-mount" content="https://m.test/app">' })],
      } as never,
      mountFrames: { f1: state() },
      selectedId: 'f1',
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  const sent = () => post.mock.calls.map((c) => c[0] as Record<string, unknown>)
  const q = (sel: string) => container.querySelector<HTMLElement>(sel)
  const qa = (sel: string) => [...container.querySelectorAll<HTMLElement>(sel)]

  async function renderList() {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <MountComponentList frameId="f1" />
        </TooltipProvider>,
      )
    })
  }

  it('lists every component with an instance badge and a source filename hint', async () => {
    await renderList()
    expect(q('[data-testid="mount-components-toggle"]')!.textContent).toContain('Components used (3)')
    const rows = qa('[data-testid="mount-component-row"]')
    expect(rows.map((r) => r.querySelector('[data-testid="mount-component-count"]')!.textContent)).toEqual([
      '×4',
      '×3',
      '×1',
    ])
    expect(rows.map((r) => r.querySelector('[data-testid="mount-component-file"]')!.textContent)).toEqual([
      'Card.src',
      'Badge.src',
      'Header.src',
    ])
    expect(rows[0]!.textContent).toContain('Card')
  })

  it('collapses and renders nothing when the mount reports no components', async () => {
    await renderList()
    act(() => q('[data-testid="mount-components-toggle"]')!.click())
    expect(q('[data-testid="mount-components-list"]')).toBeNull()
    act(() => useStore.getState().patchMountFrame('f1', { components: [] }))
    expect(q('[data-testid="mount-components"]')).toBeNull()
  })

  it('hover sends host:selectComponent and leaving clears it', async () => {
    await renderList()
    const row = qa('[data-testid="mount-component-row"]')[0]!
    act(() => {
      row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(sent().at(-1)).toMatchObject({ protocol: MOUNT_PROTOCOL, type: 'host:selectComponent', componentId: 'card' })
    expect(useStore.getState().mountFrames.f1!.highlightComponentId).toBe('card')
    act(() => {
      row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    expect(sent().at(-1)).toMatchObject({ type: 'host:selectComponent', componentId: null })
    expect(useStore.getState().mountFrames.f1!.highlightComponentId).toBeNull()
  })

  it('clicking a component drills in: breadcrumb, Back, its source file and its internal nodes', async () => {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <MountComponentList frameId="f1" />
          <MountInspector frameId="f1" nodeId="card-title" onClose={() => {}} tab="design" onTabChange={() => {}} />
        </TooltipProvider>,
      )
    })
    expect(q('[data-testid="mount-component-drillin"]')).toBeNull()
    act(() => q('[data-testid="mount-component-open"]')!.click())
    expect(sent()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'host:selectComponent', componentId: 'card' }),
        expect.objectContaining({ type: 'host:requestSource', filePath: 'src/ui/Card.src' }),
      ]),
    )
    expect(useStore.getState().mountFrames.f1!.componentId).toBe('card')
    expect(useStore.getState().selectedElement).toEqual({ frameId: 'f1', selector: 'mount:card-title' })
    expect(q('[data-testid="mount-component-crumb"]')!.textContent).toBe('Home>Card')
    expect(qa('[data-testid="mount-component-node"]').map((n) => n.dataset.nodeId)).toEqual(['card-title', 'card-body'])
    expect(q('[data-testid="mount-component-shared-note"]')!.textContent).toContain('all 4 instances')
    act(() => q('[data-testid="mount-component-back"]')!.click())
    expect(q('[data-testid="mount-component-drillin"]')).toBeNull()
    expect(useStore.getState().mountFrames.f1!.componentId).toBeNull()
    expect(sent().at(-1)).toMatchObject({ type: 'host:selectComponent', componentId: null })
  })

  it('keeps the drilled component highlighted while the pointer leaves its row', async () => {
    await renderList()
    act(() => q('[data-testid="mount-component-open"]')!.click())
    const row = qa('[data-testid="mount-component-row"]')[0]!
    act(() => {
      row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    expect(useStore.getState().mountFrames.f1!.highlightComponentId).toBe('card')
  })

  it('edits inside a drill-in are shared across instances; outside it the same edit is refused', () => {
    /* not drilled in: a shared node refuses */
    expect(setMountProp('f1', 'card-title', 'padding', 12)?.ownership).toBe('SHARED_COMPONENT')
    expect(sent().some((m) => m.type === 'host:setProp')).toBe(false)

    act(() => {
      useStore.getState().patchMountFrame('f1', { componentId: 'card', refusal: null })
    })
    expect(setMountProp('f1', 'card-title', 'padding', 12)).toBeNull()
    expect(sent().at(-1)).toMatchObject({
      type: 'host:setProp',
      nodeId: 'card-title',
      key: 'padding',
      value: 12,
      componentId: 'card',
      shared: true,
    })
    /* a prop the component does not expose is refused, even inside it */
    expect(setMountProp('f1', 'card-title', 'opacity', 0.5)?.reason).toContain('does not expose')
    /* a shared token is never lifted, and a node outside the component stays locked */
    expect(setMountProp('f1', 'badge-label', 'padding', 1)).not.toBeNull()
    expect(mountEditRefusal(node('card-body'), 'padding', null)?.ownership).toBe('SHARED_COMPONENT')
  })

  /* RC-293 P1: the editableProps cap must never widen a restricted list into "everything" ([] means unrestricted) */
  const drillWith = (editableProps: unknown[] | undefined) => {
    const { editableProps: _omit, ...rest } = RAW_COMPONENTS[0]!
    const raw = editableProps === undefined ? rest : { ...rest, editableProps }
    applyMountMessage('f1', parseMountMessage({ protocol: MOUNT_PROTOCOL, type: 'mount:state', components: [raw] })!)
    act(() => {
      useStore.getState().patchMountFrame('f1', { componentId: 'card', refusal: null })
    })
  }

  it('refuses every shared edit when the exposed property sits past the 200-entry cap', () => {
    drillWith([...Array.from({ length: 200 }, () => ''), 'padding'])
    expect(setMountProp('f1', 'card-title', 'opacity', 0.5)).not.toBeNull()
    expect(setMountProp('f1', 'card-title', 'padding', 12)).not.toBeNull()
    expect(sent().some((m) => m.type === 'host:setProp')).toBe(false)
  })

  it('still allows the exposed property in the 200th slot and only that one (control)', () => {
    drillWith([...Array.from({ length: 199 }, () => ''), 'padding'])
    expect(setMountProp('f1', 'card-title', 'opacity', 0.5)?.reason).toContain('does not expose')
    expect(setMountProp('f1', 'card-title', 'padding', 12)).toBeNull()
    expect(sent().filter((m) => m.type === 'host:setProp')).toEqual([
      expect.objectContaining({ nodeId: 'card-title', key: 'padding', shared: true, componentId: 'card' }),
    ])
  })

  /* reopen every component that holds the node (a rebuilt list may name it differently) and try a shared edit */
  const tryEveryComponent = () => {
    for (const c of useStore.getState().mountFrames.f1!.components) {
      if (!c.internalNodeIds.includes('card-title')) continue
      act(() => {
        useStore.getState().patchMountFrame('f1', { componentId: c.id, refusal: null })
      })
      setMountProp('f1', 'card-title', 'opacity', 0.5)
      setMountProp('f1', 'card-title', 'padding', 12)
    }
    return sent().filter((m) => m.type === 'host:setProp')
  }
  const tree = (revision: number): MountToHost => ({
    type: 'mount:tree',
    revision,
    nodes: [node('card-title'), node('card-body')],
  })
  const pastCap = [...Array.from({ length: 200 }, () => ''), 'padding']

  it('keeps the restriction through a new tree, then reopening: no shared write', () => {
    drillWith(pastCap)
    applyMountMessage('f1', tree(2))
    expect(tryEveryComponent()).toEqual([])
  })

  it('keeps the restriction through Refresh preview, then reopening: no shared write', () => {
    drillWith(pastCap)
    const { editableProps: _omit, ...rest } = RAW_COMPONENTS[0]!
    resetMountForReload('f1')
    applyMountMessage(
      'f1',
      parseMountMessage({
        protocol: MOUNT_PROTOCOL,
        type: 'mount:ready',
        preview: 'p',
        viewport: { width: 1, height: 1 },
        components: [{ ...rest, editableProps: pastCap }],
      })!,
    )
    applyMountMessage('f1', tree(1))
    expect(tryEveryComponent()).toEqual([])
  })

  it('keeps an omitted or explicitly empty editableProps list as "all editable props"', () => {
    for (const editableProps of [undefined, []]) {
      drillWith(editableProps)
      expect(useStore.getState().mountFrames.f1!.components[0]?.editableProps).toEqual([])
      expect(setMountProp('f1', 'card-title', 'opacity', 0.5)).toBeNull()
    }
  })

  it('Design properties are enabled in the drill-in and a LOCAL edit carries no shared flag', async () => {
    act(() => {
      useStore.getState().patchMountFrame('f1', { componentId: 'card' })
    })
    await act(async () => {
      root.render(
        <TooltipProvider>
          <MountInspector frameId="f1" nodeId="card-title" onClose={() => {}} tab="design" onTabChange={() => {}} />
        </TooltipProvider>,
      )
    })
    expect(q('[data-testid="mount-refusal-badge"]')).toBeNull()
    expect(q('[data-testid="mount-prop-padding"] input, input[data-testid="mount-prop-padding"]')).not.toBeNull()
    expect(setMountProp('f1', 'x', 'padding', 3)).toBeNull()
    expect(sent().at(-1)).not.toHaveProperty('shared')
  })

  it('Pop out component creates a sibling frame on the mount URL with ?component=<id>', async () => {
    const created = frame({ id: 'f2', name: 'Home › Card' })
    const spy = vi.spyOn(api, 'createFrame').mockResolvedValue(created)
    await renderList()
    await act(async () => {
      qa('[data-testid="mount-component-popout"]')[0]!.click()
    })
    expect(spy).toHaveBeenCalledTimes(1)
    const [canvasId, input] = spy.mock.calls[0]!
    expect(canvasId).toBe('c1')
    expect(input.name).toBe('Home › Card')
    expect(detectMountUrl(input.html!)).toBe('https://m.test/app?component=card')
    expect(useStore.getState().canvas!.frames.map((f) => f.id)).toContain('f2')
    expect(useStore.getState().selectedId).toBe('f2')
  })

  it('does not pop out the same component twice and reports a failed save', async () => {
    const created = frame({
      id: 'f2',
      html: '<meta name="doop-extension-mount" content="https://m.test/app?component=card">',
    })
    const spy = vi.spyOn(api, 'createFrame').mockResolvedValue(created)
    await expect(popOutMountComponent('f1', 'card')).resolves.toBe(true)
    await expect(popOutMountComponent('f1', 'card')).resolves.toBe(true)
    expect(spy).toHaveBeenCalledTimes(1)

    spy.mockRejectedValueOnce(new Error('boom'))
    await expect(popOutMountComponent('f1', 'badge')).resolves.toBe(false)
    await expect(popOutMountComponent('f1', 'missing')).resolves.toBe(false)
  })

  it('sourceFileName keeps only the file name', () => {
    expect(sourceFileName('a/b\\c/Card.src?x=1')).toBe('Card.src')
    expect(sourceFileName('Card.src')).toBe('Card.src')
  })
})

describe('CHE-12418 framework neutrality', () => {
  it('the new UI and bridge carry no framework-specific strings', () => {
    /* the words are built from parts so this file does not trip its own scan */
    const forbidden = new RegExp(
      ['com' + 'pose', 'kot' + 'lin', 'coo' + 'per', 'modi' + 'fier', 'web' + 'loom'].join('|'),
      'i',
    )
    for (const file of ['src/components/MountComponents.tsx', 'src/lib/mountComponents.ts']) {
      const text = readFileSync(file, 'utf8')
      expect(text.match(forbidden), file).toBeNull()
    }
    const bridge = readFileSync('src/lib/neutralMountBridge.ts', 'utf8')
    expect(bridge.match(forbidden)).toBeNull()
  })
})

describe('CHE-12843 a reloaded page is asked for the source the Code tab was on', () => {
  const post = vi.fn()
  const sourceAsks = () =>
    post.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.type === 'host:requestSource')
  const ready = (components: unknown) =>
    parseMountMessage({ protocol: MOUNT_PROTOCOL, type: 'mount:ready', preview: 'p', components })!
  const seed = (over: Record<string, unknown>) =>
    useStore.setState({
      mountFrames: {
        f1: {
          ...emptyMountState('https://m.test/app'),
          ready: true,
          components: RAW_COMPONENTS.map((c) => ({ ...c })) as MountComponent[],
          ...over,
        },
      },
    })

  beforeEach(() => {
    resetMountBridgeForTests()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
  })

  it('keeps a selection inside the open component on that component’s file, judged by the new list', () => {
    seed({ selectedId: 'card-title', componentId: 'card', source: { filePath: 'src/ui/Card.src' } })
    applyMountMessage('f1', ready(RAW_COMPONENTS))
    expect(sourceAsks()).toEqual([expect.objectContaining({ filePath: 'src/ui/Card.src' })])
    expect(sourceAsks()[0]).not.toHaveProperty('nodeId')
  })

  it('follows the component to its new file when the new build moved it', () => {
    seed({ selectedId: 'card-title', componentId: 'card' })
    applyMountMessage('f1', ready([{ ...RAW_COMPONENTS[0], sourceFile: 'src/ui/Card2.src' }]))
    expect(sourceAsks()).toEqual([expect.objectContaining({ filePath: 'src/ui/Card2.src' })])
  })

  it('asks for the node when the selection is outside any open component, and for the open file with no selection', () => {
    seed({ selectedId: 'x' })
    applyMountMessage('f1', ready(RAW_COMPONENTS))
    expect(sourceAsks().at(-1)).toMatchObject({ nodeId: 'x' })
    post.mockReset()
    seed({ selectedId: null, source: { filePath: 'src/Title.txt' } })
    applyMountMessage('f1', ready(RAW_COMPONENTS))
    expect(sourceAsks().at(-1)).toMatchObject({ filePath: 'src/Title.txt' })
    expect(sourceAsks().at(-1)).not.toHaveProperty('nodeId')
  })
})
