import type { BridgeStatus } from '../../shared/bridge'
import { framePageId } from '../../shared/pages'
import type { ElementComment } from '../../shared/types'
import { api } from './api'
import { agentHandle, chatThread, failureOf } from './bridgeChat'
import { findMountComponent, findMountNode, type MountFrameState, type MountNode } from './neutralMountBridge'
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

export function parentOf(nodes: readonly MountNode[], id: string): MountNode | null {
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
  /* the position in source: earlier previews are not in it */
  const before = parent?.children.slice(
    0,
    parent.children.findIndex((c) => c.id === nodeId),
  )
  /* a runtime that lists no editable prop names still says which fixture values it drew */
  const bindings = component?.editableProps.length
    ? component.editableProps
    : Object.keys(component?.defaultProps ?? {})
  return {
    frameId,
    parentSourceRef: parent?.sourceRef ?? null,
    insertIndex: before?.filter((c) => c.wiredStatus !== 'unwired').length ?? 0,
    componentFqn: component?.fqn ?? component?.name ?? node.name,
    currentProps,
    missingBindings: [...bindings],
  }
}

const BRIDGE_REFUSAL: Record<BridgeStatus, string> = {
  ok: 'The selected agent cannot be addressed. Pick another in the Agents tab.',
  no_agent_selected: 'Pick a Multica agent in the Agents tab, then try again.',
  agent_not_found: 'The selected agent is gone. Pick another in the Agents tab.',
  watcher_unreachable: 'Multica is unreachable, so nothing would relay this. Try again later.',
}

/**
 * Hand the node to the canvas's Multica agent over the chat bridge: one canvas comment carrying the payload, which the
 * watcher relays to the linked issue. Returns why nothing was sent, or null; throws when a request fails. The node stays
 * Unwired until that thread is resolved (`isWired`).
 */
export async function wireWithAgent(frameId: string, nodeId: string): Promise<string | null> {
  const { canvas } = useStore.getState()
  const frame = canvas?.frames.find((f) => f.id === frameId)
  const payload = buildWiringPayload(frameId, nodeId)
  if (!canvas || !frame || !payload) return 'This preview is no longer on the canvas.'
  const bridge = await api.getBridge(canvas.id)
  const agent = agentHandle(bridge.agentName)
  if (bridge.status !== 'ok' || !agent) return BRIDGE_REFUSAL[bridge.status]
  const comment = (await api.addCanvasComment(canvas.id, {
    pageId: framePageId(canvas, frame),
    x: frame.x,
    y: frame.y,
    text:
      `@${agent} Wire this preview insert into the app source. ` +
      `Resolve this thread only after the wiring is committed. Payload: ${JSON.stringify(payload)}`,
  })) as ElementComment
  const st = useStore.getState().mountFrames[frameId]
  if (st) {
    useStore.getState().patchMountFrame(frameId, {
      wiring: { ...st.wiring, [nodeId]: { commentId: comment.id, agent } },
    })
  }
  return null
}

/** The request sent for a node (if any) and where it stands. */
export function useWiring(frameId: string, nodeId: string | null) {
  const request = useStore((s) => (nodeId ? s.mountFrames[frameId]?.wiring[nodeId] : undefined))
  const status = useStore((s) => (request ? wiringStatus(s.comments, request) : null))
  return { request, status }
}

/** The inserted nodes whose request thread is resolved, so no surface still calls them Unwired. */
export function wiredNodeIds(wiring: MountFrameState['wiring'], comments: readonly ElementComment[]) {
  return new Set(Object.keys(wiring).filter((id) => wiringStatus(comments, wiring[id]!) === 'wired'))
}

/** Where a sent request stands, read from its comment thread. Only resolving it (not as won't-fix or moved) means wired. */
function wiringStatus(
  comments: readonly ElementComment[],
  { commentId, agent }: { commentId: string; agent: string },
): 'sent' | 'wired' | 'failed' {
  const root = comments.find((c) => c.id === commentId)
  if (!root) return 'sent'
  if (root.resolvedAt) return !root.resolution || root.resolution === 'addressed' ? 'wired' : 'failed'
  const thread = [root, ...comments.filter((c) => c.parentId === commentId)]
  return root.failedAt || failureOf(chatThread(thread, agent).at(-1)?.tag) ? 'failed' : 'sent'
}
