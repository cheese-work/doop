// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { MountLibrary, MountUnwiredBanner } from '../src/components/MountLibrary'
import { MOUNT_MODIFIERS, acknowledgeWired, buildWiringPayload, wireWithAgent } from '../src/lib/mountLibrary'
import {
  MOUNT_PROTOCOL,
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

describe('CHE-12505 library', () => {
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
    expect(useStore.getState().mountFrames.f1!.wired).not.toContain('n1')
    act(() => root.render(<MountUnwiredBanner frameId="f1" nodeId="n1" />))
    expect(container.querySelector('[data-testid="mount-wired-badge"]')).not.toBeNull()
    expect(container.textContent).not.toContain('Unwired')
  })

  it('(c) Wire with Agent emits the structured payload and stays Unwired until acknowledged', () => {
    useStore.setState({
      mountFrames: {
        f1: {
          ...useStore.getState().mountFrames.f1!,
          nodes: [
            node('root', { children: [node('n1', { name: 'Card', wiredStatus: 'unwired', componentId: 'card' })] }),
          ],
        },
      },
    } as never)
    const handler = vi.fn()
    window.addEventListener('doop:wire-with-agent', handler)
    expect(buildWiringPayload('f1', 'n1')).toEqual({
      frameId: 'f1',
      parentSourceRef: 'src/Home.src:root',
      insertIndex: 0,
      componentFqn: 'ui.Card',
      currentProps: {},
      missingBindings: ['onClick'],
    })
    const payload = wireWithAgent('f1', 'n1')
    expect(payload?.componentFqn).toBe('ui.Card')
    expect((handler.mock.calls[0]![0] as CustomEvent).detail).toEqual(payload)
    expect(useStore.getState().mountFrames.f1!.wired).not.toContain('n1')
    acknowledgeWired('f1', 'n1')
    expect(useStore.getState().mountFrames.f1!.wired).toContain('n1')
    window.removeEventListener('doop:wire-with-agent', handler)
  })
})
