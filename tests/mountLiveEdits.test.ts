import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyMountMessage,
  emptyMountState,
  installMountBridge,
  registerMountWindow,
  resetMountBridgeForTests,
  resetMountForReload,
  resetMountProp,
  sendToMount,
  setMountProp,
  type MountNode,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'

/* RC-301 step 2: closing a live page for the budget must not lose the edits previewed on it. */
type Sent = { type: string; reqId: string; nodeId: string; key: string; value: string | number }

const prop = (value: number) => ({
  label: 'Size',
  group: 'size_space' as const,
  kind: 'number' as const,
  value,
  editable: true,
})
const node = (id: string): MountNode => ({
  id,
  name: id,
  kind: 'box',
  bounds: { x: 0, y: 0, width: 1, height: 1 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: { size: prop(1), pad: prop(1), 'stack.a.blur': prop(1) },
  children: [],
})

let sent: Sent[]
const props = () => sent.filter((m) => m.type === 'host:setProp').map((m) => [m.nodeId, m.key, m.value])
const ready = () =>
  applyMountMessage('f1', { type: 'mount:ready', preview: 'p', viewport: { width: 1, height: 1 } } as never)
const tree = (revision: number, ...ids: string[]) =>
  applyMountMessage('f1', { type: 'mount:tree', revision, nodes: ids.map(node) })
/** the mount answers the last setProp it was sent */
const ack = () => {
  const { reqId, nodeId, key, value } = sent.filter((m) => m.type === 'host:setProp').at(-1)!
  applyMountMessage('f1', { type: 'mount:propApplied', reqId, nodeId, key, value, elapsedMs: 1 })
}
const edit = (nodeId: string, key: string, value: number) => {
  setMountProp('f1', nodeId, key, value)
  ack()
}
/** a page opens in a new iframe, as after culling */
const open = () => {
  sent = []
  registerMountWindow('f1', { postMessage: (m: Sent) => void sent.push(m) } as unknown as Window)
  useStore.getState().patchMountFrame('f1', { ready: false })
}
const close = () => {
  registerMountWindow('f1', null)
  useStore.getState().patchMountFrame('f1', { ready: false })
}

beforeEach(() => {
  resetMountBridgeForTests()
  useStore.setState({ viewOnly: false, mountFrames: { f1: emptyMountState('https://x.test') } } as never)
  open()
  ready()
  tree(7, 'a', 'b')
})

describe('live edits outlive their page', () => {
  it('puts the last value of each edit back once the new page shows the node, and only once', () => {
    edit('a', 'size', 5)
    edit('a', 'size', 6)
    edit('b', 'pad', 9)
    close()
    open()
    ready()
    expect(props()).toEqual([])
    tree(1, 'a')
    expect(props()).toEqual([['a', 'size', 6]])
    tree(2, 'a', 'b')
    tree(3, 'a', 'b')
    expect(props()).toEqual([
      ['a', 'size', 6],
      ['b', 'pad', 9],
    ])
  })

  it('replays the newest value although the page closed before answering', () => {
    edit('a', 'size', 5)
    setMountProp('f1', 'a', 'size', 6)
    setMountProp('f1', 'a', 'size', 7)
    setMountProp('f1', 'b', 'pad', 9)
    close()
    open()
    ready()
    tree(1, 'a', 'b')
    expect(props()).toEqual([
      ['a', 'size', 7],
      ['b', 'pad', 9],
    ])
  })

  it.each([
    ['Refresh', () => resetMountForReload('f1')],
    ['a reset', () => resetMountProp('f1', 'a', 'size')],
    ['another url', () => useStore.getState().setMountFrame('f1', emptyMountState('https://y.test'))],
  ])('does not replay an unanswered edit after %s', (_name, change) => {
    setMountProp('f1', 'a', 'size', 5)
    change()
    close()
    open()
    ready()
    tree(1, 'a')
    expect(props()).toEqual([])
  })

  it('does not take a late answer to an edit made before Refresh', () => {
    setMountProp('f1', 'a', 'size', 5)
    resetMountForReload('f1')
    ack()
    open()
    ready()
    tree(1, 'a')
    expect(props()).toEqual([])
  })

  it('accepts the new page’s tree although its revisions start over', () => {
    close()
    open()
    ready()
    tree(1, 'b')
    expect(useStore.getState().mountFrames.f1!.nodes.map((n) => n.id)).toEqual(['b'])
  })

  it('sends an edit made while the page was still loading, not the older one', () => {
    edit('a', 'size', 5)
    close()
    open()
    setMountProp('f1', 'a', 'size', 8)
    sent = []
    ready()
    setMountProp('f1', 'a', 'pad', 3)
    tree(1, 'a')
    expect(props()).toContainEqual(['a', 'size', 8])
    expect(props()).not.toContainEqual(['a', 'size', 5])
  })

  it('does not bring back an edit that was reset, even one acknowledged after the reset', () => {
    edit('a', 'size', 5)
    edit('b', 'size', 6)
    resetMountProp('f1', 'a', 'size')
    setMountProp('f1', 'a', 'pad', 4)
    resetMountProp('f1', 'a')
    ack()
    close()
    open()
    ready()
    tree(1, 'a', 'b')
    expect(props()).toEqual([['b', 'size', 6]])
  })

  it.each([
    ['a new build or Refresh', () => resetMountForReload('f1')],
    ['a source reset', () => sendToMount('f1', { type: 'host:reset', filePath: 'A.kt' })],
    ['another url', () => useStore.getState().setMountFrame('f1', emptyMountState('https://y.test'))],
  ])('starts clean after %s', (_name, change) => {
    edit('a', 'size', 5)
    change()
    open()
    ready()
    tree(1, 'a')
    expect(props()).toEqual([])
  })

  const show = (id: string, ...frames: string[]) =>
    useStore.setState({ canvas: { id, frames: frames.map((f) => ({ id: f })) } } as never)

  it.each([
    ['the canvas changes', () => show('c2', 'f1')],
    [
      'the frame is deleted and comes back',
      () => {
        show('c1')
        show('c1', 'f1')
      },
    ],
  ])('starts clean after %s', (_name, change) => {
    vi.stubGlobal('window', { addEventListener: () => {} })
    installMountBridge()
    show('c1', 'f1')
    edit('a', 'size', 5)
    setMountProp('f1', 'b', 'pad', 9)
    show('c1', 'f1', 'f2')
    change()
    close()
    open()
    ready()
    tree(1, 'a', 'b')
    expect(props()).toEqual([])
    vi.unstubAllGlobals()
  })

  it('leaves out a modifier’s argument: the new page has no such item', () => {
    edit('a', 'stack.a.blur', 5)
    open()
    ready()
    tree(1, 'a')
    expect(props()).toEqual([])
  })
})
