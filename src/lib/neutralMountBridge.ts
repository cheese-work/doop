/**
 * Neutral extension-mount bridge: the host side of the `doop-mount/v1` postMessage contract.
 *
 * A frame whose HTML carries `<meta name="doop-extension-mount" content="https://…">` is rendered
 * as a live iframe pointing at that URL. The mounted page reports a node tree, selection, hover and
 * property results; the host asks for a tree, hit tests, selection and property edits. The host knows
 * nothing about what is mounted.
 */
import type { LayerNode } from './layers'
import { useStore } from './store'
import { useMountDrafts } from './mountDrafts'

export const MOUNT_PROTOCOL = 'doop-mount/v1'
export const MOUNT_SELECTOR_PREFIX = 'mount:'
export const MOUNT_META_NAME = 'doop-extension-mount'

export type MountOwnership = 'LOCAL' | 'SHARED_COMPONENT' | 'REPEATED_INSTANCE' | 'SHARED_TOKEN' | 'COMPUTED'
export type MountPropGroup = 'size_space' | 'visual' | 'typography' | 'text_layout'
export type MountPropKind = 'text' | 'number' | 'color' | 'select'

export interface MountBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface MountProp {
  label: string
  group: MountPropGroup
  kind: MountPropKind
  value: string | number
  unit?: string
  min?: number
  max?: number
  options?: string[]
  editable: boolean
  refuseReason?: string
}

export interface MountNode {
  id: string
  name: string
  kind: string
  sourceRef?: string
  bounds: MountBounds
  ownership: MountOwnership
  usedInCount: number
  props: Record<string, MountProp>
  children: MountNode[]
}

export interface MountRefusal {
  nodeId: string
  key: string
  ownership: string
  usedInCount: number
  reason: string
}

export interface MountFrameState {
  url: string
  ready: boolean
  revision: number
  nodes: MountNode[]
  selectedId: string | null
  selectedNode: MountNode | null
  hoverId: string | null
  hoverBounds: MountBounds | null
  refusal: MountRefusal | null
  /** `Interact` lifts the pointer shield so the live page takes the pointer; `Select` keeps it for hit testing. */
  interact: boolean
}

export type MountToHost =
  | { type: 'mount:ready'; preview: string; viewport: { width: number; height: number } }
  | { type: 'mount:tree'; revision: number; nodes: MountNode[] }
  | { type: 'mount:selection'; nodeId: string | null; node?: MountNode }
  | { type: 'mount:hover'; nodeId: string | null; bounds?: MountBounds }
  | { type: 'mount:propApplied'; reqId: string; nodeId: string; key: string; value: string | number; elapsedMs: number }
  | ({ type: 'mount:propRefused'; reqId: string } & MountRefusal)

export type HostToMount =
  | { type: 'host:requestTree' }
  | { type: 'host:hitTest'; x: number; y: number; mode: 'hover' | 'select' }
  | { type: 'host:select'; nodeId: string | null }
  | { type: 'host:setProp'; reqId: string; nodeId: string; key: string; value: string | number }
  | { type: 'host:reset'; nodeId?: string }

const OWNERSHIPS: readonly string[] = ['LOCAL', 'SHARED_COMPONENT', 'REPEATED_INSTANCE', 'SHARED_TOKEN', 'COMPUTED']
const GROUPS: readonly string[] = ['size_space', 'visual', 'typography', 'text_layout']
const KINDS: readonly string[] = ['text', 'number', 'color', 'select']
const MAX_NODES = 5000
const MAX_DEPTH = 64

export const MOUNT_GROUPS: readonly { id: MountPropGroup; label: string }[] = [
  { id: 'size_space', label: 'Size & Space' },
  { id: 'visual', label: 'Visual' },
  { id: 'typography', label: 'Typography' },
  { id: 'text_layout', label: 'Text & Layout' },
]

/* ---- detection ---- */

/** The mount URL a frame's HTML declares, or null. Only http(s) URLs count. */
export function detectMountUrl(html: string | undefined | null): string | null {
  if (!html || !html.includes(MOUNT_META_NAME)) return null
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const name = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
    if ((name?.[1] ?? name?.[2]) !== MOUNT_META_NAME) continue
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
    const url = (content?.[1] ?? content?.[2] ?? '').trim()
    if (/^https?:\/\/[^\s"'<>]+$/i.test(url)) return url
  }
  return null
}

/* ---- selectors ---- */

export function mountSelector(nodeId: string): string {
  return `${MOUNT_SELECTOR_PREFIX}${nodeId}`
}

export function isMountSelector(selector: string | null | undefined): boolean {
  return typeof selector === 'string' && selector.startsWith(MOUNT_SELECTOR_PREFIX)
}

export function parseMountNodeId(selector: string | null | undefined): string | null {
  if (!isMountSelector(selector)) return null
  const id = selector!.slice(MOUNT_SELECTOR_PREFIX.length)
  return id.length > 0 ? id : null
}

/* ---- validation ---- */

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function parseBounds(v: unknown): MountBounds | null {
  if (!isObj(v) || !num(v.x) || !num(v.y) || !num(v.width) || !num(v.height)) return null
  return { x: v.x, y: v.y, width: v.width, height: v.height }
}

function parseProp(v: unknown): MountProp | null {
  if (!isObj(v)) return null
  if (typeof v.label !== 'string' || !GROUPS.includes(v.group as string) || !KINDS.includes(v.kind as string))
    return null
  if (typeof v.value !== 'string' && !num(v.value)) return null
  const prop: MountProp = {
    label: v.label,
    group: v.group as MountPropGroup,
    kind: v.kind as MountPropKind,
    value: v.value,
    editable: v.editable === true,
  }
  if (typeof v.unit === 'string') prop.unit = v.unit
  if (num(v.min)) prop.min = v.min
  if (num(v.max)) prop.max = v.max
  if (Array.isArray(v.options)) prop.options = v.options.filter((o): o is string => typeof o === 'string')
  if (typeof v.refuseReason === 'string') prop.refuseReason = v.refuseReason
  return prop
}

/** One node and its subtree; null when anything required is malformed. `budget` caps the whole tree. */
export function parseMountNode(v: unknown, budget = { left: MAX_NODES }, depth = 0): MountNode | null {
  if (!isObj(v) || depth > MAX_DEPTH || budget.left-- <= 0) return null
  if (typeof v.id !== 'string' || !v.id || typeof v.name !== 'string' || typeof v.kind !== 'string') return null
  const bounds = parseBounds(v.bounds)
  if (!bounds) return null
  /* an unknown ownership is not LOCAL: edits fail closed */
  const ownership = OWNERSHIPS.includes(v.ownership as string) ? (v.ownership as MountOwnership) : 'COMPUTED'
  const props: Record<string, MountProp> = {}
  if (isObj(v.props)) {
    for (const [key, raw] of Object.entries(v.props)) {
      const prop = parseProp(raw)
      if (prop) props[key] = prop
    }
  }
  const children: MountNode[] = []
  if (Array.isArray(v.children)) {
    for (const child of v.children) {
      const node = parseMountNode(child, budget, depth + 1)
      if (node) children.push(node)
    }
  }
  const node: MountNode = {
    id: v.id,
    name: v.name,
    kind: v.kind,
    bounds,
    ownership,
    usedInCount: num(v.usedInCount) ? v.usedInCount : 1,
    props,
    children,
  }
  if (typeof v.sourceRef === 'string') node.sourceRef = v.sourceRef
  return node
}

/** A mount → host envelope, or null when it is not a well-formed `doop-mount/v1` message. */
export function parseMountMessage(data: unknown): MountToHost | null {
  if (!isObj(data) || data.protocol !== MOUNT_PROTOCOL || typeof data.type !== 'string') return null
  switch (data.type) {
    case 'mount:ready': {
      const vp = isObj(data.viewport) ? data.viewport : null
      return {
        type: 'mount:ready',
        preview: typeof data.preview === 'string' ? data.preview : '',
        viewport: { width: num(vp?.width) ? vp.width : 0, height: num(vp?.height) ? vp.height : 0 },
      }
    }
    case 'mount:tree': {
      if (!num(data.revision) || !Array.isArray(data.nodes)) return null
      const budget = { left: MAX_NODES }
      const nodes: MountNode[] = []
      for (const raw of data.nodes) {
        const node = parseMountNode(raw, budget)
        if (node) nodes.push(node)
      }
      return { type: 'mount:tree', revision: data.revision, nodes }
    }
    case 'mount:selection': {
      if (data.nodeId !== null && typeof data.nodeId !== 'string') return null
      const node = data.node === undefined ? undefined : (parseMountNode(data.node) ?? undefined)
      return { type: 'mount:selection', nodeId: data.nodeId, ...(node ? { node } : {}) }
    }
    case 'mount:hover': {
      if (data.nodeId !== null && typeof data.nodeId !== 'string') return null
      const bounds = parseBounds(data.bounds)
      return { type: 'mount:hover', nodeId: data.nodeId, ...(bounds ? { bounds } : {}) }
    }
    case 'mount:propApplied': {
      if (typeof data.reqId !== 'string' || typeof data.nodeId !== 'string' || typeof data.key !== 'string') return null
      if (typeof data.value !== 'string' && !num(data.value)) return null
      return {
        type: 'mount:propApplied',
        reqId: data.reqId,
        nodeId: data.nodeId,
        key: data.key,
        value: data.value,
        elapsedMs: num(data.elapsedMs) ? data.elapsedMs : 0,
      }
    }
    case 'mount:propRefused': {
      if (typeof data.reqId !== 'string' || typeof data.nodeId !== 'string' || typeof data.key !== 'string') return null
      return {
        type: 'mount:propRefused',
        reqId: data.reqId,
        nodeId: data.nodeId,
        key: data.key,
        ownership: typeof data.ownership === 'string' ? data.ownership : 'UNKNOWN',
        usedInCount: num(data.usedInCount) ? data.usedInCount : 1,
        reason: typeof data.reason === 'string' ? data.reason : 'refused',
      }
    }
    default:
      return null
  }
}

/* ---- pure helpers ---- */

export function emptyMountState(url: string): MountFrameState {
  return {
    url,
    ready: false,
    revision: -1,
    nodes: [],
    selectedId: null,
    selectedNode: null,
    hoverId: null,
    hoverBounds: null,
    refusal: null,
    interact: false,
  }
}

export function findMountNode(nodes: readonly MountNode[], id: string | null): MountNode | null {
  if (!id) return null
  for (const node of nodes) {
    if (node.id === id) return node
    const hit = findMountNode(node.children, id)
    if (hit) return hit
  }
  return null
}

/** Replace one prop's value in a tree, sharing everything else. */
export function withPropValue(nodes: MountNode[], nodeId: string, key: string, value: string | number): MountNode[] {
  return nodes.map((node) => {
    if (node.id === nodeId) {
      const prop = node.props[key]
      return prop ? { ...node, props: { ...node.props, [key]: { ...prop, value } } } : node
    }
    return node.children.length ? { ...node, children: withPropValue(node.children, nodeId, key, value) } : node
  })
}

/** A point in the frame's own pixels, or null when it falls outside the frame. */
export function frameHitPoint(x: number, y: number, width: number, height: number): { x: number; y: number } | null {
  if (!num(x) || !num(y) || x < 0 || y < 0 || x > width || y > height) return null
  return { x: Math.round(x), y: Math.round(y) }
}

/** Client coordinates → the frame's own pixels, for a frame drawn into `rect` at any scale. */
export function clientToFramePoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  frameWidth: number,
  frameHeight: number,
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null
  return frameHitPoint(
    ((clientX - rect.left) * frameWidth) / rect.width,
    ((clientY - rect.top) * frameHeight) / rect.height,
    frameWidth,
    frameHeight,
  )
}

/** A node is editable only when it is the one place a change lands. Anything else is refused up front. */
export function mountEditRefusal(node: MountNode, key: string): MountRefusal | null {
  const prop = node.props[key]
  if (node.ownership !== 'LOCAL') {
    return {
      nodeId: node.id,
      key,
      ownership: node.ownership,
      usedInCount: node.usedInCount,
      reason: prop?.refuseReason ?? `${node.ownership} node: an edit here would change ${node.usedInCount} places`,
    }
  }
  if (prop && !prop.editable) {
    return {
      nodeId: node.id,
      key,
      ownership: node.ownership,
      usedInCount: node.usedInCount,
      reason: prop.refuseReason ?? 'this property is read-only',
    }
  }
  return null
}

export function groupMountProps(node: MountNode): { id: MountPropGroup; label: string; keys: string[] }[] {
  return MOUNT_GROUPS.map((g) => ({
    ...g,
    keys: Object.keys(node.props).filter((k) => node.props[k]!.group === g.id),
  })).filter((g) => g.keys.length > 0)
}

export function mountLayerNodes(nodes: readonly MountNode[]): LayerNode[] {
  return nodes.map((node) => ({
    selector: mountSelector(node.id),
    tag: node.kind,
    label: node.name,
    detail: node.kind,
    kind: node.kind === 'text' ? 'text' : node.kind === 'image' ? 'image' : 'box',
    hidden: false,
    locked: false,
    children: mountLayerNodes(node.children),
  }))
}

/* ---- host runtime: registry, sending, receiving ---- */

const windows = new Map<string, Window>()
let installed = false
let reqCounter = 0
/** reqId → what was asked, so an answer can be matched to its node */
const pending = new Map<string, { frameId: string; nodeId: string; key: string; value: string | number }>()

export function registerMountWindow(frameId: string, win: Window | null): void {
  if (win) windows.set(frameId, win)
  else windows.delete(frameId)
}

export function sendToMount(frameId: string, msg: HostToMount): boolean {
  const win = windows.get(frameId)
  if (!win) return false
  win.postMessage({ protocol: MOUNT_PROTOCOL, frameId, ...msg }, '*')
  return true
}

/** Edit one property. Fails closed: a node that is not LOCAL or a read-only prop never reaches the mount. */
export function setMountProp(
  frameId: string,
  nodeId: string,
  key: string,
  value: string | number,
): MountRefusal | null {
  const st = useStore.getState().mountFrames[frameId]
  const node = st ? findMountNode(st.nodes, nodeId) : null
  if (!node) return null
  const refusal = mountEditRefusal(node, key)
  if (refusal) {
    useStore.getState().patchMountFrame(frameId, { refusal })
    return refusal
  }
  const reqId = `req-${++reqCounter}`
  pending.set(reqId, { frameId, nodeId, key, value })
  sendToMount(frameId, { type: 'host:setProp', reqId, nodeId, key, value })
  return null
}

function frameOfSource(source: MessageEventSource | null): string | null {
  if (!source) return null
  for (const [frameId, win] of windows) if (win === source) return frameId
  return null
}

/** Apply one validated mount message to the store. */
export function applyMountMessage(frameId: string, msg: MountToHost): void {
  const store = useStore.getState()
  const st = store.mountFrames[frameId]
  if (!st) return
  switch (msg.type) {
    case 'mount:ready':
      store.patchMountFrame(frameId, { ready: true })
      sendToMount(frameId, { type: 'host:requestTree' })
      return
    case 'mount:tree': {
      if (msg.revision < st.revision) return
      const selectedNode = findMountNode(msg.nodes, st.selectedId) ?? st.selectedNode
      store.patchMountFrame(frameId, { ready: true, revision: msg.revision, nodes: msg.nodes, selectedNode })
      return
    }
    case 'mount:selection': {
      const node = msg.node ?? findMountNode(st.nodes, msg.nodeId)
      store.patchMountFrame(frameId, { selectedId: msg.nodeId, selectedNode: node, refusal: null })
      /* the host's pick follows, so Layers and the Inspector open on it */
      const picked = store.selectedElement
      const want = msg.nodeId ? mountSelector(msg.nodeId) : null
      if (want) {
        if (picked?.frameId !== frameId || picked.selector !== want)
          store.pickElement({ frameId, selector: want }, true)
      } else if (picked?.frameId === frameId && isMountSelector(picked.selector)) store.pickElement(null)
      return
    }
    case 'mount:hover':
      store.patchMountFrame(frameId, {
        hoverId: msg.nodeId,
        hoverBounds: msg.nodeId ? (msg.bounds ?? findMountNode(st.nodes, msg.nodeId)?.bounds ?? null) : null,
      })
      return
    case 'mount:propApplied': {
      const asked = pending.get(msg.reqId)
      pending.delete(msg.reqId)
      const nodes = withPropValue(st.nodes, msg.nodeId, msg.key, asked?.value ?? msg.value)
      /* the mount confirmed this value: only now may a draft of exactly it go */
      useMountDrafts.getState().clearDraft(frameId, msg.nodeId, msg.key, String(asked?.value ?? msg.value))
      store.patchMountFrame(frameId, {
        nodes,
        selectedNode: findMountNode(nodes, st.selectedId) ?? st.selectedNode,
        refusal: null,
      })
      return
    }
    case 'mount:propRefused': {
      pending.delete(msg.reqId)
      const { type: _type, reqId: _reqId, ...refusal } = msg
      store.patchMountFrame(frameId, { refusal })
      return
    }
  }
}

function onMessage(ev: MessageEvent): void {
  const frameId = frameOfSource(ev.source)
  if (!frameId) return
  const msg = parseMountMessage(ev.data)
  if (msg) applyMountMessage(frameId, msg)
}

/** Listen once for mount messages and mirror the host's element pick into the mount. */
export function installMountBridge(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('message', onMessage)
  useStore.subscribe((s, prev) => {
    if (s.selectedElement === prev.selectedElement) return
    const el = s.selectedElement
    if (el && isMountSelector(el.selector)) {
      const id = parseMountNodeId(el.selector)
      if (id && s.mountFrames[el.frameId]?.selectedId !== id) {
        useStore.getState().patchMountFrame(el.frameId, {
          selectedId: id,
          selectedNode: findMountNode(s.mountFrames[el.frameId]?.nodes ?? [], id),
        })
        sendToMount(el.frameId, { type: 'host:select', nodeId: id })
      }
    }
    /* the pick left this mount (to the host or to another mount frame): clear it there */
    const left = prev.selectedElement
    const stillHere = !!el && isMountSelector(el.selector) && el.frameId === left?.frameId
    if (!stillHere && left && isMountSelector(left.selector) && s.mountFrames[left.frameId]?.selectedId) {
      useStore.getState().patchMountFrame(left.frameId, { selectedId: null, selectedNode: null })
      sendToMount(left.frameId, { type: 'host:select', nodeId: null })
    }
  })
}

/** Test seam: forget every registered window and pending request. */
export function resetMountBridgeForTests(): void {
  windows.clear()
  pending.clear()
  reqCounter = 0
  useMountDrafts.getState().reset()
}
