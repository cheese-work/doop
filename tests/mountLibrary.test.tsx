// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountInspector } from '../src/components/MountInspector'
import { MountOverlay } from '../src/components/NeutralMountFrame'
import {
  LIBRARY_DRAG_TYPE,
  MOUNT_MODIFIERS,
  buildMountWireTask,
  dropMountComponent,
  insertMountComponent,
  setMountWireRunner,
  wireMountWithAgent,
} from '../src/lib/mountLibrary'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  emptyMountState,
  mountLayerNodes,
  parseMountMessage,
  registerMountWindow,
  resetMountBridgeForTests,
  type MountComponent,
  type MountNode,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const node = (id: string, over: Partial<MountNode> = {}): MountNode => ({
  id,
  name: id,
  kind: 'box',
  bounds: { x: 0, y: 0, width: 100, height: 100 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {},
  children: [],
  ...over,
})

const CHIP: MountComponent = {
  id: 'comp:Chip',
  name: 'Chip',
  sourceFile: 'src/ui/Chip.kt',
  line: 4,
  shared: true,
  instanceCount: 0,
  instanceNodeIds: [],
  internalNodeIds: [],
  editableProps: [],
  fqn: 'app.ui.Chip',
  defaultProps: { label: 'Chip', selected: false },
  missingBindings: ['onClick', 'selected'],
}

function seed(extra: Partial<ReturnType<typeof emptyMountState>> = {}) {
  const root = node('root', {
    sourceRef: 'src/Home.kt:10',
    bounds: { x: 0, y: 0, width: 400, height: 800 },
    children: [node('title', { bounds: { x: 10, y: 10, width: 100, height: 30 } })],
  })
  useStore.setState({
    mountFrames: {
      f1: {
        ...emptyMountState('https://x.test'),
        ready: true,
        revision: 1,
        nodes: [root],
        selectedId: 'root',
        selectedNode: root,
        components: [CHIP],
        ...extra,
      },
    },
  })
}

/** A tree after the mount rendered an insert: `chip-1` under root, reported unwired. */
function withInserted(status: 'unwired' | 'wired' = 'unwired') {
  const inserted = node('chip-1', {
    name: 'Chip',
    wiredStatus: status,
    props: { label: { label: 'Label', group: 'text_layout', kind: 'text', value: 'Chip', editable: true } },
  })
  const root = node('root', {
    sourceRef: 'src/Home.kt:10',
    bounds: { x: 0, y: 0, width: 400, height: 800 },
    children: [node('title', { bounds: { x: 10, y: 10, width: 100, height: 30 } }), inserted],
  })
  useStore.setState((s) => ({
    mountFrames: {
      f1: {
        ...s.mountFrames.f1!,
        nodes: [root],
        selectedId: 'chip-1',
        selectedNode: inserted,
        components: [{ ...CHIP, instanceCount: 1, instanceNodeIds: ['chip-1'] }],
      },
    },
  }))
}

describe('CHE-12505 Library, Unwired warning and Wire with Agent', () => {
  let root: Root
  let container: HTMLDivElement
  const post = vi.fn()

  beforeEach(() => {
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
    setMountWireRunner(null)
  })

  const sent = () => post.mock.calls.map((c) => c[0] as Record<string, unknown>)
  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const qa = (id: string) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]

  function Host({ initial = 'library' as 'design' | 'code' | 'library' }) {
    const [tab, setTab] = useState(initial)
    const selected = useStore((s) => s.mountFrames.f1?.selectedId ?? 'root')
    return (
      <TooltipProvider>
        <MountInspector frameId="f1" nodeId={selected} onClose={() => {}} tab={tab} onTabChange={setTab} />
      </TooltipProvider>
    )
  }

  describe('protocol', () => {
    it('parses wiredStatus and the catalog fields of a component', () => {
      const tree = parseMountMessage({
        protocol: MOUNT_PROTOCOL,
        type: 'mount:tree',
        revision: 2,
        nodes: [
          {
            id: 'a',
            name: 'A',
            kind: 'box',
            bounds: { x: 0, y: 0, width: 1, height: 1 },
            ownership: 'LOCAL',
            wiredStatus: 'unwired',
            children: [],
          },
        ],
      })
      expect(tree?.type === 'mount:tree' && tree.nodes[0]?.wiredStatus).toBe('unwired')
      const state = parseMountMessage({
        protocol: MOUNT_PROTOCOL,
        type: 'mount:state',
        components: [
          { id: 'c', name: 'C', fqn: 'a.b.C', defaultProps: { x: 1, bad: { y: 1 } }, missingBindings: ['cb'] },
        ],
      })
      const c = state?.type === 'mount:state' ? state.components?.[0] : undefined
      expect(c?.fqn).toBe('a.b.C')
      expect(c?.defaultProps).toEqual({ x: 1 })
      expect(c?.missingBindings).toEqual(['cb'])
    })
  })

  describe('(a) insert triggers host:insertPreviewComponent', () => {
    it('sends parent, index, component and default props', () => {
      seed()
      expect(insertMountComponent('f1', 'comp:Chip', 'root')).toBe(true)
      expect(sent().at(-1)).toMatchObject({
        protocol: MOUNT_PROTOCOL,
        frameId: 'f1',
        type: 'host:insertPreviewComponent',
        parentNodeId: 'root',
        insertIndex: 1,
        componentId: 'comp:Chip',
        defaultProps: { label: 'Chip', selected: false },
      })
    })

    it('fails closed for an unknown component or parent', () => {
      seed()
      expect(insertMountComponent('f1', 'nope', 'root')).toBe(false)
      expect(insertMountComponent('f1', 'comp:Chip', 'ghost')).toBe(false)
      expect(sent()).toHaveLength(0)
    })

    it('a drop at a point inserts into the deepest node under it', () => {
      seed()
      expect(dropMountComponent('f1', 'comp:Chip', 20, 20)).toBe(true)
      expect(sent().at(-1)).toMatchObject({ parentNodeId: 'title', insertIndex: 0 })
      expect(dropMountComponent('f1', 'comp:Chip', 300, 600)).toBe(true)
      expect(sent().at(-1)).toMatchObject({ parentNodeId: 'root', insertIndex: 1 })
    })

    it('the Library tab lists the eight modifiers and the reported components', () => {
      seed()
      act(() => root.render(<Host />))
      expect(qa('mount-library-modifier').map((el) => el.textContent)).toEqual([...MOUNT_MODIFIERS])
      expect(qa('mount-library-component').map((el) => el.dataset.componentId)).toEqual(['comp:Chip'])
    })

    it('click-insert puts the component under the selected node', () => {
      seed()
      act(() => root.render(<Host />))
      act(() => q('mount-library-insert')!.click())
      expect(sent().at(-1)).toMatchObject({
        type: 'host:insertPreviewComponent',
        parentNodeId: 'root',
        componentId: 'comp:Chip',
      })
    })

    it('dragging a row shows the frame drop layer and dropping on it inserts', () => {
      seed()
      act(() => root.render(<Host />))
      const data: Record<string, string> = {}
      const dt = {
        setData: (k: string, v: string) => (data[k] = v),
        getData: (k: string) => data[k] ?? '',
        types: [LIBRARY_DRAG_TYPE],
        effectAllowed: '',
        dropEffect: '',
      }
      const fire = (el: Element, type: string, extra: object = {}) => {
        const ev = new Event(type, { bubbles: true, cancelable: true })
        Object.assign(ev, { dataTransfer: dt, clientX: 20, clientY: 20, ...extra })
        act(() => void el.dispatchEvent(ev))
      }
      fire(q('mount-library-component')!, 'dragstart')
      expect(data[LIBRARY_DRAG_TYPE]).toBe('comp:Chip')
      act(() => root.render(<MountOverlay frameId="f1" />))
      const layer = q('mount-drop-layer')
      expect(layer).not.toBeNull()
      fire(layer!, 'drop')
      expect(sent().at(-1)).toMatchObject({
        type: 'host:insertPreviewComponent',
        componentId: 'comp:Chip',
        parentNodeId: 'title',
      })
      expect(useStore.getState().mountFrames.f1?.dragComponentId).toBeNull()
    })
  })

  describe('(b) unwired node shows the warning', () => {
    it('Layers detail, canvas badge and Inspector banner all say Unwired', () => {
      seed()
      act(() => applyMountMessage('f1', { type: 'mount:state', components: [CHIP] }))
      withInserted('unwired')
      const st = useStore.getState().mountFrames.f1!
      const rows = mountLayerNodes(st.nodes, st.wire)
      expect(rows[0]?.children[1]?.detail).toBe('⚠ Unwired — Preview only')

      act(() =>
        root.render(
          <>
            <MountOverlay frameId="f1" />
            <Host initial="design" />
          </>,
        ),
      )
      const badge = q('mount-unwired-badge')
      expect(badge?.textContent).toContain('Unwired — Preview only')
      expect(q('mount-unwired-banner')?.textContent).toContain(
        'Component inserted in preview only — state/callbacks are not yet wired into Kotlin source.',
      )
    })
  })

  describe('(c) Wire with Agent', () => {
    it('buildMountWireTask carries parentSourceRef, componentFqn, props and bindings', () => {
      seed()
      withInserted()
      expect(buildMountWireTask('f1', 'chip-1')).toEqual({
        frameId: 'f1',
        parentSourceRef: 'src/Home.kt:10',
        insertIndex: 1,
        componentFqn: 'app.ui.Chip',
        currentProps: { label: 'Chip' },
        missingBindings: ['onClick', 'selected'],
      })
    })

    it('clicking the button hands the exact payload to the runner, then reads Wired', async () => {
      seed()
      withInserted()
      let release: () => void = () => {}
      const runner = vi.fn(() => new Promise<void>((resolve) => (release = resolve)))
      setMountWireRunner(runner)
      act(() => root.render(<Host initial="design" />))
      await act(async () => q('mount-wire-with-agent')!.click())
      expect(runner).toHaveBeenCalledTimes(1)
      const [task, markdown] = runner.mock.calls[0] as unknown as [Record<string, unknown>, string]
      expect(task).toEqual({
        frameId: 'f1',
        parentSourceRef: 'src/Home.kt:10',
        insertIndex: 1,
        componentFqn: 'app.ui.Chip',
        currentProps: { label: 'Chip' },
        missingBindings: ['onClick', 'selected'],
      })
      expect(markdown).toContain('app.ui.Chip')
      expect(markdown).toContain('"parentSourceRef": "src/Home.kt:10"')
      /* requested, not yet applied: still a preview-only insert */
      expect(q('mount-unwired-banner')).not.toBeNull()
      await act(async () => release())
      expect(q('mount-unwired-banner')).toBeNull()
      expect(q('mount-wired-badge')?.textContent).toContain('✓ Wired')
    })

    it('a runner that fails puts the node back to unwired', async () => {
      seed()
      withInserted()
      setMountWireRunner(() => Promise.reject(new Error('agent offline')))
      await act(async () => void (await wireMountWithAgent('f1', 'chip-1')))
      expect(useStore.getState().mountFrames.f1?.wire['chip-1']).toBeUndefined()
    })

    it('a node the mount reports wired shows the Wired badge and no banner', () => {
      seed()
      withInserted('wired')
      act(() => root.render(<Host initial="design" />))
      expect(q('mount-unwired-banner')).toBeNull()
      expect(q('mount-wired-badge')?.textContent).toContain('✓ Wired')
    })
  })
})
