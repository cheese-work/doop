import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  clientToFramePoint,
  detectMountUrl,
  emptyMountState,
  frameHitPoint,
  installMountBridge,
  groupMountProps,
  mountEditRefusal,
  mountLayerNodes,
  parseMountMessage,
  parseMountNodeId,
  registerMountWindow,
  resetMountBridgeForTests,
  setMountProp,
  type MountNode,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import { mountDraftKey, useMountDrafts } from '../src/lib/mountDrafts'

const node = (over: Partial<MountNode> = {}): MountNode => ({
  id: 'n1',
  name: 'Title',
  kind: 'text',
  bounds: { x: 10, y: 20, width: 100, height: 40 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {
    padding: {
      label: 'Padding',
      group: 'size_space',
      kind: 'number',
      value: 8,
      unit: 'px',
      min: 0,
      max: 64,
      editable: true,
    },
    color: { label: 'Color', group: 'visual', kind: 'color', value: '#112233', editable: true },
  },
  children: [],
  ...over,
})
const msg = (type: string, rest: object = {}) => ({ protocol: MOUNT_PROTOCOL, type, ...rest })

describe('detectMountUrl', () => {
  it('reads the declared http(s) url', () => {
    expect(detectMountUrl('<head><meta name="doop-extension-mount" content="https://x.test/m"></head>')).toBe(
      'https://x.test/m',
    )
    expect(detectMountUrl('<meta content="http://localhost:5/a?b=1" name="doop-extension-mount" />')).toBe(
      'http://localhost:5/a?b=1',
    )
  })
  it('ignores other meta tags, non-http schemes and empty html', () => {
    expect(detectMountUrl('<meta name="viewport" content="https://x.test">')).toBeNull()
    expect(detectMountUrl('<meta name="doop-extension-mount" content="javascript:alert(1)">')).toBeNull()
    expect(detectMountUrl('<meta name="doop-extension-mount" content="file:///etc/passwd">')).toBeNull()
    expect(detectMountUrl('')).toBeNull()
    expect(detectMountUrl(undefined)).toBeNull()
  })
})

describe('parseMountMessage', () => {
  it('rejects a wrong or missing protocol and unknown types', () => {
    expect(parseMountMessage({ type: 'mount:ready' })).toBeNull()
    expect(parseMountMessage({ protocol: 'other/v1', type: 'mount:ready' })).toBeNull()
    expect(parseMountMessage(msg('mount:nope'))).toBeNull()
    expect(parseMountMessage('x')).toBeNull()
    expect(parseMountMessage(null)).toBeNull()
  })
  it('parses a nested tree and drops malformed nodes', () => {
    const parsed = parseMountMessage(
      msg('mount:tree', {
        revision: 2,
        nodes: [{ ...node(), children: [node({ id: 'c' }), { id: 5 }] }, { bogus: true }],
      }),
    )
    expect(parsed?.type).toBe('mount:tree')
    if (parsed?.type !== 'mount:tree') return
    expect(parsed.nodes).toHaveLength(1)
    expect(parsed.nodes[0]!.children.map((c) => c.id)).toEqual(['c'])
  })
  it('treats an unknown ownership as not LOCAL', () => {
    const parsed = parseMountMessage(msg('mount:tree', { revision: 0, nodes: [{ ...node(), ownership: 'WHO_KNOWS' }] }))
    expect(parsed?.type === 'mount:tree' && parsed.nodes[0]!.ownership).toBe('COMPUTED')
  })
  it('parses refusal, applied and hover', () => {
    expect(
      parseMountMessage(
        msg('mount:propRefused', {
          reqId: 'r',
          nodeId: 'n',
          key: 'k',
          ownership: 'SHARED_TOKEN',
          usedInCount: 7,
          reason: 'no',
        }),
      ),
    ).toMatchObject({
      type: 'mount:propRefused',
      usedInCount: 7,
    })
    expect(
      parseMountMessage(msg('mount:propApplied', { reqId: 'r', nodeId: 'n', key: 'k', value: 3, elapsedMs: 4 })),
    ).toMatchObject({ value: 3 })
    expect(parseMountMessage(msg('mount:hover', { nodeId: null }))).toEqual({ type: 'mount:hover', nodeId: null })
    expect(parseMountMessage(msg('mount:hover', { nodeId: 3 }))).toBeNull()
  })
})

describe('coordinates', () => {
  it('keeps points inside the frame and rejects the rest', () => {
    expect(frameHitPoint(10.4, 20.6, 100, 100)).toEqual({ x: 10, y: 21 })
    expect(frameHitPoint(-1, 5, 100, 100)).toBeNull()
    expect(frameHitPoint(101, 5, 100, 100)).toBeNull()
    expect(frameHitPoint(Number.NaN, 5, 100, 100)).toBeNull()
  })
  it('converts client coordinates through the drawn scale', () => {
    const rect = { left: 100, top: 50, width: 200, height: 400 } // a 100×200 frame drawn at 2×
    expect(clientToFramePoint(300, 450, rect, 100, 200)).toEqual({ x: 100, y: 200 })
    expect(clientToFramePoint(200, 250, rect, 100, 200)).toEqual({ x: 50, y: 100 })
    expect(clientToFramePoint(99, 250, rect, 100, 200)).toBeNull()
    expect(clientToFramePoint(0, 0, { left: 0, top: 0, width: 0, height: 0 }, 1, 1)).toBeNull()
  })
})

describe('tree helpers', () => {
  it('builds layer rows keyed by a mount selector', () => {
    const rows = mountLayerNodes([node({ children: [node({ id: 'c', name: 'Child' })] })])
    expect(rows[0]!.selector).toBe('mount:n1')
    expect(rows[0]!.children[0]!.label).toBe('Child')
    expect(parseMountNodeId(rows[0]!.selector)).toBe('n1')
    expect(parseMountNodeId('.a > .b')).toBeNull()
  })
  it('groups props into the four sections in order', () => {
    expect(groupMountProps(node()).map((g) => g.label)).toEqual(['Size & Space', 'Visual'])
  })
})

describe('fail-closed edits', () => {
  it('refuses a non-LOCAL node, naming ownership and use count', () => {
    const r = mountEditRefusal(node({ ownership: 'SHARED_COMPONENT', usedInCount: 12 }), 'padding')
    expect(r).toMatchObject({ ownership: 'SHARED_COMPONENT', usedInCount: 12 })
  })
  it('refuses a read-only prop on a LOCAL node and allows an editable one', () => {
    const n = node()
    n.props.padding!.editable = false
    expect(mountEditRefusal(n, 'padding')?.reason).toMatch(/read-only/)
    expect(mountEditRefusal(n, 'color')).toBeNull()
  })
})

describe('store + bridge', () => {
  const post = vi.fn()
  beforeEach(() => {
    resetMountBridgeForTests()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    useStore.setState({
      mountFrames: { f1: emptyMountState('https://x.test') },
      selectedElement: null,
      selectedElements: [],
    })
  })

  it('stores the tree and selection, and picks the node in the host', () => {
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [node()] })
    applyMountMessage('f1', { type: 'mount:selection', nodeId: 'n1' })
    const st = useStore.getState()
    expect(st.mountFrames.f1!.nodes).toHaveLength(1)
    expect(st.mountFrames.f1!.selectedNode?.id).toBe('n1')
    expect(st.selectedElement).toEqual({ frameId: 'f1', selector: 'mount:n1' })
  })

  it('selecting a node in mount frame B clears frame A and tells A host:select(null)', () => {
    /* the unit env has no window: stub just enough for the store subscription to install */
    if (typeof window === 'undefined') vi.stubGlobal('window', { addEventListener: () => undefined })
    installMountBridge()
    const postB = vi.fn()
    registerMountWindow('f2', { postMessage: postB } as unknown as Window)
    useStore.setState({ mountFrames: { f1: emptyMountState('https://x.test'), f2: emptyMountState('https://y.test') } })
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [node()] })
    applyMountMessage('f2', { type: 'mount:tree', revision: 1, nodes: [node({ id: 'm1' })] })
    applyMountMessage('f1', { type: 'mount:selection', nodeId: 'n1' })
    expect(useStore.getState().mountFrames.f1!.selectedId).toBe('n1')
    post.mockClear()
    applyMountMessage('f2', { type: 'mount:selection', nodeId: 'm1' })
    const st = useStore.getState()
    expect(st.selectedElement).toEqual({ frameId: 'f2', selector: 'mount:m1' })
    expect(st.mountFrames.f2!.selectedId).toBe('m1')
    expect(st.mountFrames.f1!.selectedId).toBeNull()
    expect(st.mountFrames.f1!.selectedNode).toBeNull()
    expect(post.mock.calls.map((c) => c[0])).toContainEqual(
      expect.objectContaining({ type: 'host:select', nodeId: null }),
    )
  })

  it('ignores a stale tree revision', () => {
    applyMountMessage('f1', { type: 'mount:tree', revision: 5, nodes: [node()] })
    applyMountMessage('f1', { type: 'mount:tree', revision: 4, nodes: [] })
    expect(useStore.getState().mountFrames.f1!.nodes).toHaveLength(1)
  })

  it('sends host:setProp for a LOCAL node and nothing for a shared one', () => {
    applyMountMessage('f1', {
      type: 'mount:tree',
      revision: 1,
      nodes: [node(), node({ id: 'shared', ownership: 'SHARED_TOKEN', usedInCount: 9 })],
    })
    expect(setMountProp('f1', 'n1', 'padding', 12)).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0]![0]).toMatchObject({
      protocol: MOUNT_PROTOCOL,
      type: 'host:setProp',
      nodeId: 'n1',
      key: 'padding',
      value: 12,
    })
    const refusal = setMountProp('f1', 'shared', 'padding', 12)
    expect(refusal).toMatchObject({ ownership: 'SHARED_TOKEN', usedInCount: 9 })
    expect(post).toHaveBeenCalledTimes(1)
    expect(useStore.getState().mountFrames.f1!.refusal).toMatchObject({ nodeId: 'shared' })
  })

  it('applies a confirmed value and records a mount refusal', () => {
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [node()] })
    setMountProp('f1', 'n1', 'padding', 20)
    const reqId = post.mock.calls[0]![0].reqId as string
    applyMountMessage('f1', { type: 'mount:propApplied', reqId, nodeId: 'n1', key: 'padding', value: 20, elapsedMs: 3 })
    expect(useStore.getState().mountFrames.f1!.nodes[0]!.props.padding!.value).toBe(20)
    applyMountMessage('f1', {
      type: 'mount:propRefused',
      reqId: 'x',
      nodeId: 'n1',
      key: 'padding',
      ownership: 'REPEATED_INSTANCE',
      usedInCount: 4,
      reason: 'repeated',
    })
    expect(useStore.getState().mountFrames.f1!.refusal).toMatchObject({
      ownership: 'REPEATED_INSTANCE',
      usedInCount: 4,
    })
  })
  describe('unsent Inspector drafts', () => {
    const draftOf = (key: string) => useMountDrafts.getState().drafts[mountDraftKey('f1', 'n1', key)]

    it('keeps a draft through a refusal and a tree update; only the mount confirming that value clears it', () => {
      applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [node()] })
      useMountDrafts.getState().setDraft('f1', 'n1', 'padding', '2')
      applyMountMessage('f1', {
        type: 'mount:propRefused',
        reqId: 'x',
        nodeId: 'n1',
        key: 'padding',
        ownership: 'LOCAL',
        usedInCount: 1,
        reason: 'no',
      })
      applyMountMessage('f1', { type: 'mount:tree', revision: 2, nodes: [node()] })
      expect(draftOf('padding')).toBe('2')

      setMountProp('f1', 'n1', 'padding', 20)
      const reqId = post.mock.calls[0]![0].reqId as string
      /* a confirmation of another value than the draft leaves the draft alone */
      applyMountMessage('f1', {
        type: 'mount:propApplied',
        reqId,
        nodeId: 'n1',
        key: 'padding',
        value: 20,
        elapsedMs: 1,
      })
      expect(draftOf('padding')).toBe('2')
      useMountDrafts.getState().setDraft('f1', 'n1', 'padding', '20')
      setMountProp('f1', 'n1', 'padding', 20)
      const reqId2 = post.mock.calls[1]![0].reqId as string
      applyMountMessage('f1', {
        type: 'mount:propApplied',
        reqId: reqId2,
        nodeId: 'n1',
        key: 'padding',
        value: 20,
        elapsedMs: 1,
      })
      expect(draftOf('padding')).toBeUndefined()
    })

    it('clears a draft only when it is discarded explicitly', () => {
      useMountDrafts.getState().setDraft('f1', 'n1', 'color', '#12')
      expect(draftOf('color')).toBe('#12')
      useMountDrafts.getState().clearDraft('f1', 'n1', 'color')
      expect(draftOf('color')).toBeUndefined()
    })
  })
})
