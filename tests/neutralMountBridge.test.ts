import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest'
import {
  isOwnershipRefusal,
  MOUNT_PROTOCOL,
  applyMountMessage,
  applyMountSource,
  mountTextPropKey,
  clientToFramePoint,
  detectMountUrl,
  emptyMountState,
  frameHitPoint,
  installMountBridge,
  groupMountProps,
  mountEditRefusal,
  mountLayerNodes,
  parseMountMessage,
  parseMountNode,
  parseMountNodeId,
  registerMountWindow,
  requestMountSource,
  queueMountSource,
  requestMountSnapshot,
  resetMountBridgeForTests,
  resetMountForReload,
  setMountViewportCrop,
  CROP_HANDOVER_MAX_MS,
  CROP_RESIZE_WAIT_MS,
  MOUNT_CROP_BUDGET_PX,
  computeCanvasScaleCompensation,
  registerMountCanvasSync,
  addMountStackItem,
  removeMountStackItem,
  reorderMountStack,
  setMountEnv,
  setMountPlayback,
  setMountProp,
  resetMountProp,
  startMountInlineTextEdit,
  toggleMountStackItem,
  undoMountStack,
  updateMountInlineTextEdit,
  commitMountInlineTextEdit,
  cancelMountInlineTextEdit,
  type MountNode,
  type MountRefusal,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import { mountDraftKey, mountSourceKey, useMountDrafts } from '../src/lib/mountDrafts'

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
  it('reads the same-origin mount proxy, but not a path that climbs out of it', () => {
    const meta = (u: string) => `<meta name="doop-extension-mount" content="${u}">`
    expect(detectMountUrl(meta('/api/mounts/index.html?component=x'))).toBe('/api/mounts/index.html?component=x')
    for (const bad of [
      '/api/mounts/../canvases',
      '/api/mounts/%2e%2e/canvases',
      '/api/other/x',
      '//evil.test/api/mounts/x',
      '/api/mounts/',
    ])
      expect(detectMountUrl(meta(bad))).toBeNull()
  })
  it('accepts the published-snippet name doop-mount with the same strict validation', () => {
    const meta = (u: string) => `<meta name="doop-mount" content="${u}">`
    expect(detectMountUrl(meta('/api/mounts/apps/shop/main/'))).toBe('/api/mounts/apps/shop/main/')
    expect(detectMountUrl("<meta content='https://x.test/m' name='doop-mount'>")).toBe('https://x.test/m')
    for (const bad of [
      '/api/mounts/../canvases',
      '/api/mounts/%2e%2e/canvases',
      '/api/other/x',
      '//evil.test/api/mounts/x',
      'javascript:alert(1)',
      'file:///etc/passwd',
    ])
      expect(detectMountUrl(meta(bad))).toBeNull()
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
  it('preserves the optional modified source flag', () => {
    expect(
      parseMountMessage(msg('mount:source', { filePath: 'a', content: 'b', sha256: 'c', modified: true })),
    ).toMatchObject({ modified: true })
  })
  it('accepts nested and flat environment and playback updates, rejecting invalid nested values', () => {
    expect(parseMountMessage(msg('mount:env', { env: { theme: 'dark', fontScale: 1.25 } }))).toEqual({
      type: 'mount:env',
      theme: 'dark',
      fontScale: 1.25,
    })
    expect(
      parseMountMessage(msg('mount:playback', { playback: { paused: true, rate: 0.5, frameTimeMs: 32 } })),
    ).toEqual({
      type: 'mount:playback',
      paused: true,
      rate: 0.5,
      frameTimeMs: 32,
    })
    expect(parseMountMessage(msg('mount:env', { theme: 'dark', fontScale: 1 }))).toEqual({
      type: 'mount:env',
      theme: 'dark',
      fontScale: 1,
    })
    expect(parseMountMessage(msg('mount:playback', { paused: true, rate: 1 }))).toEqual({
      type: 'mount:playback',
      paused: true,
      rate: 1,
      frameTimeMs: 0,
    })
    expect(parseMountMessage(msg('mount:env', { env: 'bad', theme: 'dark', fontScale: 1 }))).toBeNull()
    expect(parseMountMessage(msg('mount:playback', { playback: 'bad', paused: true, rate: 1 }))).toBeNull()
  })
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
  it('accepts only complete finite nonnegative padding', () => {
    const padding = { top: 4, right: 8, bottom: 0, left: 2 }
    expect(parseMountNode({ ...node(), padding })?.padding).toEqual(padding)
    expect(parseMountNode({ ...node(), padding: { ...padding, top: -1 } })?.padding).toBeUndefined()
    expect(parseMountNode({ ...node(), padding: { ...padding, left: Infinity } })?.padding).toBeUndefined()
    expect(parseMountNode({ ...node(), padding: { top: 1 } })?.padding).toBeUndefined()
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

  it('parses bounded stack catalogs and ordered node stacks', () => {
    const parsed = parseMountMessage(
      msg('mount:ready', {
        preview: 'p',
        viewport: { width: 400, height: 300 },
        stackCatalog: {
          label: 'Modifiers',
          items: [
            {
              id: 'spacing',
              name: 'Spacing',
              category: 'standard',
              summary: 'Adds space',
              defaultArgs: { value: 8, axis: 'all' },
            },
            {
              id: 'custom-shadow',
              name: 'Project Shadow',
              category: 'custom',
              sourceRef: 'src/Theme.txt:12',
              defaultArgs: { color: '#111111' },
            },
            { id: 'bad', name: 'Bad', category: 'unknown' },
          ],
        },
      }),
    )
    expect(parsed).toMatchObject({
      type: 'mount:ready',
      stackCatalog: {
        label: 'Modifiers',
        items: [
          { id: 'spacing', category: 'standard', defaultArgs: { value: 8, axis: 'all' } },
          { id: 'custom-shadow', category: 'custom', sourceRef: 'src/Theme.txt:12' },
        ],
      },
    })

    const tree = parseMountMessage(
      msg('mount:tree', {
        revision: 3,
        nodes: [
          {
            ...node(),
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
                args: { color: '#111111' },
                enabled: false,
                sourceRef: 'src/Theme.txt:12',
                editable: false,
              },
              { id: 'bad', catalogId: 'spacing', name: 'Bad', category: 'bad' },
            ],
          },
        ],
      }),
    )
    expect(tree).toMatchObject({
      type: 'mount:tree',
      nodes: [
        {
          stack: [
            { id: 'stack-1', args: { value: 8 }, enabled: true, editable: true },
            { id: 'stack-2', enabled: false, editable: false, sourceRef: 'src/Theme.txt:12' },
          ],
        },
      ],
    })
  })

  it('caps stack arrays, argument counts, and text fields at the bridge boundary', () => {
    const tooManyArgs = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`arg${i}`, i]))
    const parsed = parseMountMessage(
      msg('mount:ready', {
        preview: 'p',
        viewport: { width: 400, height: 300 },
        stackCatalog: {
          label: 'x'.repeat(300),
          items: Array.from({ length: 205 }, (_, i) => ({
            id: `item-${i}`,
            name: 'n'.repeat(300),
            category: 'standard',
            defaultArgs: tooManyArgs,
          })),
        },
      }),
    )
    expect(parsed?.type).toBe('mount:ready')
    if (parsed?.type !== 'mount:ready') return
    expect(parsed.stackCatalog?.label).toHaveLength(240)
    expect(parsed.stackCatalog?.items).toHaveLength(200)
    expect(parsed.stackCatalog?.items[0]?.name).toHaveLength(240)
    expect(Object.keys(parsed.stackCatalog?.items[0]?.defaultArgs ?? {})).toHaveLength(16)

    const stack = parseMountNode({
      ...node(),
      stack: Array.from({ length: 105 }, (_, i) => ({
        id: `stack-${i}`,
        catalogId: 'item',
        name: 'Item',
        category: 'standard',
        args: {},
        enabled: true,
        editable: true,
      })),
    })
    expect(stack?.stack).toHaveLength(100)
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

  it('sends ordered stack operations with the selected node and item ids', () => {
    const stackNode = node({
      stack: [
        {
          id: 'stack-1',
          catalogId: 'spacing',
          name: 'Spacing',
          category: 'standard',
          args: {},
          enabled: true,
          editable: true,
        },
      ],
    })
    applyMountMessage('f1', {
      type: 'mount:ready',
      preview: 'p',
      viewport: { width: 400, height: 300 },
      stackCatalog: { label: 'Modifiers', items: [{ id: 'spacing', name: 'Spacing', category: 'standard' }] },
    })
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [stackNode] })
    expect(reorderMountStack('f1', 'n1', ['stack-1'])).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      protocol: MOUNT_PROTOCOL,
      frameId: 'f1',
      type: 'host:reorderStack',
      nodeId: 'n1',
      itemIds: ['stack-1'],
    })
    expect(toggleMountStackItem('f1', 'n1', 'stack-1', false)).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      type: 'host:toggleStackItem',
      itemId: 'stack-1',
      enabled: false,
    })
    expect(addMountStackItem('f1', 'n1', 'spacing')).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:addStackItem', catalogId: 'spacing' })
    expect(removeMountStackItem('f1', 'n1', 'stack-1')).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:removeStackItem', itemId: 'stack-1' })
  })

  it('waits for mount:ready even if a tree arrives first', () => {
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [node()] })
    expect(useStore.getState().mountFrames.f1!.ready).toBe(false)
    applyMountMessage('f1', { type: 'mount:ready', preview: 'test', viewport: { width: 400, height: 300 } })
    expect(useStore.getState().mountFrames.f1!.ready).toBe(true)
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

  it('RC-197: moves only added modifiers among themselves, keeps authored ones in place, and refuses view-only or shared stack edits', () => {
    const item = (id: string, editable: boolean, preview = false) => ({
      id,
      catalogId: `compose.${id}`,
      name: id,
      category: 'standard' as const,
      args: {},
      enabled: true,
      editable,
      ...(preview ? { preview } : {}),
    })
    const parsed = parseMountMessage(
      msg('mount:tree', { revision: 1, nodes: [{ ...node(), stack: [item('m0', false), item('p1', true, true)] }] }),
    )
    expect(parsed).toMatchObject({ nodes: [{ stack: [{ id: 'm0' }, { id: 'p1', preview: true }] }] })
    expect((parsed as { nodes: MountNode[] }).nodes[0]!.stack![0]!.preview).toBeUndefined()
    applyMountMessage('f1', {
      type: 'mount:ready',
      preview: 'p',
      viewport: { width: 400, height: 300 },
      stackCatalog: { label: 'Modifiers', items: [{ id: 'compose.padding', name: 'padding', category: 'standard' }] },
    })
    const stack = [item('m0', false), item('m1', false), item('p1', true, true), item('p2', true, true)]
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [node({ stack })] })
    post.mockClear()
    expect(reorderMountStack('f1', 'n1', ['m1', 'm0', 'p1', 'p2'])).toBe(false)
    expect(reorderMountStack('f1', 'n1', ['p1', 'm0', 'm1', 'p2'])).toBe(false)
    expect(post).not.toHaveBeenCalled()
    expect(reorderMountStack('f1', 'n1', ['m0', 'm1', 'p2', 'p1'])).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:reorderStack', itemIds: ['m0', 'm1', 'p2', 'p1'] })
    post.mockClear()

    const canvas = useStore.getState().canvas
    useStore.setState({ canvas: { ...canvas!, role: 'view' } } as never)
    expect(addMountStackItem('f1', 'n1', 'compose.padding')).toBe(false)
    expect(toggleMountStackItem('f1', 'n1', 'p1', false)).toBe(false)
    expect(removeMountStackItem('f1', 'n1', 'p1')).toBe(false)
    expect(reorderMountStack('f1', 'n1', ['m0', 'm1', 'p1', 'p2'])).toBe(false)
    useStore.setState({ canvas })
    applyMountMessage('f1', {
      type: 'mount:tree',
      revision: 5,
      nodes: [node({ stack, ownership: 'SHARED_COMPONENT', usedInCount: 7 })],
    })
    expect(addMountStackItem('f1', 'n1', 'compose.padding')).toBe(false)
    expect(toggleMountStackItem('f1', 'n1', 'p1', false)).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })

  it('RC-197 review P2: a new stack attempt clears the last stack refusal of that node, and only that one', () => {
    const item = (id: string) => ({
      id,
      catalogId: 'compose.padding',
      name: 'padding',
      category: 'standard' as const,
      args: {},
      enabled: true,
      editable: true,
      preview: true,
    })
    applyMountMessage('f1', {
      type: 'mount:ready',
      preview: 'p',
      viewport: { width: 400, height: 300 },
      stackCatalog: { label: 'Modifiers', items: [{ id: 'compose.offset', name: 'offset', category: 'standard' }] },
    })
    const limit = {
      type: 'mount:propRefused',
      reqId: '',
      nodeId: 'n1',
      key: 'stack',
      code: 'VALIDATION_ERROR',
      ownership: 'LOCAL',
      usedInCount: 1,
      reason: 'at most 8 preview modifiers per layer',
    } as const
    const retries = [
      () => removeMountStackItem('f1', 'n1', 'p1'),
      () => addMountStackItem('f1', 'n1', 'compose.offset'),
      () => toggleMountStackItem('f1', 'n1', 'p2', false),
      () => reorderMountStack('f1', 'n1', ['p2', 'p1']),
    ]
    let revision = 1
    for (const retry of retries) {
      applyMountMessage('f1', {
        type: 'mount:tree',
        revision: revision++,
        nodes: [node({ stack: [item('p1'), item('p2')] })],
      })
      applyMountMessage('f1', limit)
      expect(useStore.getState().mountFrames.f1!.refusal).toMatchObject({ key: 'stack', nodeId: 'n1' })
      expect(retry()).toBe(true)
      expect(useStore.getState().mountFrames.f1!.refusal).toBeNull()
    }
    // control: a refusal of another node, or of a value, stays until its own retry
    for (const other of [
      { ...limit, nodeId: 'n2' },
      { ...limit, key: 'padding' },
    ]) {
      applyMountMessage('f1', {
        type: 'mount:tree',
        revision: revision++,
        nodes: [node({ stack: [item('p1'), item('p2')] })],
      })
      applyMountMessage('f1', other)
      expect(removeMountStackItem('f1', 'n1', 'p1')).toBe(true)
      expect(useStore.getState().mountFrames.f1!.refusal).toMatchObject({ nodeId: other.nodeId, key: other.key })
    }
  })

  it('RC-197 review: parses Undo depth and preview code from the mount and sends Undo only when there is a step', () => {
    const item = (id: string) => ({
      id,
      catalogId: 'compose.padding',
      name: 'padding',
      category: 'standard' as const,
      args: {},
      enabled: true,
      editable: true,
      preview: true,
    })
    const parsed = parseMountMessage(
      msg('mount:tree', {
        revision: 1,
        nodes: [{ ...node(), stack: [item('p1')], stackCode: 'Modifier.padding(8.dp)', stackUndo: 2 }],
      }),
    )
    expect(parsed).toMatchObject({ nodes: [{ stackCode: 'Modifier.padding(8.dp)', stackUndo: 2 }] })
    const junk = parseMountMessage(
      msg('mount:tree', { revision: 1, nodes: [{ ...node(), stackCode: 7, stackUndo: -1 }] }),
    )
    expect((junk as { nodes: MountNode[] }).nodes[0]).not.toHaveProperty('stackCode')
    expect((junk as { nodes: MountNode[] }).nodes[0]).not.toHaveProperty('stackUndo')
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [node({ stack: [item('p1')] })] })
    post.mockClear()
    expect(undoMountStack('f1', 'n1')).toBe(false)
    applyMountMessage('f1', { type: 'mount:tree', revision: 2, nodes: [node({ stack: [item('p1')], stackUndo: 1 })] })
    applyMountMessage('f1', {
      type: 'mount:propRefused',
      reqId: '',
      nodeId: 'n1',
      key: 'stack',
      code: 'VALIDATION_ERROR',
      ownership: 'LOCAL',
      usedInCount: 1,
      reason: 'x',
    })
    expect(undoMountStack('f1', 'n1')).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:undoStack', nodeId: 'n1' })
    expect(useStore.getState().mountFrames.f1!.refusal).toBeNull()
    const canvas = useStore.getState().canvas
    useStore.setState({ canvas: { ...canvas!, role: 'view' } } as never)
    post.mockClear()
    expect(undoMountStack('f1', 'n1')).toBe(false)
    expect(post).not.toHaveBeenCalled()
    useStore.setState({ canvas })
  })

  describe('RC-197 review r2: acknowledgements', () => {
    const key = 'stack.p1.all'
    const draft = () => useMountDrafts.getState().drafts[mountDraftKey('f1', 'n1', key)]
    const value = () => useStore.getState().mountFrames.f1!.nodes[0]!.props[key]?.value
    const tree = (revision: number, v: number, stackUndo?: number) =>
      applyMountMessage('f1', {
        type: 'mount:tree',
        revision,
        nodes: [
          node({
            ...(stackUndo ? { stackUndo } : {}),
            props: {
              [key]: { label: 'Padding', group: 'size_space', kind: 'number', value: v, unit: 'dp', editable: true },
            },
          }),
        ],
      })
    const ask = (v: number, gesture?: string) => {
      useMountDrafts.getState().setDraft('f1', 'n1', key, String(v))
      expect(setMountProp('f1', 'n1', key, v, false, gesture)).toBeNull()
      return post.mock.calls.at(-1)![0].reqId as string
    }
    const ack = (reqId: string, v: number) =>
      applyMountMessage('f1', { type: 'mount:propApplied', reqId, nodeId: 'n1', key, value: v, elapsedMs: 5 })

    it('P1: a late acknowledgement never overrides a newer tree, and clears only the draft it answers', () => {
      tree(4, 4)
      useStore.getState().patchMountFrame('f1', { selectedId: 'n1' })
      const r16 = ask(16)
      tree(5, 16) // the mount applied 16
      tree(6, 4) // then Undo put back 4
      ack(r16, 16) // and only now the acknowledgement of 16 arrives
      expect(value()).toBe(4)
      expect(useStore.getState().mountFrames.f1!.selectedNode?.props[key]?.value).toBe(4)
      expect(draft()).toBeUndefined()

      const again = ask(16)
      const newer = ask(18)
      tree(7, 16)
      ack(again, 16)
      expect(draft()).toBe('18') // a newer draft outlives an older acknowledgement
      expect(value()).toBe(16)
      tree(8, 18)
      ack(newer, 18)
      expect(draft()).toBeUndefined()
      // control: with no tree since the request, the acknowledgement shows the value at once
      const r20 = ask(20)
      ack(r20, 20)
      expect(value()).toBe(20)
    })

    it('P1 r3: Undo overtakes an acknowledgement with no tree after it: the value stays, its draft still goes', () => {
      tree(4, 4, 1)
      useStore.getState().patchMountFrame('f1', { selectedId: 'n1' })
      const r16 = ask(16)
      expect(undoMountStack('f1', 'n1')).toBe(true)
      /* the mount applied 16, then Undo put back 4; its frame ended as it was, so it sends no tree, only this */
      ack(r16, 16)
      expect(value()).toBe(4)
      expect(useStore.getState().mountFrames.f1!.selectedNode?.props[key]?.value).toBe(4)
      expect(draft()).toBeUndefined()
      // control: an edit asked after the Undo shows on its acknowledgement as before
      const r12 = ask(12)
      ack(r12, 12)
      expect(value()).toBe(12)
    })

    it('P2: shows the value the mount stored and clears the draft that asked for it', () => {
      tree(1, 4)
      ack(ask(4.49), 4.5)
      expect(value()).toBe(4.5)
      expect(draft()).toBeUndefined()
    })

    it('P2: sends a gesture id only for edits of one gesture', () => {
      tree(1, 4)
      ask(5, 'g1')
      expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setProp', key, value: 5, gesture: 'g1' })
      ask(6)
      expect(post.mock.calls.at(-1)![0]).not.toHaveProperty('gesture')
    })
  })

  it('P1 r4: Undo overtakes a stack change with no tree after it: the mount is asked for one and the chip comes back', () => {
    const d3 = {
      id: 'd3',
      catalogId: 'compose.padding',
      name: 'padding',
      category: 'standard' as const,
      args: {},
      enabled: true,
      editable: true,
      preview: true,
    }
    const stack = () => useStore.getState().mountFrames.f1!.nodes[0]!.stack
    const asked = () => post.mock.calls.map(([m]) => (m as { type: string }).type)
    const added = (revision: number) =>
      applyMountMessage('f1', { type: 'mount:tree', revision, nodes: [node({ stack: [d3], stackUndo: 1 })] })
    useStore.getState().patchMountFrame('f1', { selectedId: 'n1' })
    for (const [edit, shown] of [
      [() => toggleMountStackItem('f1', 'n1', 'd3', false), [{ ...d3, enabled: false }]],
      [() => removeMountStackItem('f1', 'n1', 'd3'), []],
    ] as const) {
      added(1)
      expect(edit()).toBe(true)
      expect(stack()).toEqual(shown)
      post.mockClear()
      /* Undo before the mount's next frame: it applies the change and takes it back, so the frame ends as it was and no tree comes */
      expect(undoMountStack('f1', 'n1')).toBe(true)
      expect(asked()).toEqual(['host:undoStack', 'host:requestTree'])
      added(1) // the answer to that request: the same revision, unchanged
      expect(stack()).toEqual([d3])
      expect(useStore.getState().mountFrames.f1!.selectedNode?.stack).toEqual([d3])
    }
    // control: an ordinary Undo after the change's tree arrived asks for nothing more, since the mount sends its own tree
    added(2)
    expect(toggleMountStackItem('f1', 'n1', 'd3', false)).toBe(true)
    applyMountMessage('f1', {
      type: 'mount:tree',
      revision: 3,
      nodes: [node({ stack: [{ ...d3, enabled: false }], stackUndo: 2 })],
    })
    post.mockClear()
    expect(undoMountStack('f1', 'n1')).toBe(true)
    expect(asked()).toEqual(['host:undoStack'])
    added(4)
    expect(stack()).toEqual([d3])
  })

  it('refuses a Design edit or reset from a view-only visitor without reaching the mount (RC-195)', () => {
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [node()] })
    const canvas = useStore.getState().canvas
    useStore.setState({ canvas: { ...canvas!, role: 'view' } } as never)
    const refusal = setMountProp('f1', 'n1', 'padding', 12)
    expect(refusal).toMatchObject({ nodeId: 'n1', key: 'padding', reason: expect.stringMatching(/view only/i) })
    expect(isOwnershipRefusal(refusal!)).toBe(false)
    expect(resetMountProp('f1', 'n1', 'padding')).toBe(false)
    expect(post).not.toHaveBeenCalled()
    expect(useStore.getState().mountFrames.f1!.refusal).toMatchObject({ nodeId: 'n1', key: 'padding' })
    useStore.setState({ canvas })
    expect(setMountProp('f1', 'n1', 'padding', 12)).toBeNull()
    expect(resetMountProp('f1', 'n1', 'padding')).toBe(true)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('allows only an explicitly unlocked shared component, while keeping read-only props locked', () => {
    applyMountMessage('f1', {
      type: 'mount:tree',
      revision: 1,
      nodes: [
        node({ id: 'component', ownership: 'SHARED_COMPONENT' }),
        node({ id: 'token', ownership: 'SHARED_TOKEN' }),
        node({
          id: 'readonly',
          ownership: 'SHARED_COMPONENT',
          props: { padding: { ...node().props.padding!, editable: false } },
        }),
      ],
    })
    expect(setMountProp('f1', 'component', 'padding', 12)).not.toBeNull()
    expect(setMountProp('f1', 'component', 'padding', 12, true)).toBeNull()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'host:setProp', nodeId: 'component', allowShared: true }),
      '*',
    )
    expect(setMountProp('f1', 'token', 'padding', 12, true)).not.toBeNull()
    expect(setMountProp('f1', 'readonly', 'padding', 12, true)).not.toBeNull()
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

    it('publishes confirmed text before notifying draft subscribers', () => {
      const title = node({
        props: { text: { label: 'Text', group: 'text_layout', kind: 'text', value: 'Hello mount', editable: true } },
      })
      applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [title] })
      useStore.getState().patchMountFrame('f1', { selectedId: 'n1', selectedNode: title })
      useMountDrafts.getState().setDraft('f1', 'n1', 'text', 'Edited live')
      setMountProp('f1', 'n1', 'text', 'Edited live')
      const reqId = post.mock.calls.at(-1)![0].reqId as string
      const observed: unknown[] = []
      const unsubscribe = useMountDrafts.subscribe((state) => {
        // This is the value the Inspector reads when its draft disappears.
        observed.push(
          state.drafts[mountDraftKey('f1', 'n1', 'text')] ??
            useStore.getState().mountFrames.f1!.nodes[0]!.props.text?.value,
        )
      })
      try {
        applyMountMessage('f1', {
          type: 'mount:propApplied',
          reqId,
          nodeId: 'n1',
          key: 'text',
          value: 'Edited live',
          elapsedMs: 1,
        })
        expect(observed).toEqual(['Edited live'])
      } finally {
        unsubscribe()
      }
    })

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

    describe('a confirmed Reset clears only the draft the mount refused (RC-269)', () => {
      const prop = node().props.padding!
      /** n1 as the mount reports it: padding a live override at `value`, or back at its inline 8 */
      const tree = (revision: number, live: number | null) =>
        applyMountMessage('f1', {
          type: 'mount:tree',
          revision,
          nodes: [
            node({
              props: {
                ...node().props,
                padding: {
                  ...prop,
                  value: live ?? 8,
                  provenance: {
                    origin: live === null ? 'INLINE_LITERAL' : 'LIVE_OVERRIDE',
                    summary: live === null ? 'Inline' : 'Live edit',
                    chain: [],
                  },
                },
              },
            }),
          ],
        })
      /** accepted 30, then the typed 200 refused by the mount: the field holds the 200 draft */
      const refuse200 = () => {
        tree(1, 30)
        useMountDrafts.getState().setDraft('f1', 'n1', 'padding', '200')
        setMountProp('f1', 'n1', 'padding', 200)
        const reqId = post.mock.calls.at(-1)![0].reqId as string
        applyMountMessage('f1', {
          type: 'mount:propRefused',
          reqId,
          nodeId: 'n1',
          key: 'padding',
          code: 'VALIDATION_ERROR',
          ownership: 'LOCAL',
          usedInCount: 1,
          reason: 'out of range',
        })
        expect(draftOf('padding')).toBe('200')
      }

      it('drops the refused draft once the tree shows the reset, so the field shows the default again', () => {
        refuse200()
        useMountDrafts.getState().setDraft('f1', 'n1', 'color', '#ab')
        expect(resetMountProp('f1', 'n1', 'padding')).toBe(true)
        tree(2, null)
        expect(draftOf('padding')).toBeUndefined()
        expect(useStore.getState().mountFrames.f1!.nodes[0]!.props.padding!.value).toBe(8)
        /* an unrelated draft on the same node stays */
        expect(draftOf('color')).toBe('#ab')
      })

      it('keeps the draft while the reset is unconfirmed, and keeps a newer draft typed after the refusal', () => {
        refuse200()
        resetMountProp('f1', 'n1', 'padding')
        /* a tree that still shows the override is no confirmation (an older frame, or a refused reset) */
        tree(2, 30)
        expect(draftOf('padding')).toBe('200')
        useMountDrafts.getState().setDraft('f1', 'n1', 'padding', '12')
        tree(3, null)
        expect(draftOf('padding')).toBe('12')
      })

      /** the typed `value` sent and refused while the reset is still on its way */
      const refuseAgain = (value: number) => {
        useMountDrafts.getState().setDraft('f1', 'n1', 'padding', String(value))
        setMountProp('f1', 'n1', 'padding', value)
        const reqId = post.mock.calls.at(-1)![0].reqId as string
        applyMountMessage('f1', {
          type: 'mount:propRefused',
          reqId,
          nodeId: 'n1',
          key: 'padding',
          code: 'VALIDATION_ERROR',
          ownership: 'LOCAL',
          usedInCount: 1,
          reason: 'out of range',
        })
      }

      it('keeps a draft refused after the Reset was sent: the reset clears only what was refused before it', () => {
        refuse200()
        resetMountProp('f1', 'n1', 'padding')
        refuseAgain(300)
        tree(2, null)
        expect(draftOf('padding')).toBe('300')
      })

      it('keeps the same value refused again after the Reset was sent', () => {
        refuse200()
        resetMountProp('f1', 'n1', 'padding')
        refuseAgain(200)
        tree(2, null)
        expect(draftOf('padding')).toBe('200')
      })

      it('keeps a draft the mount never refused, and needs a reset for the refused one to go', () => {
        tree(1, 30)
        useMountDrafts.getState().setDraft('f1', 'n1', 'padding', '40')
        resetMountProp('f1', 'n1', 'padding')
        tree(2, null)
        expect(draftOf('padding')).toBe('40')
        refuse200()
        /* without a reset, a tree with no override leaves the refused draft where it is */
        tree(3, null)
        expect(draftOf('padding')).toBe('200')
      })
    })

    it('clears a draft only when it is discarded explicitly', () => {
      useMountDrafts.getState().setDraft('f1', 'n1', 'color', '#12')
      expect(draftOf('color')).toBe('#12')
      useMountDrafts.getState().clearDraft('f1', 'n1', 'color')
      expect(draftOf('color')).toBeUndefined()
    })
  })
})

describe('CHE-12365 badge, source and drafts', () => {
  const ok = {
    label: 'Runtime',
    viewBox: '0 0 12 12',
    paths: [{ d: 'M6 1L11 6 L6 11z', fill: '#3c82f6', stroke: 'currentColor' }],
  }

  it('accepts a clean badge on mount:ready', () => {
    const m = parseMountMessage(msg('mount:ready', { badge: ok }))
    expect(m).toMatchObject({ type: 'mount:ready', badge: { label: 'Runtime', viewBox: '0 0 12 12' } })
  })
  it('drops the whole badge when any path, colour or viewBox is unsafe', () => {
    const bad: unknown[] = [
      { ...ok, paths: [{ d: 'M0 0 <script>alert(1)</script>' }] },
      { ...ok, paths: [{ d: 'M0 0L1 1', fill: 'url(#x)' }] },
      { ...ok, paths: [{ d: 'M0 0L1 1', stroke: 'red; x' }] },
      { ...ok, paths: [{ d: 'javascript:alert(1)' }] },
      { ...ok, paths: [{ d: 'M0 0"onload="x' }] },
      { ...ok, viewBox: '0 0 12 12" onload="x' },
      { ...ok, paths: [] },
      { ...ok, paths: [{ d: 'M0 0'.padEnd(5000, '1') }] },
      { ...ok, label: 'x'.repeat(200) },
      { ...ok, paths: 'M0 0' },
    ]
    for (const badge of bad) {
      const m = parseMountMessage(msg('mount:ready', { badge }))
      expect(m).toMatchObject({ type: 'mount:ready' })
      expect(m).not.toHaveProperty('badge')
    }
  })
  it('parses mount:source and the apply answers', () => {
    const src = { filePath: 'a/B.txt', language: 'text', content: 'x', highlightLine: 3, sha256: 's1', readOnly: false }
    expect(parseMountMessage(msg('mount:source', src))).toMatchObject({ type: 'mount:source', highlightLine: 3 })
    expect(parseMountMessage(msg('mount:source', { ...src, highlightLine: 0 }))).toMatchObject({ highlightLine: null })
    expect(parseMountMessage(msg('mount:source', { ...src, content: 5 }))).toBeNull()
    expect(parseMountMessage(msg('mount:sourceApplied', { reqId: 'r', filePath: 'a', sha256: 's2' }))).toMatchObject({
      type: 'mount:sourceApplied',
    })
    expect(parseMountMessage(msg('mount:sourceError', { reqId: 'r', message: 'nope' }))).toMatchObject({
      type: 'mount:sourceError',
      message: 'nope',
    })
    expect(parseMountMessage(msg('mount:sourceApplied', { reqId: 'r' }))).toBeNull()
    expect(parseMountMessage(msg('mount:sourceApplied', { reqId: 'r', filePath: 'a', newSha256: 's3' }))).toMatchObject(
      {
        type: 'mount:sourceApplied',
        sha256: 's3',
      },
    )
  })

  it('applySource sends host:applySource with the base sha, tracks status, and keeps the draft until confirmed', () => {
    resetMountBridgeForTests()
    useStore.setState({ mountFrames: { f: emptyMountState('https://x.test') } })
    const post = vi.fn()
    registerMountWindow('f', { postMessage: post } as unknown as Window)
    applyMountMessage(
      'f',
      parseMountMessage(
        msg('mount:source', {
          filePath: 'a.txt',
          language: 'text',
          content: 'old',
          highlightLine: 1,
          sha256: 'h0',
          readOnly: false,
        }),
      )!,
    )
    useMountDrafts.getState().setSourceDraft('f', 'a.txt', 'new')
    expect(applyMountSource('f', 'new')).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      type: 'host:applySource',
      filePath: 'a.txt',
      content: 'new',
      baseSha256: 'h0',
    })
    expect(useStore.getState().mountFrames.f!.sourceStatus).toBe('applying')
    const reqId = post.mock.calls.at(-1)![0].reqId
    applyMountMessage('f', { type: 'mount:sourceError', reqId, filePath: 'a.txt', message: 'bad' })
    expect(useStore.getState().mountFrames.f).toMatchObject({ sourceStatus: 'error', sourceMessage: 'bad' })
    expect(useMountDrafts.getState().sources[mountSourceKey('f', 'a.txt')]).toBe('new')
    applyMountSource('f', 'new')
    const req2 = post.mock.calls.at(-1)![0].reqId
    applyMountMessage('f', { type: 'mount:sourceApplied', reqId: req2, filePath: 'a.txt', sha256: 'h1' })
    expect(useStore.getState().mountFrames.f!.source).toMatchObject({ content: 'new', sha256: 'h1' })
    expect(useStore.getState().mountFrames.f!.sourceStatus).toBe('applied')
    expect(useMountDrafts.getState().sources[mountSourceKey('f', 'a.txt')]).toBeUndefined()
  })
  it.each([
    ['an Apply click', false],
    ['a live send (RC-436)', true],
  ])(
    'RC-199: after a render failure of %s the Code tab reads the source again and retries from another layer',
    (_, auto) => {
      resetMountBridgeForTests()
      vi.useFakeTimers()
      onTestFinished(() => void vi.useRealTimers())
      useStore.setState({ mountFrames: { f: emptyMountState('https://x.test') } })
      const post = vi.fn()
      registerMountWindow('f', { postMessage: post } as unknown as Window)
      const serve = (reqId: string, nodeId: string, content: string, sha256: string) =>
        applyMountMessage(
          'f',
          parseMountMessage(
            msg('mount:source', {
              reqId,
              nodeId,
              filePath: 'a.kt',
              language: 'kotlin',
              content,
              highlightLine: 1,
              sha256,
              readOnly: false,
            }),
          )!,
        )
      const lastOf = (type: string) =>
        post.mock.calls
          .map((c) => c[0])
          .filter((m) => m.type === type)
          .at(-1)
      requestMountSource('f', { nodeId: 'D7' })
      serve(lastOf('host:requestSource').reqId, 'D7', 'old', 'h0')
      useMountDrafts.getState().setSourceDraft('f', 'a.kt', 'new', useStore.getState().mountFrames.f!.source!)
      /* typed text sends itself after a pause; a click sends at once */
      if (auto) {
        queueMountSource('f')
        vi.advanceTimersByTime(150)
      } else applyMountSource('f', 'new')
      const apply = lastOf('host:applySource')
      /* D3 is picked while the Apply waits for its frame: the mount serves the draft it has not drawn yet */
      requestMountSource('f', { nodeId: 'D3' })
      serve(lastOf('host:requestSource').reqId, 'D3', 'new', 'h1')
      const asks = post.mock.calls.filter((c) => c[0].type === 'host:requestSource').length
      applyMountMessage(
        'f',
        parseMountMessage(
          msg('mount:sourceError', {
            reqId: apply.reqId,
            filePath: 'a.kt',
            code: 'RENDER_FAILED',
            message: 'did not draw',
          }),
        )!,
      )
      const again = lastOf('host:requestSource')
      expect(post.mock.calls.filter((c) => c[0].type === 'host:requestSource')).toHaveLength(asks + 1)
      expect(again).toMatchObject({ nodeId: 'D3' })
      /* the mount put the last good code back */
      serve(again.reqId, 'D3', 'old', 'h0')
      vi.advanceTimersByTime(1000)
      const f = useStore.getState().mountFrames.f!
      expect(f).toMatchObject({ sourceStatus: 'error', sourceMessage: 'did not draw' })
      expect(f.source).toMatchObject({ content: 'old', sha256: 'h0', nodeId: 'D3' })
      expect(useMountDrafts.getState().sources[mountSourceKey('f', 'a.kt')]).toBe('new')
      expect(applyMountSource('f', 'new')).toBe(true)
      expect(lastOf('host:applySource')).toMatchObject({ content: 'new', baseSha256: 'h0' })
    },
  )
  it.each([
    ['the pause ends before the failure', 150],
    ['the pause ends while the source is read again', 0],
  ])('RC-199: text typed behind a failed render waits for the source read, then goes (%s)', (_, pause) => {
    resetMountBridgeForTests()
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    useStore.setState({ mountFrames: { f: emptyMountState('https://x.test') } })
    const post = vi.fn()
    registerMountWindow('f', { postMessage: post } as unknown as Window)
    const asked = (type: string) => post.mock.calls.map((c) => c[0]).filter((m) => m.type === type)
    const serve = (nodeId: string, content: string, sha256: string) =>
      applyMountMessage(
        'f',
        parseMountMessage(
          msg('mount:source', {
            reqId: asked('host:requestSource').at(-1)!.reqId,
            nodeId,
            filePath: 'a.kt',
            language: 'kotlin',
            content,
            highlightLine: 1,
            sha256,
            readOnly: false,
          }),
        )!,
      )
    const type = (text: string) => {
      useMountDrafts.getState().setSourceDraft('f', 'a.kt', text, useStore.getState().mountFrames.f!.source!)
      queueMountSource('f')
    }
    requestMountSource('f', { nodeId: 'D7' })
    serve('D7', 'old', 'h0')
    type('v1')
    vi.advanceTimersByTime(150)
    const first = asked('host:applySource')[0]!
    requestMountSource('f', { nodeId: 'D3' })
    serve('D3', 'v1', 'h1')
    type('v2')
    vi.advanceTimersByTime(pause)
    applyMountMessage(
      'f',
      parseMountMessage(
        msg('mount:sourceError', {
          reqId: first.reqId,
          filePath: 'a.kt',
          code: 'RENDER_FAILED',
          message: 'did not draw',
        }),
      )!,
    )
    vi.advanceTimersByTime(150)
    /* the digest of the rolled-back source is not known yet */
    expect(asked('host:applySource')).toHaveLength(1)
    expect(useStore.getState().mountFrames.f!.sourceMessage).toBe('did not draw')
    serve('D3', 'old', 'h0')
    expect(asked('host:applySource')).toHaveLength(2)
    expect(asked('host:applySource')[1]).toMatchObject({ content: 'v2', baseSha256: 'h0' })
  })
  it('RC-199: a failed read after a failed render does not hold typed text for ever', () => {
    resetMountBridgeForTests()
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    useStore.setState({ mountFrames: { f: emptyMountState('https://x.test') } })
    const post = vi.fn()
    registerMountWindow('f', { postMessage: post } as unknown as Window)
    const asked = (type: string) => post.mock.calls.map((c) => c[0]).filter((m) => m.type === type)
    const fail = (reqId: string, code: string) =>
      applyMountMessage(
        'f',
        parseMountMessage(msg('mount:sourceError', { reqId, filePath: 'a.kt', code, message: 'no' }))!,
      )
    requestMountSource('f', { nodeId: 'D7' })
    applyMountMessage('f', {
      type: 'mount:source',
      reqId: asked('host:requestSource')[0]!.reqId,
      filePath: 'a.kt',
      language: 'kotlin',
      content: 'old',
      highlightLine: 1,
      sha256: 'h0',
      readOnly: false,
    })
    useMountDrafts.getState().setSourceDraft('f', 'a.kt', 'v1', useStore.getState().mountFrames.f!.source!)
    queueMountSource('f')
    vi.advanceTimersByTime(150)
    useMountDrafts.getState().setSourceDraft('f', 'a.kt', 'v2', useStore.getState().mountFrames.f!.source!)
    queueMountSource('f')
    vi.advanceTimersByTime(150)
    fail(asked('host:applySource')[0]!.reqId, 'RENDER_FAILED')
    expect(asked('host:applySource')).toHaveLength(1)
    fail(asked('host:requestSource').at(-1)!.reqId, 'NO_SOURCE')
    expect(asked('host:applySource')).toHaveLength(2)
  })
  it('RC-199 control: a refused Apply changed nothing on the mount, so it asks for no source', () => {
    resetMountBridgeForTests()
    useStore.setState({ mountFrames: { f: emptyMountState('https://x.test') } })
    const post = vi.fn()
    registerMountWindow('f', { postMessage: post } as unknown as Window)
    requestMountSource('f', { nodeId: 'D7' })
    const ask = post.mock.calls.at(-1)![0]
    applyMountMessage(
      'f',
      parseMountMessage(
        msg('mount:source', {
          reqId: ask.reqId,
          nodeId: 'D7',
          filePath: 'a.kt',
          language: 'kotlin',
          content: 'old',
          highlightLine: 1,
          sha256: 'h0',
          readOnly: false,
        }),
      )!,
    )
    applyMountSource('f', 'x')
    const apply = post.mock.calls.at(-1)![0]
    applyMountMessage(
      'f',
      parseMountMessage(
        msg('mount:sourceError', {
          reqId: apply.reqId,
          filePath: 'a.kt',
          code: 'UNSUPPORTED_EDIT',
          message: 'needs a build',
        }),
      )!,
    )
    expect(post.mock.calls.filter((c) => c[0].type === 'host:requestSource')).toHaveLength(1)
    expect(useStore.getState().mountFrames.f).toMatchObject({ sourceStatus: 'error', sourceMessage: 'needs a build' })
  })
  it('a read-only source never reaches the mount', () => {
    resetMountBridgeForTests()
    useStore.setState({
      mountFrames: {
        f: {
          ...emptyMountState('https://x.test'),
          source: { filePath: 'a', language: 't', content: 'c', highlightLine: null, sha256: 'h', readOnly: true },
        },
      },
    })
    const post = vi.fn()
    registerMountWindow('f', { postMessage: post } as unknown as Window)
    expect(applyMountSource('f', 'x')).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })

  it('mountTextPropKey finds the editable text prop of a LOCAL node only', () => {
    const t = node({
      props: { text: { label: 'Text', group: 'text_layout', kind: 'text', value: 'a', editable: true } },
    })
    expect(mountTextPropKey(t)).toBe('text')
    expect(mountTextPropKey({ ...t, ownership: 'SHARED_COMPONENT' })).toBeNull()
    expect(mountTextPropKey(node())).toBeNull()
    expect(mountTextPropKey(null)).toBeNull()
  })
})

describe('CHE-12365 addendum: provenance and refusal code', () => {
  const base = { label: 'Padding', group: 'size_space', kind: 'number', value: 8, editable: true }
  const parseProps = (props: unknown) =>
    parseMountNode({
      id: 'a',
      name: 'a',
      kind: 'box',
      bounds: { x: 0, y: 0, width: 1, height: 1 },
      ownership: 'LOCAL',
      usedInCount: 1,
      props,
      children: [],
    })

  it('keeps a well-formed provenance chain and the slider span', () => {
    const n = parseProps({
      padding: {
        ...base,
        sliderMax: 48,
        provenance: {
          origin: 'LIVE_OVERRIDE',
          summary: 's',
          overriddenFrom: 8,
          chain: [
            { origin: 'LIVE_OVERRIDE', label: 'Live', value: 30, active: true },
            { origin: 'INLINE_LITERAL', label: 'Inline', value: 8, active: false, reason: 'live edit' },
            { origin: 'BOGUS', label: 'x', value: 1, active: false },
          ],
        },
      },
    })!
    expect(n.props.padding!.sliderMax).toBe(48)
    expect(n.props.padding!.provenance!.chain).toHaveLength(2)
    expect(n.props.padding!.provenance!.chain[1]!.reason).toBe('live edit')
  })

  it('accepts a layer named by summary instead of label', () => {
    const n = parseProps({
      padding: {
        ...base,
        provenance: {
          origin: 'LIVE_OVERRIDE',
          summary: 's',
          chain: [
            { origin: 'LIVE_OVERRIDE', summary: 'Live edit', value: 30, active: true },
            { origin: 'INLINE_LITERAL', value: 8, active: false },
          ],
        },
      },
    })!
    const chain = n.props.padding!.provenance!.chain
    expect(chain).toHaveLength(1)
    expect(chain[0]!.label).toBe('Live edit')
  })

  it('drops a malformed provenance but keeps the prop, and caps the chain', () => {
    const bad = parseProps({ padding: { ...base, provenance: { origin: 'NOPE', summary: 's', chain: [] } } })!
    expect(bad.props.padding!.provenance).toBeUndefined()
    const chain = Array.from({ length: 30 }, () => ({ origin: 'INHERITED', label: 'l', value: 1, active: false }))
    const capped = parseProps({ padding: { ...base, provenance: { origin: 'INHERITED', summary: 's', chain } } })!
    expect(capped.props.padding!.provenance!.chain.length).toBeLessThanOrEqual(8)
  })

  it('parses the refusal code and tells ownership refusals from validation errors', () => {
    const msg = (code?: string) =>
      parseMountMessage({
        protocol: 'doop-mount/v1',
        type: 'mount:propRefused',
        reqId: 'r',
        nodeId: 'a',
        key: 'k',
        ownership: 'LOCAL',
        usedInCount: 1,
        reason: 'out of range',
        code,
      }) as never as MountRefusal
    expect(msg('VALIDATION_ERROR').code).toBe('VALIDATION_ERROR')
    expect(msg('weird').code).toBeUndefined()
    expect(isOwnershipRefusal(msg('VALIDATION_ERROR'))).toBe(false)
    expect(isOwnershipRefusal(msg())).toBe(false)
    expect(isOwnershipRefusal({ ...msg(), code: 'OWNERSHIP_LOCKED' } as never)).toBe(true)
    expect(isOwnershipRefusal({ ...msg(), ownership: 'SHARED_COMPONENT' } as never)).toBe(true)
  })
})

describe('CHE-12383 diff, capabilities, env/playback and inline canvas text edit', () => {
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

  it('stores diff from mount:sourceApplied and clears it on a new apply or new file', () => {
    applyMountMessage(
      'f1',
      parseMountMessage(
        msg('mount:source', {
          filePath: 'a.txt',
          language: 'text',
          content: 'line 1\nline 2\n',
          highlightLine: 2,
          sha256: 'h0',
          readOnly: false,
        }),
      )!,
    )
    expect(applyMountSource('f1', 'line 1\nupdated\n')).toBe(true)
    const reqId = post.mock.calls.at(-1)![0].reqId as string
    const applied = parseMountMessage(
      msg('mount:sourceApplied', {
        reqId,
        filePath: 'a.txt',
        newSha256: 'h1',
        diff: '@@ -1,2 +1,2 @@\n line 1\n-line 2\n+updated',
      }),
    )!
    expect(applied).toMatchObject({
      type: 'mount:sourceApplied',
      sha256: 'h1',
      diff: '@@ -1,2 +1,2 @@\n line 1\n-line 2\n+updated',
    })
    applyMountMessage('f1', applied)
    expect(useStore.getState().mountFrames.f1!.sourceDiff).toContain('+updated')

    /* a new apply attempt clears the old diff */
    expect(applyMountSource('f1', 'line 1\nnext\n')).toBe(true)
    expect(useStore.getState().mountFrames.f1!.sourceDiff).toBeNull()
  })

  it('parses capabilities, env and playback on mount:ready and fails closed when unadvertised', () => {
    expect(setMountEnv('f1', { theme: 'dark' })).toBe(false)
    expect(setMountPlayback('f1', { paused: true })).toBe(false)
    expect(post).not.toHaveBeenCalled()

    const ready = parseMountMessage(
      msg('mount:ready', {
        preview: 'p',
        viewport: { width: 400, height: 300 },
        capabilities: ['env', 'unknown', 'playback', 'env'],
        env: { theme: 'dark', fontScale: 1.25 },
        playback: { paused: true, rate: 0.5, frameTimeMs: 32 },
      }),
    )!
    expect(ready).toMatchObject({
      type: 'mount:ready',
      capabilities: ['env', 'playback'],
      env: { theme: 'dark', fontScale: 1.25 },
      playback: { paused: true, rate: 0.5, frameTimeMs: 32 },
    })
    applyMountMessage('f1', ready)
    post.mockClear()

    expect(setMountEnv('f1', { theme: 'light', fontScale: 1.5 })).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      protocol: MOUNT_PROTOCOL,
      frameId: 'f1',
      type: 'host:setEnv',
      theme: 'light',
      fontScale: 1.5,
    })
    expect(useStore.getState().mountFrames.f1!.env).toEqual({ theme: 'light', fontScale: 1.5 })

    applyMountMessage('f1', parseMountMessage(msg('mount:env', { theme: 'dark', fontScale: 0.85 }))!)
    expect(useStore.getState().mountFrames.f1!.env).toEqual({ theme: 'dark', fontScale: 0.85 })

    expect(setMountPlayback('f1', { paused: false, rate: 0.25 })).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      protocol: MOUNT_PROTOCOL,
      frameId: 'f1',
      type: 'host:setPlayback',
      paused: false,
      rate: 0.25,
    })
    expect(setMountPlayback('f1', { stepMs: 16 })).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setPlayback', stepMs: 16 })
    expect(setMountPlayback('f1', { reset: true })).toBe(true)
    expect(post.mock.calls.at(-1)![0]).toMatchObject({ type: 'host:setPlayback', reset: true })

    applyMountMessage('f1', parseMountMessage(msg('mount:playback', { paused: true, rate: 1, frameTimeMs: 160 }))!)
    expect(useStore.getState().mountFrames.f1!.playback).toEqual({ paused: true, rate: 1, frameTimeMs: 160 })
  })

  it('manages direct canvas inline text edit lifecycle: live setProp, Enter commit, Escape cancel & restore', () => {
    const textNode = node({
      id: 'title',
      props: {
        text: { label: 'Text', group: 'text_layout', kind: 'text', value: 'Original', editable: true },
      },
    })
    const sharedNode = node({
      id: 'cta',
      ownership: 'SHARED_COMPONENT',
      usedInCount: 4,
      props: {
        text: { label: 'Text', group: 'text_layout', kind: 'text', value: 'Shared', editable: false },
      },
    })
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [textNode, sharedNode] })

    /* refused on non-LOCAL node */
    applyMountMessage('f1', { type: 'mount:selection', nodeId: 'cta' })
    expect(startMountInlineTextEdit('f1')).toBe(false)
    expect(useStore.getState().mountFrames.f1!.inlineEdit).toBeNull()

    /* starts on selected LOCAL text node */
    applyMountMessage('f1', { type: 'mount:selection', nodeId: 'title' })
    post.mockClear()
    expect(startMountInlineTextEdit('f1')).toBe(true)
    expect(useStore.getState().mountFrames.f1!.inlineEdit).toEqual({
      nodeId: 'title',
      propKey: 'text',
      initialValue: 'Original',
      value: 'Original',
    })

    /* live typing dispatches host:setProp and records draft */
    updateMountInlineTextEdit('f1', 'Live draft')
    expect(useStore.getState().mountFrames.f1!.inlineEdit?.value).toBe('Live draft')
    expect(useMountDrafts.getState().drafts[mountDraftKey('f1', 'title', 'text')]).toBe('Live draft')
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      type: 'host:setProp',
      nodeId: 'title',
      key: 'text',
      value: 'Live draft',
    })

    /* Escape cancels, clears draft, and restores initialValue via host:setProp */
    cancelMountInlineTextEdit('f1')
    expect(useStore.getState().mountFrames.f1!.inlineEdit).toBeNull()
    expect(useMountDrafts.getState().drafts[mountDraftKey('f1', 'title', 'text')]).toBeUndefined()
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      type: 'host:setProp',
      nodeId: 'title',
      key: 'text',
      value: 'Original',
    })

    /* Enter commits and closes inlineEdit */
    expect(startMountInlineTextEdit('f1')).toBe(true)
    updateMountInlineTextEdit('f1', 'Committed')
    commitMountInlineTextEdit('f1')
    expect(useStore.getState().mountFrames.f1!.inlineEdit).toBeNull()
    expect(post.mock.calls.at(-1)![0]).toMatchObject({
      type: 'host:setProp',
      nodeId: 'title',
      key: 'text',
      value: 'Committed',
    })
  })
})

describe('CHE-13065 per-frame crop controller and capture modes', () => {
  type Sent = Record<string, unknown>
  let posts: Record<string, Sent[]>
  const win = (id: string) =>
    ({
      postMessage: (m: Sent) => {
        ;(posts[id] ??= []).push(m)
      },
    }) as unknown as Window
  const crop = (over: Record<string, number> = {}) => ({
    x: 100,
    y: 50,
    width: 400,
    height: 300,
    scale: 4,
    baseWidth: 2000,
    baseHeight: 1500,
    ...over,
  })
  const mountFrame = (caps: ('viewportCrop' | 'playback')[] = ['viewportCrop']) => ({
    ...emptyMountState('https://x.test/m'),
    capabilities: caps,
  })
  const types = (id: string) =>
    (posts[id] ?? []).map((m) => (m.type === 'host:setViewportCrop' ? `crop:${m.crop ? 'on' : 'off'}` : m.type))
  const cropPosts = (id: string) => (posts[id] ?? []).filter((m) => m.type === 'host:setViewportCrop')
  const applied = (id: string) => useStore.getState().mountFrames[id]?.appliedCrop
  const answer = (id: string, reqType = 'host:captureSnapshot') => {
    const ask = (posts[id] ?? []).filter((m) => m.type === reqType).at(-1)!
    applyMountMessage(id, { type: 'mount:snapshot', reqId: ask.reqId as string, png: btoa('P'), width: 1, height: 1 })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('devicePixelRatio', 1)
    posts = {}
    resetMountBridgeForTests()
    registerMountWindow('a', win('a'))
    registerMountWindow('b', win('b'))
    useStore.setState({ mountFrames: { a: mountFrame(), b: mountFrame() }, selectedId: null })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('does not post a crop to a mount without viewportCrop', () => {
    useStore.setState({ mountFrames: { a: mountFrame(['playback']) } })
    expect(setMountViewportCrop('a', crop())).toBe(false)
    expect(posts.a).toBeUndefined()
    expect(applied('a')).toBeNull()
  })

  it('posts a valid crop and mirrors it in appliedCrop; returns true only when it posted', () => {
    expect(setMountViewportCrop('a', crop())).toBe(true)
    expect(types('a')).toEqual(['crop:on'])
    expect(applied('a')).toEqual(crop())
    /* the same crop again posts nothing */
    expect(setMountViewportCrop('a', crop())).toBe(false)
    expect(cropPosts('a')).toHaveLength(1)
    expect(setMountViewportCrop('a', null)).toBe(true)
    expect(applied('a')).toBeNull()
    expect(setMountViewportCrop('a', null)).toBe(false)
  })

  it('never posts the geometry-only soft flag', () => {
    setMountViewportCrop('a', { ...crop(), soft: true } as never)
    expect(Object.keys(cropPosts('a')[0]!.crop as object).sort()).toEqual(
      ['baseHeight', 'baseWidth', 'height', 'scale', 'width', 'x', 'y'].sort(),
    )
  })

  it('refuses a crop with a bad base size and keeps the old state', () => {
    expect(setMountViewportCrop('a', crop({ baseWidth: 300 }))).toBe(false)
    expect(setMountViewportCrop('a', crop({ baseHeight: 0 }))).toBe(false)
    expect(setMountViewportCrop('a', crop({ baseWidth: Number.NaN }))).toBe(false)
    const { baseHeight: _h, ...onlyWidth } = crop()
    expect(setMountViewportCrop('a', onlyWidth)).toBe(false)
    expect(setMountViewportCrop('a', crop({ scale: 17 }))).toBe(false)
    expect(setMountViewportCrop('a', crop({ scale: 1.05 }))).toBe(true)
    expect(setMountViewportCrop('a', { x: 0, y: 0, width: 10, height: 10, scale: 2 })).toBe(true)
  })

  describe('48 MP budget', () => {
    const big = () =>
      crop({ width: 1500, height: 1500, scale: 4, baseWidth: 6000, baseHeight: 6000 }) /* 36 MP at dpr 1 */

    it('refuses the second frame over budget and grants it once the first clears', () => {
      expect(setMountViewportCrop('a', big())).toBe(true)
      expect(setMountViewportCrop('b', big())).toBe(false)
      expect(posts.b).toBeUndefined()
      expect(applied('b')).toBeNull()
      expect(setMountViewportCrop('a', null)).toBe(true)
      /* b's wanted crop is posted as soon as the room is free */
      expect(types('b')).toEqual(['crop:on'])
      expect(applied('b')).toEqual(big())
    })

    it('marks a frame the budget refused as cropDenied, and clears it when the crop is posted, dropped or reset', () => {
      const denied = (id: string) => useStore.getState().mountFrames[id]!.cropDenied
      expect(setMountViewportCrop('a', big())).toBe(true)
      expect(denied('a')).toBe(false)
      expect(setMountViewportCrop('b', big())).toBe(false)
      expect(denied('b')).toBe(true)
      /* room frees: b is posted and no longer denied */
      expect(setMountViewportCrop('a', null)).toBe(true)
      expect(denied('b')).toBe(false)
      /* denied again, then the hook drops its ask (zoom back to 100%) */
      expect(setMountViewportCrop('a', big())).toBe(false)
      expect(denied('a')).toBe(true)
      expect(setMountViewportCrop('a', null)).toBe(false)
      expect(denied('a')).toBe(false)
      /* denied, then the frame reloads */
      expect(setMountViewportCrop('a', big())).toBe(false)
      expect(denied('a')).toBe(true)
      registerMountWindow('a', win('a'))
      expect(denied('a')).toBe(false)
    })

    it('clears a stale crop when a bigger one is refused, and posts the wanted one when room frees', () => {
      const small = () => crop({ width: 500, height: 500, scale: 4, baseWidth: 6000, baseHeight: 6000 }) /* 4 MP */
      const wide = () => crop({ width: 1000, height: 1000, scale: 4, baseWidth: 6000, baseHeight: 6000 }) /* 16 MP */
      expect(setMountViewportCrop('b', small())).toBe(true)
      expect(setMountViewportCrop('a', big())).toBe(true)
      /* b asks for more than the budget leaves: refused, and its old 500-wide crop must not stay on the wire */
      expect(setMountViewportCrop('b', wide())).toBe(false)
      expect(types('b')).toEqual(['crop:on', 'crop:off'])
      expect(applied('b')).toBeNull()
      /* a shrinks to 4 MP: b gets its wanted 1000-wide crop without asking again */
      expect(setMountViewportCrop('a', small())).toBe(true)
      expect(applied('b')).toEqual(wide())
      expect(types('b')).toEqual(['crop:on', 'crop:off', 'crop:on'])
    })

    it('retries waiting frames selected-first when a replacement frees room', () => {
      const small = () => crop({ width: 500, height: 500, scale: 4, baseWidth: 6000, baseHeight: 6000 })
      useStore.setState({
        mountFrames: { a: mountFrame(), b: mountFrame(), c: mountFrame() },
      })
      registerMountWindow('c', win('c'))
      expect(setMountViewportCrop('a', big())).toBe(true)
      expect(setMountViewportCrop('b', big())).toBe(false)
      expect(setMountViewportCrop('c', big())).toBe(false)
      useStore.setState({ selectedId: 'c' })
      expect(setMountViewportCrop('a', small())).toBe(true)
      expect(applied('c')).toEqual(big())
      expect(applied('b')).toBeNull()
    })

    it('counts device pixels: the same crop at 2 dpr costs four times as much', () => {
      vi.stubGlobal('devicePixelRatio', 2)
      expect(
        setMountViewportCrop('a', crop({ width: 1000, height: 1000, scale: 4, baseWidth: 6000, baseHeight: 6000 })),
      ).toBe(false)
      expect(
        setMountViewportCrop('a', crop({ width: 500, height: 500, scale: 4, baseWidth: 6000, baseHeight: 6000 })),
      ).toBe(true)
    })

    it('gives the selected frame its room first by clearing the others', () => {
      expect(setMountViewportCrop('a', big())).toBe(true)
      useStore.setState({ selectedId: 'b' })
      expect(setMountViewportCrop('b', big())).toBe(true)
      expect(types('a')).toEqual(['crop:on', 'crop:off'])
      expect(applied('a')).toBeNull()
      expect(applied('b')).toEqual(big())
      /* a keeps wanting its crop and gets it back when b lets go */
      setMountViewportCrop('b', null)
      expect(applied('a')).toEqual(big())
    })

    describe('RC-249 review: the budget charges the window a crop is drawn in', () => {
      /* two 360x810 mounts at 3.1x on a 2560x1440 stage at 2 dpr: the stable window is 3328x2003 css px, 26.66 MP */
      const stage = { width: 2560, height: 1440 }
      const window = { width: 3328, height: 2003 }
      const frame = { baseWidth: 360, baseHeight: 810 }
      const partial = (over: Record<string, number> = {}) => ({
        x: 0,
        y: 100,
        width: 360,
        height: 584,
        scale: 3.1,
        ...frame,
        ...over,
      }) /* 8.08 MP at 2 dpr */
      const whole = () => ({ x: 0, y: 0, width: 360, height: 810, scale: 3.1, ...frame }) /* 11.21 MP */
      const dpr2 = (px: number) => px * 4
      const allocated = (id: string) => {
        const st = useStore.getState().mountFrames[id]!
        const c = st.appliedCrop
        if (!c) return 0
        const cropPx = dpr2(c.width * c.height * c.scale * c.scale)
        return st.cropWindow ? Math.max(cropPx, dpr2(st.cropWindow.width * st.cropWindow.height)) : cropPx
      }
      const total = (...ids: string[]) => ids.reduce((sum, id) => sum + allocated(id), 0)
      const cropWindow = (id: string) => useStore.getState().mountFrames[id]!.cropWindow ?? null
      const denied = (id: string) => useStore.getState().mountFrames[id]!.cropDenied
      beforeEach(() => vi.stubGlobal('devicePixelRatio', 2))

      it.each([
        ['partial crops', partial],
        ['whole-frame crops', whole],
      ])('keeps two frames with %s under 48 MP: the second draws in a window of its crop size', (_, make) => {
        expect(setMountViewportCrop('a', make(), stage)).toBe(true)
        expect(cropWindow('a')).toEqual(window)
        expect(setMountViewportCrop('b', make(), stage)).toBe(true)
        expect(cropWindow('b')).toBeNull()
        expect(denied('a')).toBe(false)
        expect(denied('b')).toBe(false)
        expect(applied('b')).toEqual(make())
        expect(total('a', 'b')).toBeLessThanOrEqual(MOUNT_CROP_BUDGET_PX)
      })

      it('narrows the other windows to their crops before refusing a crop', () => {
        useStore.setState({ mountFrames: { a: mountFrame(), b: mountFrame(), c: mountFrame() } })
        registerMountWindow('c', win('c'))
        const tall = partial({ y: 0, height: 810, width: 360, scale: 4.2 }) /* 20.57 MP */
        expect(setMountViewportCrop('a', partial(), stage)).toBe(true)
        expect(setMountViewportCrop('b', partial(), stage)).toBe(true)
        expect(setMountViewportCrop('c', tall, stage)).toBe(true)
        expect(cropWindow('a')).toBeNull()
        expect(denied('c')).toBe(false)
        expect(total('a', 'b', 'c')).toBeLessThanOrEqual(MOUNT_CROP_BUDGET_PX)
        /* c lets go: a and b keep their crop-sized windows, which the budget already charged */
        expect(setMountViewportCrop('c', null)).toBe(true)
        expect(total('a', 'b')).toBeLessThanOrEqual(MOUNT_CROP_BUDGET_PX)
      })

      it('grants the window again once the room frees', () => {
        expect(setMountViewportCrop('a', partial(), stage)).toBe(true)
        expect(setMountViewportCrop('b', partial(), stage)).toBe(true)
        expect(setMountViewportCrop('a', null)).toBe(true)
        expect(setMountViewportCrop('b', partial({ y: 120 }), stage)).toBe(true)
        expect(cropWindow('b')).toEqual(window)
      })
    })

    it('never grants a single crop bigger than the whole budget', () => {
      useStore.setState({ selectedId: 'a' })
      expect(
        setMountViewportCrop('a', crop({ width: 3000, height: 3000, scale: 4, baseWidth: 6000, baseHeight: 6000 })),
      ).toBe(false)
      expect(posts.a).toBeUndefined()
    })
  })

  describe('fullFrame (export lease)', () => {
    it('posts crop off, captures, then restores the crop on the reply', async () => {
      setMountViewportCrop('a', crop())
      posts.a = []
      const p = requestMountSnapshot('a', 2, undefined, 'fullFrame')
      expect(types('a')).toEqual(['crop:off', 'host:captureSnapshot'])
      expect(applied('a')).toBeNull()
      answer('a')
      expect((await p)?.size).toBe(1)
      expect(types('a')).toEqual(['crop:off', 'host:captureSnapshot', 'crop:on'])
      expect(applied('a')).toEqual(crop())
    })

    it('posts no crop message when nothing was cropped', async () => {
      const p = requestMountSnapshot('a', 1, undefined, 'fullFrame')
      answer('a')
      await p
      expect(types('a')).toEqual(['host:captureSnapshot'])
    })

    it('restores exactly one crop, the latest wanted, when the reply is late', async () => {
      setMountViewportCrop('a', crop())
      posts.a = []
      const p = requestMountSnapshot('a', 2, undefined, 'fullFrame')
      await vi.advanceTimersByTimeAsync(3000)
      expect(setMountViewportCrop('a', crop({ x: 200 }))).toBe(false)
      expect(setMountViewportCrop('a', crop({ x: 300 }))).toBe(false)
      expect(cropPosts('a')).toHaveLength(1)
      answer('a')
      await p
      const crops = cropPosts('a')
      expect(crops).toHaveLength(2)
      expect(crops[1]!.crop).toMatchObject({ x: 300 })
      expect(applied('a')).toMatchObject({ x: 300 })
    })

    it('restores the latest crop after the 8 s timeout and resolves null', async () => {
      setMountViewportCrop('a', crop())
      const p = requestMountSnapshot('a', 2, undefined, 'fullFrame')
      setMountViewportCrop('a', crop({ x: 250 }))
      await vi.advanceTimersByTimeAsync(8001)
      expect(await p).toBeNull()
      expect(cropPosts('a').at(-1)!.crop).toMatchObject({ x: 250 })
      expect(applied('a')).toMatchObject({ x: 250 })
    })

    it('restores nothing when the wanted crop became null during the lease', async () => {
      setMountViewportCrop('a', crop())
      const p = requestMountSnapshot('a', 2, undefined, 'fullFrame')
      setMountViewportCrop('a', null)
      answer('a')
      await p
      expect(types('a')).toEqual(['crop:on', 'crop:off', 'host:captureSnapshot'])
      expect(applied('a')).toBeNull()
    })

    it('a window change during the lease restores nothing and resolves the capture null', async () => {
      setMountViewportCrop('a', crop())
      const p = requestMountSnapshot('a', 2, undefined, 'fullFrame')
      registerMountWindow('a', win('a2'))
      expect(await p).toBeNull()
      expect(posts.a2).toBeUndefined()
      expect(applied('a')).toBeNull()
    })

    it('a same-WindowProxy reload during the lease ends it, restores nothing and resolves the capture null', async () => {
      const same = win('a')
      registerMountWindow('a', same)
      setMountViewportCrop('a', crop())
      const p = requestMountSnapshot('a', 2, undefined, 'fullFrame')
      const before = (posts.a ?? []).length
      registerMountWindow('a', same)
      expect(await p).toBeNull()
      expect((posts.a ?? []).length).toBe(before)
      expect(applied('a')).toBeNull()
      /* the controller is clean: a new crop is posted again after the reload */
      expect(setMountViewportCrop('a', crop())).toBe(true)
    })

    it('resetMountForReload ends the lease the same way', async () => {
      setMountViewportCrop('a', crop())
      const p = requestMountSnapshot('a', 2, undefined, 'fullFrame')
      const before = (posts.a ?? []).length
      resetMountForReload('a')
      expect(await p).toBeNull()
      expect((posts.a ?? []).length).toBe(before)
      expect(applied('a')).toBeNull()
    })

    it('runs two exports one after the other', async () => {
      setMountViewportCrop('a', crop())
      posts.a = []
      const first = requestMountSnapshot('a', 2, undefined, 'fullFrame')
      const second = requestMountSnapshot('a', 3, undefined, 'fullFrame')
      expect(types('a')).toEqual(['crop:off', 'host:captureSnapshot'])
      answer('a')
      await first
      expect(types('a')).toEqual(['crop:off', 'host:captureSnapshot', 'host:captureSnapshot'])
      answer('a')
      await second
      expect(types('a')).toEqual(['crop:off', 'host:captureSnapshot', 'host:captureSnapshot', 'crop:on'])
    })
  })

  describe('whenUncropped (keep-alive)', () => {
    it('captures at once when uncropped', async () => {
      const p = requestMountSnapshot('a', 1, undefined, 'whenUncropped')
      expect(types('a')).toEqual(['host:captureSnapshot'])
      answer('a')
      expect((await p)?.size).toBe(1)
    })

    it('waits while cropped, then captures right after the crop clears', async () => {
      setMountViewportCrop('a', crop())
      posts.a = []
      const p = requestMountSnapshot('a', 1, undefined, 'whenUncropped')
      expect(posts.a).toEqual([])
      setMountViewportCrop('a', null)
      expect(types('a')).toEqual(['crop:off', 'host:captureSnapshot'])
      answer('a')
      expect((await p)?.size).toBe(1)
    })

    it('a newer request replaces the older one, which resolves null', async () => {
      setMountViewportCrop('a', crop())
      const older = requestMountSnapshot('a', 1, undefined, 'whenUncropped')
      const newer = requestMountSnapshot('a', 1, undefined, 'whenUncropped')
      expect(await older).toBeNull()
      setMountViewportCrop('a', null)
      answer('a')
      expect((await newer)?.size).toBe(1)
    })

    it('a window change resolves the waiting capture null', async () => {
      setMountViewportCrop('a', crop())
      const p = requestMountSnapshot('a', 1, undefined, 'whenUncropped')
      registerMountWindow('a', win('a2'))
      expect(await p).toBeNull()
      expect(posts.a2).toBeUndefined()
    })
  })

  describe('skipIfCropped (backdrop queue)', () => {
    it('resolves null at once while cropped, with no post', async () => {
      setMountViewportCrop('a', crop())
      posts.a = []
      expect(await requestMountSnapshot('a', 2, undefined, 'skipIfCropped')).toBeNull()
      expect(posts.a).toEqual([])
    })

    it('still captures during an export of a frame that was never cropped', async () => {
      const exp = requestMountSnapshot('a', 2, undefined, 'fullFrame')
      const backdrop = requestMountSnapshot('a', 2, undefined, 'skipIfCropped')
      expect(types('a')).toEqual(['host:captureSnapshot', 'host:captureSnapshot'])
      const asks = (posts.a ?? []).filter((m) => m.type === 'host:captureSnapshot')
      for (const ask of asks)
        applyMountMessage('a', {
          type: 'mount:snapshot',
          reqId: ask.reqId as string,
          png: btoa('P'),
          width: 1,
          height: 1,
        })
      expect((await exp)?.size).toBe(1)
      expect((await backdrop)?.size).toBe(1)
    })

    it('captures when uncropped', async () => {
      const p = requestMountSnapshot('a', 2, undefined, 'skipIfCropped')
      expect(types('a')).toEqual(['host:captureSnapshot'])
      answer('a')
      expect((await p)?.size).toBe(1)
    })
  })

  it('plain mode (the default) captures whatever the crop state, as before', async () => {
    setMountViewportCrop('a', crop())
    posts.a = []
    const p = requestMountSnapshot('a', 1)
    expect(types('a')).toEqual(['host:captureSnapshot'])
    answer('a')
    await p
    expect(applied('a')).toEqual(crop())
  })
})

describe('liveEdited: a frame that holds a live edit', () => {
  const frame = () => useStore.getState().mountFrames.f1!
  const ready = () =>
    applyMountMessage('f1', {
      type: 'mount:ready',
      preview: 'p',
      viewport: { width: 1, height: 1 },
    } as never)
  beforeEach(() => {
    resetMountBridgeForTests()
    registerMountWindow('f1', { postMessage: vi.fn() } as unknown as Window)
    useStore.setState({ mountFrames: { f1: emptyMountState('https://x.test') } })
  })

  it('starts false', () => {
    expect(emptyMountState('https://x.test').liveEdited).toBe(false)
  })

  it('is set by mount:propApplied', () => {
    applyMountMessage('f1', { type: 'mount:propApplied', reqId: 'r', nodeId: 'n1', key: 'k', value: 'v', elapsedMs: 1 })
    expect(frame().liveEdited).toBe(true)
  })

  it('is set by a non-default env', () => {
    applyMountMessage('f1', { type: 'mount:env', theme: 'dark', fontScale: 1 })
    expect(frame().liveEdited).toBe(true)
    useStore.setState({ mountFrames: { f1: emptyMountState('https://x.test') } })
    applyMountMessage('f1', { type: 'mount:env', theme: 'light', fontScale: 1.5 })
    expect(frame().liveEdited).toBe(true)
  })

  it('is not set by the default env, and a default env does not clear it', () => {
    applyMountMessage('f1', { type: 'mount:env', theme: 'light', fontScale: 1 })
    expect(frame().liveEdited).toBe(false)
    applyMountMessage('f1', { type: 'mount:env', theme: 'dark', fontScale: 1 })
    applyMountMessage('f1', { type: 'mount:env', theme: 'light', fontScale: 1 })
    expect(frame().liveEdited).toBe(true)
  })

  it('is cleared by mount:ready, and a user env re-sent through the reply sets it again', () => {
    applyMountMessage('f1', { type: 'mount:propApplied', reqId: 'r', nodeId: 'n1', key: 'k', value: 'v', elapsedMs: 1 })
    ready()
    expect(frame().liveEdited).toBe(false)
    applyMountMessage('f1', { type: 'mount:env', theme: 'dark', fontScale: 1 })
    ready()
    expect(frame().liveEdited).toBe(false)
    applyMountMessage('f1', { type: 'mount:env', theme: 'dark', fontScale: 1 })
    expect(frame().liveEdited).toBe(true)
  })
})

describe('RC-60 unavailable props and read-only modifier stack guard', () => {
  const post = vi.fn()
  beforeEach(() => {
    resetMountBridgeForTests()
    post.mockReset()
    registerMountWindow('f1', { postMessage: post } as unknown as Window)
    useStore.setState({ mountFrames: { f1: emptyMountState('https://x.test') } })
  })

  it('preserves unavailable flag on parsed props and omits absent padding', () => {
    const node = parseMountNode({
      id: 'n1',
      name: 'CTA',
      kind: 'box',
      bounds: { x: 0, y: 0, width: 311, height: 52 },
      ownership: 'LOCAL',
      usedInCount: 1,
      props: {
        fill: {
          label: 'Fill',
          group: 'visual',
          kind: 'text',
          value: 'Unavailable (LinearGradient)',
          editable: false,
          unavailable: true,
        },
      },
      stack: [
        {
          id: 'm0',
          catalogId: 'compose.height',
          name: 'height',
          category: 'standard',
          args: { value: '52 dp' },
          enabled: true,
          editable: false,
        },
        {
          id: 'm1',
          catalogId: 'compose.clip',
          name: 'clip',
          category: 'standard',
          args: { shape: 'RoundedCornerShape(16 dp)' },
          enabled: true,
          editable: false,
        },
      ],
      children: [],
    })
    expect(node).not.toBeNull()
    expect(node!.padding).toBeUndefined()
    expect(node!.props.fill?.unavailable).toBe(true)
    expect(node!.stack?.map((s) => s.name)).toEqual(['height', 'clip'])
  })

  it('refuses reorderMountStack when stack items are read-only (editable: false)', () => {
    const node = parseMountNode({
      id: 'n1',
      name: 'CTA',
      kind: 'box',
      bounds: { x: 0, y: 0, width: 311, height: 52 },
      ownership: 'LOCAL',
      usedInCount: 1,
      props: {},
      stack: [
        {
          id: 'm0',
          catalogId: 'compose.height',
          name: 'height',
          category: 'standard',
          args: {},
          enabled: true,
          editable: false,
        },
        {
          id: 'm1',
          catalogId: 'compose.clip',
          name: 'clip',
          category: 'standard',
          args: {},
          enabled: true,
          editable: false,
        },
      ],
      children: [],
    })!
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [node] })
    expect(reorderMountStack('f1', 'n1', ['m1', 'm0'])).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })
})

describe('RC-52 crop hand-over: the layout moves in the mount frame that draws the crop', () => {
  type Listener = (event: { data: unknown }) => void
  /** a same-origin mount window: messages wait for `deliver`, animation frames for `frame` */
  const mountWindow = () => {
    const listeners: Listener[] = []
    const inbox: unknown[] = []
    let callbacks: FrameRequestCallback[] = []
    const w = {
      postMessage: (m: unknown) => inbox.push(structuredClone(m)),
      addEventListener: (type: string, fn: Listener) => {
        if (type === 'message') listeners.push(fn)
      },
      requestAnimationFrame: (cb: FrameRequestCallback) => callbacks.push(cb),
    }
    return {
      win: w as unknown as Window,
      /** the mount asks for a frame, as Compose does once it has work */
      ask: () => (w as unknown as Window).requestAnimationFrame(() => {}),
      deliver: () => {
        for (const data of inbox.splice(0)) for (const fn of listeners) fn({ data })
      },
      frame: () => {
        const run = callbacks
        callbacks = []
        for (const cb of run) cb(0)
      },
    }
  }
  const crop = { x: 100, y: 50, width: 400, height: 300, scale: 4, baseWidth: 2000, baseHeight: 1500 }
  const state = () => useStore.getState().mountFrames.m!

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('devicePixelRatio', 1)
    resetMountBridgeForTests()
    useStore.setState({
      mountFrames: { m: { ...emptyMountState('https://x.test/m'), capabilities: ['viewportCrop'] } },
      selectedId: null,
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps the old layout until a mount frame runs with the crop delivered, then moves right after it', () => {
    const mount = mountWindow()
    registerMountWindow('m', mount.win)
    expect(setMountViewportCrop('m', crop)).toBe(true)
    expect(state().appliedCrop).toBeNull()
    expect(state().pendingCrop).toEqual(crop)
    /* a frame that runs before the crop reaches the mount draws the old one */
    mount.ask()
    mount.frame()
    expect(state().appliedCrop).toBeNull()
    /* asked for before delivery, run after it: Compose composes the crop it holds when the frame runs */
    mount.ask()
    mount.deliver()
    mount.frame()
    expect(state().appliedCrop).toEqual(crop)
    expect(state().pendingCrop).toBeNull()
  })

  it('moves the layout after CROP_HANDOVER_MAX_MS when the mount never draws', () => {
    const mount = mountWindow()
    registerMountWindow('m', mount.win)
    setMountViewportCrop('m', crop)
    vi.advanceTimersByTime(CROP_HANDOVER_MAX_MS - 1)
    expect(state().appliedCrop).toBeNull()
    vi.advanceTimersByTime(1)
    expect(state().appliedCrop).toEqual(crop)
    expect(state().pendingCrop).toBeNull()
  })

  it('shows the crop the mount drew while a newer one is still on its way', () => {
    const mount = mountWindow()
    registerMountWindow('m', mount.win)
    setMountViewportCrop('m', crop)
    mount.deliver()
    const next = { ...crop, scale: 5 }
    setMountViewportCrop('m', next)
    mount.ask()
    mount.frame()
    expect(state().appliedCrop).toEqual(crop)
    expect(state().pendingCrop).toEqual(next)
    mount.deliver()
    mount.ask()
    mount.frame()
    expect(state().appliedCrop).toEqual(next)
    expect(state().pendingCrop).toBeNull()
  })

  it('moves at post time for a window it cannot watch (no requestAnimationFrame)', () => {
    registerMountWindow('m', { postMessage: () => {} } as unknown as Window)
    setMountViewportCrop('m', crop)
    expect(state().appliedCrop).toEqual(crop)
    expect(state().pendingCrop).toBeNull()
  })

  it('computes backing-buffer scale compensation including shadow-root canvases and DPR', () => {
    expect(computeCanvasScaleCompensation(null)).toEqual({ x: 1, y: 1, canvas: null, bufW: 0, bufH: 0 })
    const canvas = { isConnected: true, width: 800, height: 600, clientWidth: 600, clientHeight: 450 }
    const shadow = { querySelector: (sel: string) => (sel === 'canvas' ? canvas : null), querySelectorAll: () => [] }
    const doc = { querySelector: () => null, querySelectorAll: () => [{ shadowRoot: shadow }] }
    const win = { document: doc, devicePixelRatio: 2 } as unknown as Window
    /* 800/2 = 400 bufW vs 600 cssW => 400/600 = 2/3; 600/2 = 300 bufH vs 450 cssH => 2/3 */
    const comp = computeCanvasScaleCompensation(win)
    expect(comp.canvas).toBe(canvas)
    expect(comp.bufW).toBe(400)
    expect(comp.bufH).toBe(300)
    expect(comp.x).toBeCloseTo(400 / 600, 6)
    expect(comp.y).toBeCloseTo(300 / 450, 6)
    /* matched within 1px returns 1 */
    canvas.clientWidth = 401
    canvas.clientHeight = 299
    expect(computeCanvasScaleCompensation(win)).toMatchObject({ x: 1, y: 1 })
  })

  it('waits for canvas backing-buffer growth before posting a larger crop, with CROP_RESIZE_WAIT_MS fallback', () => {
    const canvas = { isConnected: true, width: 375, height: 810, clientWidth: 375, clientHeight: 810 }
    const doc = { querySelector: (sel: string) => (sel === 'canvas' ? canvas : null), querySelectorAll: () => [] }
    const listeners: Listener[] = []
    const posted: unknown[] = []
    const callbacks: FrameRequestCallback[] = []
    const w = {
      document: doc,
      devicePixelRatio: 1,
      postMessage: (m: unknown) => posted.push(structuredClone(m)),
      addEventListener: (type: string, fn: Listener) => {
        if (type === 'message') listeners.push(fn)
      },
      requestAnimationFrame: (cb: FrameRequestCallback) => callbacks.push(cb),
    } as unknown as Window
    const syncSpy = vi.fn()
    registerMountCanvasSync('m', syncSpy)
    registerMountWindow('m', w)
    /* RC-93: from 100% a crop goes out at once and the iframe does not grow first: uncropped, the mount lays its
       screen out at its window size, so a grown iframe would relayout (and show) the uncropped screen bigger */
    const near = { x: 0, y: 0, width: 375, height: 810, scale: 1, baseWidth: 375, baseHeight: 810 }
    expect(setMountViewportCrop('m', near)).toBe(true)
    expect(state().pendingCrop).toEqual(near)
    expect(posted).toHaveLength(1)
    for (const data of posted.splice(0)) for (const fn of listeners) fn({ data })
    w.requestAnimationFrame(() => {})
    for (const cb of callbacks.splice(0)) cb(0)
    expect(state().appliedCrop).toEqual(near)
    const big = { x: 0, y: 100, width: 375, height: 600, scale: 2, baseWidth: 375, baseHeight: 810 }
    expect(setMountViewportCrop('m', big)).toBe(true)
    /* pendingCrop grows the iframe immediately, while host:setViewportCrop waits for the canvas buffer */
    expect(state().pendingCrop).toEqual(big)
    expect(posted).toEqual([])
    /* once the canvas backing buffer grows on the resize rAF, host:setViewportCrop is posted */
    canvas.width = 750
    canvas.height = 1200
    w.requestAnimationFrame(() => {})
    for (const cb of callbacks.splice(0)) cb(0)
    expect(syncSpy).toHaveBeenCalled()
    expect(posted).toHaveLength(1)
    /* deliver + next mount draw settles appliedCrop */
    for (const data of posted.splice(0)) for (const fn of listeners) fn({ data })
    w.requestAnimationFrame(() => {})
    for (const cb of callbacks.splice(0)) cb(0)
    expect(state().appliedCrop).toEqual(big)
    expect(state().pendingCrop).toBeNull()

    /* if a newer larger crop's canvas never resizes, CROP_RESIZE_WAIT_MS posts it anyway */
    const bigger = { x: 0, y: 150, width: 375, height: 500, scale: 3, baseWidth: 375, baseHeight: 810 }
    setMountViewportCrop('m', bigger)
    expect(posted).toEqual([])
    vi.advanceTimersByTime(CROP_RESIZE_WAIT_MS - 1)
    expect(posted).toEqual([])
    vi.advanceTimersByTime(1)
    expect(posted).toHaveLength(1)
    /* shrinking or clearing posts immediately without waiting for canvas resize. RC-249 review: a clear goes out
       from the release crop (the whole frame at 1x), so the mount never draws the clear on a canvas of another size */
    posted.length = 0
    setMountViewportCrop('m', null)
    expect(posted).toMatchObject([{ type: 'host:setViewportCrop', crop: near }])
    expect(state().pendingCrop).toEqual(near)
    for (const data of posted.splice(0)) for (const fn of listeners) fn({ data })
    w.requestAnimationFrame(() => {})
    for (const cb of callbacks.splice(0)) cb(0)
    expect(state().appliedCrop).toEqual(near)
    /* the canvas still has the old crop's size: no clear yet */
    expect(posted).toEqual([])
    canvas.width = 375
    canvas.height = 810
    w.requestAnimationFrame(() => {})
    for (const cb of callbacks.splice(0)) cb(0)
    expect(posted).toMatchObject([{ type: 'host:setViewportCrop', crop: null }])
    /* RC-52 P1: a clear sizes the iframe to the frame at once (pendingClear), but the layout keeps the old crop's place
       until a mount frame draws the clear on a canvas at its window size: the old picture never shows uncropped */
    expect(state().pendingClear).toBe(true)
    for (const data of posted.splice(0)) for (const fn of listeners) fn({ data })
    expect(state().appliedCrop).not.toBeNull()
    Object.assign(w, { innerWidth: 375, innerHeight: 810 })
    w.requestAnimationFrame(() => {})
    for (const cb of callbacks.splice(0)) cb(0)
    expect(state().appliedCrop).toBeNull()
    expect(state().pendingCrop).toBeNull()
    expect(state().pendingClear).toBe(false)
  })
})

/* RC-249 review round 2: the 48 MP budget holds while canvases resize, and a frame waiting for room gets it as soon as
   the room is there, with no further input */
describe('RC-249 review: the budget counts canvases until their mounts resize them', () => {
  type Listener = (event: { data: unknown }) => void
  type Canvas = { isConnected: true; width: number; height: number; clientWidth: number; clientHeight: number }
  /** a watched mount window with a canvas: messages wait for `deliver`, animation frames for `frame` */
  const mountWindow = (canvas: Canvas) => {
    const listeners: Listener[] = []
    const inbox: { crop?: unknown }[] = []
    const got: { crop?: unknown }[] = []
    let callbacks: FrameRequestCallback[] = []
    const w = {
      document: { querySelector: (sel: string) => (sel === 'canvas' ? canvas : null), querySelectorAll: () => [] },
      devicePixelRatio: 2,
      postMessage: (m: { crop?: unknown }) => inbox.push(structuredClone(m)),
      addEventListener: (type: string, fn: Listener) => {
        if (type === 'message') listeners.push(fn)
      },
      requestAnimationFrame: (cb: FrameRequestCallback) => callbacks.push(cb),
    }
    return {
      win: w as unknown as Window,
      canvas,
      inbox,
      got,
      /** the mount takes its messages, then draws in an animation frame */
      draw: () => {
        for (const data of inbox.splice(0)) {
          got.push(data)
          for (const fn of listeners) fn({ data })
        }
        ;(w as unknown as Window).requestAnimationFrame(() => {})
        const run = callbacks
        callbacks = []
        for (const cb of run) cb(0)
      },
    }
  }
  const canvasOf = (cssW: number, cssH: number, dpr = 2): Canvas => ({
    isConnected: true,
    width: cssW * dpr,
    height: cssH * dpr,
    clientWidth: cssW,
    clientHeight: cssH,
  })
  const resize = (c: Canvas, cssW: number, cssH: number, buffer = true) => {
    Object.assign(c, { clientWidth: cssW, clientHeight: cssH })
    if (buffer) Object.assign(c, { width: cssW * 2, height: cssH * 2 })
  }
  const st = (id: string) => useStore.getState().mountFrames[id]!
  const frameState = () => ({ ...emptyMountState('https://x.test/m'), capabilities: ['viewportCrop' as const] })
  const canvasPx = (...cs: Canvas[]) => cs.reduce((sum, c) => sum + c.width * c.height, 0)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('devicePixelRatio', 2)
    resetMountBridgeForTests()
    useStore.setState({ mountFrames: { a: frameState(), b: frameState() }, selectedId: null })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps the released canvas charged until it shrinks: the other frame gets no stage window before', () => {
    /* two 360x810 mounts at 3.1x on a 2560x1440 stage at 2 dpr: the stage window is 3328x2003 css px (26.66 MP) */
    const stage = { width: 2560, height: 1440 }
    const part = (y: number) => ({ x: 0, y, width: 360, height: 584, scale: 3.1, baseWidth: 360, baseHeight: 810 })
    const a = mountWindow(canvasOf(360, 810))
    const b = mountWindow(canvasOf(360, 810))
    registerMountWindow('a', a.win)
    registerMountWindow('b', b.win)
    expect(setMountViewportCrop('a', part(100), stage)).toBe(true)
    expect(st('a').cropWindow).toEqual({ width: 3328, height: 2003 })
    resize(a.canvas, 3328, 2003)
    a.draw()
    a.draw()
    expect(setMountViewportCrop('b', part(100), stage)).toBe(true)
    expect(st('b').cropWindow ?? null).toBeNull()
    resize(b.canvas, 1116, 1810)
    b.draw()
    b.draw()
    expect(canvasPx(a.canvas, b.canvas)).toBeLessThanOrEqual(MOUNT_CROP_BUDGET_PX)
    /* a pans off the stage while its mount is busy (no draw): its release crop waits, its canvas keeps 26.66 MP */
    setMountViewportCrop('a', null)
    expect(a.inbox).toMatchObject([{ crop: { x: 0, y: 0, width: 360, height: 810, scale: 1 } }])
    expect(setMountViewportCrop('b', part(120), stage)).toBe(true)
    expect(st('b').cropWindow ?? null).toBeNull()
    /* the release falls back to the clear after RELEASE_MAX_MS: the window shrinks, the canvas has not yet */
    vi.advanceTimersByTime(2000)
    expect(a.inbox.at(-1)).toMatchObject({ crop: null })
    resize(a.canvas, 360, 810, false)
    expect(setMountViewportCrop('b', part(140), stage)).toBe(true)
    expect(st('b').cropWindow ?? null).toBeNull()
    /* a's mount draws again and takes the frame's size: b's next crop gets the stage window */
    resize(a.canvas, 360, 810)
    a.draw()
    expect(setMountViewportCrop('b', part(160), stage)).toBe(true)
    expect(st('b').cropWindow).toEqual({ width: 3328, height: 2003 })
    expect(canvasPx(a.canvas) + 3328 * 2003 * 4).toBeLessThanOrEqual(MOUNT_CROP_BUDGET_PX)
  })

  it('grants the selected frame as soon as the frame it evicted has drawn its release, with no further input', () => {
    /* 36 MP crops of a 3000x3000 frame at 1 dpr: the crop's canvas is 6000x6000, the frame's 3000x3000 */
    vi.stubGlobal('devicePixelRatio', 1)
    const big = { x: 0, y: 0, width: 1500, height: 1500, scale: 4, baseWidth: 3000, baseHeight: 3000 }
    const at1 = (cssW: number, cssH: number) => canvasOf(cssW, cssH, 1)
    const a = mountWindow(at1(6000, 6000))
    const b = mountWindow(at1(3000, 3000))
    Object.assign(a.win, { devicePixelRatio: 1 })
    Object.assign(b.win, { devicePixelRatio: 1 })
    registerMountWindow('a', a.win)
    registerMountWindow('b', b.win)
    expect(setMountViewportCrop('a', big)).toBe(true)
    a.draw()
    a.draw()
    useStore.setState({ selectedId: 'b' })
    /* b evicts a; a's 6000x6000 canvas still holds its room, so b waits for it */
    expect(setMountViewportCrop('b', big)).toBe(false)
    expect(b.inbox).toEqual([])
    expect(a.inbox).toMatchObject([{ crop: { width: 3000, height: 3000, scale: 1 } }])
    expect(st('a').cropDenied).toBe(true)
    /* a's mount draws the release crop, then takes the frame's size: the clear goes out and b gets its crop */
    a.draw()
    expect(st('a').appliedCrop).toMatchObject({ width: 3000, height: 3000, scale: 1 })
    Object.assign(a.canvas, { clientWidth: 3000, clientHeight: 3000 })
    a.draw()
    expect(st('b').pendingCrop ?? null).toBeNull()
    Object.assign(a.canvas, { width: 3000, height: 3000 })
    a.draw()
    expect(a.inbox.at(-1)).toMatchObject({ crop: null })
    expect(st('b').pendingCrop).toEqual(big)
    expect(st('b').cropDenied).toBe(false)
    vi.advanceTimersByTime(CROP_RESIZE_WAIT_MS)
    expect(b.inbox).toMatchObject([{ crop: big }])
  })

  it('base case: the evicted frame drew its release on a canvas already the frame size, so the selected frame is granted', () => {
    /* the review's case: 36 MP crops of a 6000x6000 frame, whose crop canvas is the frame's size */
    vi.stubGlobal('devicePixelRatio', 1)
    const big = { x: 0, y: 0, width: 1500, height: 1500, scale: 4, baseWidth: 6000, baseHeight: 6000 }
    const a = mountWindow(canvasOf(6000, 6000, 1))
    const b = mountWindow(canvasOf(6000, 6000, 1))
    Object.assign(a.win, { devicePixelRatio: 1 })
    Object.assign(b.win, { devicePixelRatio: 1 })
    registerMountWindow('a', a.win)
    registerMountWindow('b', b.win)
    expect(setMountViewportCrop('a', big)).toBe(true)
    a.draw()
    a.draw()
    useStore.setState({ selectedId: 'b' })
    setMountViewportCrop('b', big)
    a.draw()
    a.draw()
    expect(a.got.at(-1)).toMatchObject({ crop: null })
    expect(b.inbox.concat(b.got)).toMatchObject([{ crop: big }])
    expect(st('b').cropDenied).toBe(false)
  })
})
