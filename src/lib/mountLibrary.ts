import { findMountComponent, findMountNode, type MountNode } from './neutralMountBridge'
import { useStore } from './store'

/** The modifiers every mounted runtime can apply, offered by the Library panel. */
export const MOUNT_MODIFIERS: readonly { id: string; label: string }[] = [
  { id: 'padding', label: 'Padding' },
  { id: 'background', label: 'Background' },
  { id: 'clip', label: 'Clip' },
  { id: 'border', label: 'Border' },
  { id: 'shadow', label: 'Shadow' },
  { id: 'alpha', label: 'Alpha' },
  { id: 'animateContentSize', label: 'Animate content size' },
  { id: 'pressScale', label: 'Press scale' },
]

export interface WiringPayload {
  frameId: string
  parentSourceRef: string | null
  insertIndex: number
  componentFqn: string
  currentProps: Record<string, string | number>
  missingBindings: string[]
}

function parentOf(nodes: readonly MountNode[], id: string): MountNode | null {
  for (const n of nodes) {
    if (n.children.some((c) => c.id === id)) return n
    const deeper = parentOf(n.children, id)
    if (deeper) return deeper
  }
  return null
}

/** What a coding agent needs to wire an inserted preview node into source; null if the node is gone. */
export function buildWiringPayload(frameId: string, nodeId: string): WiringPayload | null {
  const st = useStore.getState().mountFrames[frameId]
  const node = st ? findMountNode(st.nodes, nodeId) : null
  if (!st || !node) return null
  const parent = parentOf(st.nodes, nodeId)
  const component = findMountComponent(st.components, node.componentId ?? null)
  const currentProps: Record<string, string | number> = {}
  for (const [k, p] of Object.entries(node.props)) currentProps[k] = p.value
  return {
    frameId,
    parentSourceRef: parent?.sourceRef ?? null,
    insertIndex: parent ? parent.children.findIndex((c) => c.id === nodeId) : 0,
    componentFqn: component?.fqn ?? component?.name ?? node.name,
    currentProps,
    missingBindings: [...(component?.editableProps ?? [])],
  }
}

/** Hand the payload to the agent runner (a `doop:wire-with-agent` window event). The node stays Unwired until the runner calls `acknowledgeWired`. */
export function wireWithAgent(frameId: string, nodeId: string): WiringPayload | null {
  const payload = buildWiringPayload(frameId, nodeId)
  if (!payload) return null
  window.dispatchEvent(new CustomEvent('doop:wire-with-agent', { detail: payload }))
  return payload
}

/** The agent runner calls this once the wiring is applied to source; only then does the badge flip to Wired. */
export function acknowledgeWired(frameId: string, nodeId: string): void {
  const st = useStore.getState().mountFrames[frameId]
  if (st && !st.wired.includes(nodeId)) useStore.getState().patchMountFrame(frameId, { wired: [...st.wired, nodeId] })
}
