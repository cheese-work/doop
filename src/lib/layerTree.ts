import type { SourceRef } from '../../shared/types'

export interface SourceRefTreeNode {
  ref: SourceRef
  children: SourceRefTreeNode[]
}

/**
 * Rebuild the nested layer tree from `parentNodeId`, keeping worker order.
 * A ref with no parent, an unknown parent (orphan), a self parent or a parent
 * cycle becomes a root, so every ref appears exactly once and a flat list
 * (legacy worker) stays flat.
 */
export function buildSourceRefTree(refs: readonly SourceRef[]): SourceRefTreeNode[] {
  const nodes = new Map<string, SourceRefTreeNode>()
  const all: SourceRefTreeNode[] = []
  for (const ref of refs) {
    const node: SourceRefTreeNode = { ref, children: [] }
    all.push(node)
    if (!nodes.has(ref.nodeId)) nodes.set(ref.nodeId, node)
  }
  const parentOf = (node: SourceRefTreeNode): SourceRefTreeNode | null => {
    const id = node.ref.parentNodeId
    if (!id || id === node.ref.nodeId) return null
    const parent = nodes.get(id)
    return parent && parent !== node ? parent : null
  }
  /* a node whose parent chain loops back to itself is cut loose as a root */
  const loops = (node: SourceRefTreeNode): boolean => {
    const seen = new Set<SourceRefTreeNode>([node])
    for (let at = parentOf(node); at; at = parentOf(at)) {
      if (seen.has(at)) return at === node
      seen.add(at)
    }
    return false
  }
  const roots: SourceRefTreeNode[] = []
  for (const node of all) {
    const parent = nodes.get(node.ref.nodeId) === node ? parentOf(node) : null
    if (parent && !loops(node)) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

/** Ancestor `nodeId`s of `nodeId`, root first; `[]` for a root or an unknown id. */
export function sourceRefAncestorIds(refs: readonly SourceRef[], nodeId: string): string[] {
  const path: string[] = []
  const walk = (nodes: SourceRefTreeNode[], trail: string[]): boolean => {
    for (const n of nodes) {
      if (n.ref.nodeId === nodeId) {
        path.push(...trail)
        return true
      }
      if (walk(n.children, [...trail, n.ref.nodeId])) return true
    }
    return false
  }
  walk(buildSourceRefTree(refs), [])
  return path
}

export interface CycleState {
  at: { x: number; y: number }
  nodeId: string
}

/** Pointer travel that still counts as "the same point" for layer cycling. */
const CYCLE_SLOP_PX = 3

/**
 * Pick which of the overlapping `hits` (front-most first) a click selects: the
 * front-most one, or — on a repeated click at the same point — the next one
 * behind the previous pick, wrapping at the back.
 */
export function nextCycledHit(
  hits: readonly SourceRef[],
  previous: CycleState | null,
  at: { x: number; y: number },
): SourceRef | null {
  if (hits.length === 0) return null
  const samePoint = previous !== null && Math.hypot(previous.at.x - at.x, previous.at.y - at.y) <= CYCLE_SLOP_PX
  if (!samePoint) return hits[0] ?? null
  const index = hits.findIndex((h) => h.nodeId === previous.nodeId)
  return hits[(index + 1) % hits.length] ?? null
}
