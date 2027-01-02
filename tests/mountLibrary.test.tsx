// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountLibrary, MountUnwiredBanner } from '../src/components/MountLibrary'
import { api } from '../src/lib/api'
import { MOUNT_MODIFIERS, buildWiringPayload, wiredNodeIds } from '../src/lib/mountLibrary'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  emptyMountState,
  insertMountComponent,
  mountLayerNodes,
  parseMountMessage,
  registerMountWindow,
  resetMountBridgeForTests,
  type MountComponent,
  type MountNode,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import type { ElementComment } from '../shared/types'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CARD: MountComponent = {
  id: 'card',
  name: 'Card',
  sourceFile: 'src/ui/Card.src',
  line: 12,
  shared: true,
  instanceCount: 2,
  instanceNodeIds: [],
  internalNodeIds: [],
  editableProps: ['onClick'],
  fqn: 'ui.Card',
  defaultProps: { title: 'Title' },
}

const node = (id: string, over: Partial<MountNode> = {}): MountNode => ({
  id,
  name: id,
  kind: 'box',
  sourceRef: `src/Home.src:${id}`,
  bounds: { x: 0, y: 0, width: 10, height: 10 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {},
  children: [],
  ...over,
})

describe('mount library (RC-399)', () => {
  let root: Root
  let container: HTMLDivElement
  const post = vi.fn()
  const sent = () => post.mock.calls.map((c) => c[0] as Record<string, unknown>)

  beforeEach(() => {
    resetMountBridgeForTests()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    useStore.setState({
      mountFrames: {
        f1: {
          ...emptyMountState('https://m.test'),
          ready: true,
          nodes: [node('root', { children: [node('a')] })],
          selectedId: 'root',
          components: [CARD],
          capabilities: ['insert'],
        },
      },
    } as never)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('lists the eight modifiers and reported composables', () => {
    expect(MOUNT_MODIFIERS.map((m) => m.id)).toEqual([
      'padding',
      'background',
      'clip',
      'border',
      'shadow',
      'alpha',
      'animateContentSize',
      'pressScale',
    ])
    act(() =>
      root.render(
        <TooltipProvider>
          <MountLibrary frameId="f1" />
        </TooltipProvider>,
      ),
    )
    expect(container.querySelectorAll('[data-testid="mount-library-modifier"]')).toHaveLength(8)
    expect(container.querySelectorAll('[data-testid="mount-library-component"]')).toHaveLength(1)
  })

  it('(a) inserting a shared composable sends host:insertPreviewComponent', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <MountLibrary frameId="f1" />
        </TooltipProvider>,
      ),
    )
    act(() => container.querySelector<HTMLElement>('[data-testid="mount-library-component"]')!.click())
    expect(sent()).toContainEqual(
      expect.objectContaining({
        type: 'host:insertPreviewComponent',
        parentNodeId: 'root',
        insertIndex: 1,
        componentId: 'card',
        defaultProps: { title: 'Title' },
      }),
    )
  })

  it('with a preview selected, inserts into its parent, right after it', () => {
    const preview = node('p0', { componentId: 'card', wiredStatus: 'unwired' })
    useStore.setState({
      mountFrames: {
        f1: {
          ...useStore.getState().mountFrames.f1!,
          nodes: [node('root', { children: [node('a'), preview, node('b')] })],
          selectedId: 'p0',
        },
      },
    } as never)
    act(() =>
      root.render(
        <TooltipProvider>
          <MountLibrary frameId="f1" />
        </TooltipProvider>,
      ),
    )
    act(() => container.querySelector<HTMLElement>('[data-testid="mount-library-component"]')!.click())
    expect(sent()).toContainEqual(
      expect.objectContaining({ type: 'host:insertPreviewComponent', parentNodeId: 'root', insertIndex: 2 }),
    )
  })

  it('offers no insert when the runtime does not advertise it', () => {
    useStore.setState({
      mountFrames: { f1: { ...useStore.getState().mountFrames.f1!, capabilities: [] } },
    } as never)
    act(() =>
      root.render(
        <TooltipProvider>
          <MountLibrary frameId="f1" />
        </TooltipProvider>,
      ),
    )
    const button = container.querySelector<HTMLButtonElement>('[data-testid="mount-library-component"]')!
    expect(button.disabled).toBe(true)
    act(() => button.click())
    expect(post).not.toHaveBeenCalled()
    expect(container.textContent).toContain('cannot insert yet')
  })

  it('keeps the insert capability a runtime advertises', () => {
    const ready = { protocol: MOUNT_PROTOCOL, type: 'mount:ready', capabilities: ['insert', 'nope'] }
    applyMountMessage('f1', parseMountMessage(ready)!)
    expect(useStore.getState().mountFrames.f1!.capabilities).toEqual(['insert'])
  })

  it('refuses an unknown component or parent', () => {
    expect(insertMountComponent('f1', 'nope', 'root', 0)).toBe(false)
    expect(insertMountComponent('f1', 'card', 'ghost', 0)).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })

  it('(b) parses wiredStatus, shows the Unwired banner and Layers detail', () => {
    const tree = parseMountMessage({
      protocol: MOUNT_PROTOCOL,
      type: 'mount:tree',
      revision: 2,
      nodes: [{ ...node('n1'), wiredStatus: 'unwired' }],
    }) as { nodes: MountNode[] }
    expect(tree.nodes[0]!.wiredStatus).toBe('unwired')
    expect(mountLayerNodes(tree.nodes)[0]!.detail).toContain('Unwired')
    useStore.setState({
      mountFrames: { f1: { ...useStore.getState().mountFrames.f1!, nodes: tree.nodes } },
    } as never)
    act(() => root.render(<MountUnwiredBanner frameId="f1" nodeId="n1" />))
    expect(container.textContent).toContain('Unwired — Preview only')
    expect(container.textContent).toContain('Component inserted in preview only')
  })

  it('shows Wired when a mount:tree update reports wiredStatus wired, without local acknowledgement', () => {
    useStore.setState({
      mountFrames: {
        f1: { ...useStore.getState().mountFrames.f1!, nodes: [{ ...node('n1'), wiredStatus: 'unwired' }] },
      },
    } as never)
    act(() => root.render(<MountUnwiredBanner frameId="f1" nodeId="n1" />))
    expect(container.querySelector('[data-testid="mount-unwired-banner"]')).not.toBeNull()
    useStore.setState({
      mountFrames: { f1: { ...useStore.getState().mountFrames.f1!, nodes: [{ ...node('n1'), wiredStatus: 'wired' }] } },
    } as never)
    expect(useStore.getState().mountFrames.f1!.wiring).toEqual({})
    act(() => root.render(<MountUnwiredBanner frameId="f1" nodeId="n1" />))
    expect(container.querySelector('[data-testid="mount-wired-badge"]')).not.toBeNull()
    expect(container.textContent).not.toContain('Unwired')
  })

  describe('Wire with Agent', () => {
    const BRIDGE = {
      agentRef: 'a1',
      agentName: 'DevBot',
      agents: [{ ref: 'a1', name: 'DevBot' }],
      watcherSeenAt: 1,
      status: 'ok' as const,
    }
    const comment = (over: Partial<ElementComment> = {}): ElementComment => ({
      id: 'c1',
      canvasId: 'cv',
      snippet: '',
      from: 'Sam',
      text: '@DevBot wire',
      at: 1,
      ...over,
    })
    const sourceNodes = [
      node('root', {
        children: [
          node('p0', { wiredStatus: 'unwired', componentId: 'card' }),
          node('a'),
          node('n1', {
            name: 'Card',
            wiredStatus: 'unwired',
            componentId: 'card',
            props: { title: { value: 'Title' } as never },
          }),
        ],
      }),
    ]
    const click = async () => {
      await act(async () => {
        container.querySelector<HTMLElement>('[data-testid="mount-wire-with-agent"]')!.click()
      })
    }
    const badge = () => container.querySelector('[data-testid="mount-wired-badge"]')
    const button = () => container.querySelector('[data-testid="mount-wire-with-agent"]')
    let getBridge: MockInstance<typeof api.getBridge>
    let send: MockInstance<typeof api.addCanvasComment>

    beforeEach(() => {
      getBridge = vi.spyOn(api, 'getBridge').mockResolvedValue(BRIDGE)
      send = vi.spyOn(api, 'addCanvasComment').mockResolvedValue(comment())
      useStore.setState({
        canvas: {
          id: 'cv',
          pages: [{ id: 'pg', name: 'Page' }],
          frames: [{ id: 'f1', pageId: 'pg', x: 40, y: 60 }],
        },
        comments: [],
        mountFrames: { f1: { ...useStore.getState().mountFrames.f1!, nodes: sourceNodes } },
      } as never)
      act(() => root.render(<MountUnwiredBanner frameId="f1" nodeId="n1" />))
    })
    afterEach(() => vi.restoreAllMocks())

    it('builds the payload from the node, counting only source siblings', () => {
      expect(buildWiringPayload('f1', 'n1')).toEqual({
        frameId: 'f1',
        parentSourceRef: 'src/Home.src:root',
        insertIndex: 1,
        componentFqn: 'ui.Card',
        currentProps: { title: 'Title' },
        missingBindings: ['onClick'],
      })
    })

    it('click queues exactly that payload for the canvas agent and stays Unwired', async () => {
      await click()
      expect(getBridge).toHaveBeenCalledWith('cv')
      expect(send).toHaveBeenCalledTimes(1)
      const [canvasId, input] = send.mock.calls[0]!
      expect(canvasId).toBe('cv')
      expect(input).toEqual({
        pageId: 'pg',
        x: 40,
        y: 60,
        text:
          '@DevBot Wire this preview insert into the app source. ' +
          'Resolve this thread only after the wiring is committed. Payload: ' +
          JSON.stringify(buildWiringPayload('f1', 'n1')),
      })
      expect(container.textContent).toContain('Sent to DevBot')
      expect(button()).toBeNull()
      expect(badge()).toBeNull()
    })

    it('shows Wired only after the request thread is resolved', async () => {
      await click()
      act(() => useStore.setState({ comments: [comment()] }))
      expect(badge()).toBeNull()
      act(() => useStore.setState({ comments: [comment({ resolvedAt: 2, resolvedBy: 'DevBot' })] }))
      expect(badge()).not.toBeNull()
      expect(container.textContent).not.toContain('Unwired')
      const state = useStore.getState().mountFrames.f1!
      const wired = wiredNodeIds(state.wiring, useStore.getState().comments)
      /* only the confirmed preview loses its Layers mark; the other one keeps it */
      const rows = mountLayerNodes(state.nodes, wired)[0]!.children
      expect(rows.filter((r) => r.detail.includes('Unwired')).map((r) => r.label)).toEqual(['p0'])
    })

    it.each([
      ['closed as won’t fix', [comment({ resolvedAt: 2, resolution: 'wont_fix' as const })]],
      ['relayed nowhere', [comment(), comment({ id: 'r1', parentId: 'c1', at: 2, text: '[dsg:nolink:c1] No issue' })]],
      ['failed', [comment({ failedAt: 2 })]],
    ])('a request %s stays Unwired and can be sent again', async (_, comments) => {
      await click()
      act(() => useStore.setState({ comments }))
      expect(badge()).toBeNull()
      expect(container.textContent).toContain('did not complete')
      await click()
      expect(send).toHaveBeenCalledTimes(2)
    })

    it('sends nothing without a reachable agent, says why, and can retry', async () => {
      getBridge.mockResolvedValueOnce({ ...BRIDGE, status: 'no_agent_selected' })
      await click()
      expect(send).not.toHaveBeenCalled()
      expect(container.textContent).toContain('Pick a Multica agent in the Agents tab')
      await click()
      expect(send).toHaveBeenCalledTimes(1)
    })

    it('keeps the button after a failed send', async () => {
      send.mockRejectedValueOnce(new Error('offline'))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await click()
      expect(container.textContent).toContain('did not go through')
      expect(button()).not.toBeNull()
    })

    it('forgets requests when the mount loads a new document', async () => {
      await click()
      expect(useStore.getState().mountFrames.f1!.wiring).toEqual({ n1: { commentId: 'c1', agent: 'DevBot' } })
      act(() => applyMountMessage('f1', { protocol: MOUNT_PROTOCOL, type: 'mount:ready' } as never))
      expect(useStore.getState().mountFrames.f1!.wiring).toEqual({})
    })
  })
})
