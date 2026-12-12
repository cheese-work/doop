import { findMountNode, sendToMount, type MountComponent, type MountNode } from './neutralMountBridge'
import { useStore } from './store'

/** The modifiers the Library lists; each is a stack catalog entry when the mount reports one. */
export const MOUNT_MODIFIERS = [
  'padding',
  'background',
  'clip',
  'border',
  'shadow',
  'alpha',
  'animateContentSize',
  'pressScale',
] as const

/** The drag payload type a Library row carries. */
export const LIBRARY_DRAG_TYPE = 'application/x-doop-mount-component'

/** What a coding agent needs to wire a previewed insert into source. */
export interface MountWireTask {
  frameId: string
  parentSourceRef: string | null
  insertIndex: number
  componentFqn: string
  currentProps: Record<string, string | number>
  missingBindings: string[]
}

/** Runs a wiring task (Doop's agent runner or a Multica queue); resolving means the change is applied. */
export type MountWireRunner = (task: MountWireTask, markdown: string) => Promise<void>

let runner: MountWireRunner | null = null

/** Register the agent runner `Wire with Agent` hands its task to. Returns an unregister function. */
export function setMountWireRunner(next: MountWireRunner | null): () => void {
  runner = next
  return () => {
    if (runner === next) runner = null
  }
}

function findParentOf(
  nodes: readonly MountNode[],
  id: string,
  parent: MountNode | null = null,
): MountNode | null | undefined {
  for (const node of nodes) {
    if (node.id === id) return parent
    const hit = findParentOf(node.children, id, node)
    if (hit !== undefined) return hit
  }
  return undefined
}

/** Ask the mount to render a catalog component under `parentNodeId`, with its fixture props. */
export function insertMountComponent(
  frameId: string,
  componentId: string,
  parentNodeId: string,
  insertIndex?: number,
): boolean {
  const st = useStore.getState().mountFrames[frameId]
  const component = st?.components.find((c) => c.id === componentId)
  const parent = st ? findMountNode(st.nodes, parentNodeId) : null
  if (!st || !component || !parent) return false
  const at = Math.max(0, Math.min(Math.floor(insertIndex ?? parent.children.length), parent.children.length))
  return sendToMount(frameId, {
    type: 'host:insertPreviewComponent',
    parentNodeId,
    insertIndex: at,
    componentId,
    defaultProps: { ...component.defaultProps },
  })
}

/** The deepest node whose bounds hold the point, or null. Points are in frame design px. */
export function mountNodeAt(nodes: readonly MountNode[], x: number, y: number): MountNode | null {
  let best: MountNode | null = null
  const walk = (list: readonly MountNode[]) => {
    for (const n of list) {
      const b = n.bounds
      if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
        best = n
        walk(n.children)
      }
    }
  }
  walk(nodes)
  return best
}

/** Drop a Library component at a point of the frame: into the node under it, or the root when none is. */
export function dropMountComponent(frameId: string, componentId: string, x: number, y: number): boolean {
  const st = useStore.getState().mountFrames[frameId]
  if (!st) return false
  const target = mountNodeAt(st.nodes, x, y) ?? st.nodes[0] ?? null
  if (!target) return false
  return insertMountComponent(frameId, componentId, target.id)
}

/** Which component an inserted node is an instance of. */
export function mountNodeComponent(components: readonly MountComponent[], node: MountNode): MountComponent | null {
  return components.find((c) => c.instanceNodeIds.includes(node.id)) ?? null
}

/** The structured task for wiring one previewed node, or null when the node or its component is unknown. */
export function buildMountWireTask(frameId: string, nodeId: string): MountWireTask | null {
  const st = useStore.getState().mountFrames[frameId]
  const node = st ? findMountNode(st.nodes, nodeId) : null
  if (!st || !node) return null
  const component = mountNodeComponent(st.components, node)
  if (!component) return null
  const parent = findParentOf(st.nodes, nodeId)
  const siblings = parent ? parent.children : st.nodes
  const currentProps: Record<string, string | number> = {}
  for (const [key, prop] of Object.entries(node.props)) currentProps[key] = prop.value
  return {
    frameId,
    parentSourceRef: parent?.sourceRef ?? null,
    insertIndex: Math.max(
      0,
      siblings.findIndex((n) => n.id === nodeId),
    ),
    componentFqn: component.fqn ?? component.name,
    currentProps,
    missingBindings: [...(component.missingBindings ?? [])],
  }
}

/** The task as Markdown a coding agent can read, with the exact JSON inside. */
export function mountWireMarkdown(task: MountWireTask): string {
  return [
    `# Wire \`${task.componentFqn}\` into source`,
    '',
    'A previewed component is not called from source yet. Insert the call and bind what is missing.',
    '',
    `- Parent: ${task.parentSourceRef ?? 'unknown'}`,
    `- Insert index: ${task.insertIndex}`,
    `- Missing bindings: ${task.missingBindings.length ? task.missingBindings.join(', ') : 'none'}`,
    '',
    '```json',
    JSON.stringify(task, null, 2),
    '```',
  ].join('\n')
}

/**
 * `Wire with Agent`: hand the structured task on. The node reads as requested at once and as wired once the
 * runner reports the change applied; a runner that fails puts it back to unwired.
 */
export async function wireMountWithAgent(frameId: string, nodeId: string): Promise<MountWireTask | null> {
  const task = buildMountWireTask(frameId, nodeId)
  if (!task) return null
  const set = (value: 'requested' | 'wired' | null) => {
    const cur = useStore.getState().mountFrames[frameId]
    if (!cur) return
    const wire = { ...cur.wire }
    if (value) wire[nodeId] = value
    else delete wire[nodeId]
    useStore.getState().patchMountFrame(frameId, { wire })
  }
  set('requested')
  const markdown = mountWireMarkdown(task)
  if (!runner) {
    /* no runner: the task is on the clipboard for a person to hand to an agent; nothing is applied */
    void navigator.clipboard?.writeText(markdown).catch(() => {})
    return task
  }
  try {
    await runner(task, markdown)
    set('wired')
  } catch (err) {
    set(null)
    useStore
      .getState()
      .pushNotice(err instanceof Error && err.message ? err.message : 'The agent could not wire this component')
  }
  return task
}
