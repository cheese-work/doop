import { describe, expect, it } from 'vitest'
import type { SourceRef } from '../shared/types'
import { SourceRefSchema } from '../shared/comments'
import { resolveSourceAtDisplayPoint, resolveSourcesAtDisplayPoint } from '../src/lib/api'
import { buildSourceRefTree, nextCycledHit, sourceRefAncestorIds } from '../src/lib/layerTree'

function ref(nodeId: string, parentNodeId?: string | null, box = [0, 0, 100, 100]): SourceRef {
  const [left, top, right, bottom] = box as [number, number, number, number]
  return {
    file: 'app/Screen.kt',
    line: 10,
    composable: nodeId.toUpperCase(),
    nodeId,
    boundsPx: { left, top, right, bottom },
    imageWidthPx: 100,
    imageHeightPx: 100,
    ...(parentNodeId !== undefined ? { parentNodeId } : {}),
  }
}

function shape(nodes: ReturnType<typeof buildSourceRefTree>): unknown {
  return nodes.map((n) => (n.children.length ? [n.ref.nodeId, shape(n.children)] : n.ref.nodeId))
}

describe('SourceRef parentNodeId contract', () => {
  it('accepts a flat ref without parentNodeId, a null parent and a string parent', () => {
    expect(SourceRefSchema.safeParse(ref('a')).success).toBe(true)
    expect(SourceRefSchema.safeParse(ref('a', null)).success).toBe(true)
    const parsed = SourceRefSchema.safeParse(ref('b', 'a'))
    expect(parsed.success && parsed.data.parentNodeId).toBe('a')
  })
})

describe('buildSourceRefTree', () => {
  it('nests children under parentNodeId and keeps worker order', () => {
    const tree = buildSourceRefTree([
      ref('root', null),
      ref('card', 'root'),
      ref('title', 'card'),
      ref('footer', 'root'),
    ])
    expect(shape(tree)).toEqual([['root', [['card', ['title']], 'footer']]])
  })

  it('falls back to a flat list when parentNodeId is omitted', () => {
    expect(shape(buildSourceRefTree([ref('a'), ref('b'), ref('c')]))).toEqual(['a', 'b', 'c'])
  })

  it('promotes an orphan (unknown parent) to a root', () => {
    expect(shape(buildSourceRefTree([ref('a', null), ref('b', 'missing')]))).toEqual(['a', 'b'])
  })

  it('breaks cycles and self parents without dropping any ref', () => {
    const tree = buildSourceRefTree([ref('a', 'b'), ref('b', 'a'), ref('c', 'c')])
    const ids: string[] = []
    const walk = (nodes: typeof tree) => nodes.forEach((n) => (ids.push(n.ref.nodeId), walk(n.children)))
    walk(tree)
    expect(ids.sort()).toEqual(['a', 'b', 'c'])
  })

  it('lists ancestors root first for auto-expand', () => {
    const refs = [ref('root', null), ref('card', 'root'), ref('title', 'card')]
    expect(sourceRefAncestorIds(refs, 'title')).toEqual(['root', 'card'])
    expect(sourceRefAncestorIds(refs, 'root')).toEqual([])
    expect(sourceRefAncestorIds(refs, 'unknown')).toEqual([])
  })
})

describe('overlapping layer cycling', () => {
  const refs = [ref('root', null), ref('card', 'root', [10, 10, 90, 90]), ref('title', 'card', [20, 20, 60, 40])]

  it('returns every ref under the point, front-most first', () => {
    expect(resolveSourcesAtDisplayPoint(30, 30, 100, 100, refs, 100, 100).map((r) => r.nodeId)).toEqual([
      'title',
      'card',
      'root',
    ])
    expect(resolveSourceAtDisplayPoint(30, 30, 100, 100, refs, 100, 100)?.nodeId).toBe('title')
    expect(resolveSourcesAtDisplayPoint(500, 500, 100, 100, refs, 100, 100)).toEqual([])
  })

  it('cycles to the next hit on a repeated click at the same point and wraps', () => {
    const hits = refs.slice().reverse()
    const at = { x: 30, y: 30 }
    const first = nextCycledHit(hits, null, at)
    expect(first?.nodeId).toBe('title')
    const second = nextCycledHit(hits, { at, nodeId: 'title' }, at)
    expect(second?.nodeId).toBe('card')
    const third = nextCycledHit(hits, { at, nodeId: 'card' }, { x: 31, y: 30 })
    expect(third?.nodeId).toBe('root')
    expect(nextCycledHit(hits, { at, nodeId: 'root' }, at)?.nodeId).toBe('title')
  })

  it('restarts at the front-most hit when the point moves', () => {
    const hits = refs.slice().reverse()
    expect(nextCycledHit(hits, { at: { x: 30, y: 30 }, nodeId: 'title' }, { x: 80, y: 80 })?.nodeId).toBe('title')
    expect(nextCycledHit([], null, { x: 1, y: 1 })).toBeNull()
  })
})
