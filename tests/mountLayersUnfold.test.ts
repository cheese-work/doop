import { describe, expect, it } from 'vitest'
import { ancestorsOf } from '../src/lib/layers'
import { mountLayerNodes, mountSelector, type MountNode } from '../src/lib/neutralMountBridge'

const n = (id: string, children: MountNode[] = []): MountNode => ({
  id,
  name: id,
  kind: 'box',
  bounds: { x: 0, y: 0, width: 1, height: 1 },
  ownership: 'LOCAL',
  usedInCount: 1,
  props: {},
  children,
})

describe('Layers path to a mount selection', () => {
  it('lists every ancestor from the root to the selected node, nothing for a root', () => {
    const tree = mountLayerNodes([n('root', [n('a', [n('b', [n('c')])]), n('z')])])
    expect(ancestorsOf(tree, mountSelector('c'))?.map((x) => x.selector)).toEqual(['mount:root', 'mount:a', 'mount:b'])
    expect(ancestorsOf(tree, mountSelector('z'))?.map((x) => x.selector)).toEqual(['mount:root'])
    expect(ancestorsOf(tree, mountSelector('root'))).toEqual([])
    expect(ancestorsOf(tree, mountSelector('missing'))).toBeNull()
  })
})
