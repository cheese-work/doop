/**
 * Neutral extension-mount bridge: the host side of the `doop-mount/v1` postMessage contract.
 *
 * A frame whose HTML carries `<meta name="doop-extension-mount" content="https://…">` (or a same-origin `/api/mounts/…` path) is rendered
 * as a live iframe pointing at that URL. The mounted page reports a node tree, selection, hover and
 * property results; the host asks for a tree, hit tests, selection and property edits. The host knows
 * nothing about what is mounted.
 */
import { MOUNT_META_NAME, detectMountUrl } from '../../shared/mountApps'
import { MAX_MOUNT_SESSION_CHARS } from '../../shared/mountSession'
import { MOUNT_PAGE_PROTOCOL, type MountPageCanvas, type MountPageMessage } from '../../shared/mountPage'
import type { LayerNode } from './layers'
import { flushSync } from 'react-dom'
import { canEditOpenCanvas, useStore } from './store'
import { mountDraftKey, useMountDrafts } from './mountDrafts'
import { draftAsFile } from './mountFormat'
import {
  cancelSourceApply,
  discardSourceDraft,
  dropSourceRequests,
  endReread,
  holdForReread,
  holdSourceApply,
  pendingSource,
  type SentSource,
  queueSourceApply,
  resetLiveApplyForTests,
  sendQueuedSource,
  sourceConfirmed,
  sourceRefused,
} from './mountLiveApply'
import {
  forgetLiveEdits,
  forgetLiveEditsWhere,
  keepLiveEdit,
  liveEditWaits,
  requeueLiveEdits,
  resetLiveEditsForTests,
  takeLiveEdits,
  type MountPropEdit,
} from './mountLiveEdits'
import { isMountReleaseCrop, mountCropWindowSize, mountReleaseCrop, sameMountViewportCrop } from './mountViewportCrop'

export const MOUNT_PROTOCOL = 'doop-mount/v1'
const MOUNT_SELECTOR_PREFIX = 'mount:'
export { detectMountUrl }

export type MountOwnership = 'LOCAL' | 'SHARED_COMPONENT' | 'REPEATED_INSTANCE' | 'SHARED_TOKEN' | 'COMPUTED'
export type MountPropGroup = 'size_space' | 'visual' | 'typography' | 'text_layout'
type MountPropKind = 'text' | 'number' | 'color' | 'select'
type MountCapability = 'env' | 'playback' | 'viewportCrop' | 'session' | 'setScreen' | 'insert' | 'tapTargets'
export type MountTheme = 'light' | 'dark'
type MountStackCategory = 'standard' | 'custom'
type MountStackArg = string | number | boolean | null
type MountStackArgs = Record<string, MountStackArg>

interface MountStackCatalogItem {
  id: string
  name: string
  category: MountStackCategory
  summary?: string
  sourceRef?: string
  defaultArgs?: MountStackArgs
}

export interface MountStackCatalog {
  label: string
  items: MountStackCatalogItem[]
}

export interface MountStackItem {
  id: string
  catalogId: string
  name: string
  category: MountStackCategory
  args: MountStackArgs
  enabled: boolean
  sourceRef?: string
  editable: boolean
  /** added in the preview from Design, not in the source (RC-197) */
  preview?: boolean
}

/** The part of a frame a zoomed mount draws: frame-local design px (dp), edges on multiples of 4 dp, inside the frame. */
export interface MountViewportCrop {
  x: number
  y: number
  width: number
  height: number
  /** the density to draw at, 1..16 (the settled camera zoom, rounded up to 1/20) */
  scale: number
  /** the full frame size the rect refers to; both or neither */
  baseWidth?: number
  baseHeight?: number
}

interface MountEnvState {
  theme: MountTheme
  fontScale: number
}

interface MountPlaybackState {
  paused: boolean
  rate: number
  frameTimeMs: number
}

export interface MountInlineEdit {
  nodeId: string
  propKey: string
  initialValue: string
  value: string
}

export interface MountBounds {
  x: number
  y: number
  width: number
  height: number
}

type MountPropOrigin =
  'INLINE_LITERAL' | 'THEME_TOKEN' | 'INHERITED' | 'COMPONENT_DEFAULT' | 'LIVE_OVERRIDE' | 'COMPUTED'

/** One candidate value for a prop: the active one wins, the others are shadowed and say why. */
export interface MountPropLayer {
  origin: MountPropOrigin
  label: string
  value: string | number
  sourceRef?: string
  expression?: string
  active: boolean
  reason?: string
}

interface MountPropProvenance {
  origin: MountPropOrigin
  summary: string
  sourceRef?: string
  expression?: string
  overriddenFrom?: string | number
  chain: MountPropLayer[]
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
  unavailable?: boolean
  refuseReason?: string
  /** the span of a slider track; a typed value may go past it */
  sliderMin?: number
  sliderMax?: number
  provenance?: MountPropProvenance
}

/** A reusable piece of the mounted page: where it is defined, how often it is used, and what it holds. */
export interface MountComponent {
  id: string
  name: string
  sourceFile: string
  line: number | null
  shared: boolean
  instanceCount: number
  instanceNodeIds: string[]
  internalNodeIds: string[]
  /** prop keys the component exposes for editing; empty means every editable prop */
  editableProps: string[]
  /** fully qualified name, for an agent wiring the component into source */
  fqn?: string
  /** fixture props a preview insert starts with */
  defaultProps?: Record<string, MountStackArg>
  /** the mount restricted editableProps but no valid key survived the cap: refuse every shared edit */
  noSharedEdits?: true
}

export interface MountNode {
  id: string
  name: string
  kind: string
  sourceRef?: string
  bounds: MountBounds
  padding?: { top: number; right: number; bottom: number; left: number }
  ownership: MountOwnership
  usedInCount: number
  props: Record<string, MountProp>
  children: MountNode[]
  stack?: MountStackItem[]
  /** `unwired`: inserted in preview only, not yet in source */
  wiredStatus?: 'wired' | 'unwired'
  /** the library component this node renders, when it is one */
  componentId?: string
  /** the mount's own code for the stack items it previews, read-only */
  stackCode?: string
  /** how many stack changes the mount can step back with `host:undoStack` */
  stackUndo?: number
}

/** `OWNERSHIP_LOCKED`: the node is shared or computed. `VALIDATION_ERROR`: the value is not acceptable for a LOCAL prop. */
type MountRefusalCode = 'OWNERSHIP_LOCKED' | 'VALIDATION_ERROR'

export interface MountRefusal {
  code?: MountRefusalCode
  nodeId: string
  key: string
  ownership: string
  usedInCount: number
  reason: string
}

interface MountBadgePath {
  d: string
  fill?: string
  stroke?: string
}

/** A small icon the mount draws next to its frame's name: sanitized path data only, never markup. */
interface MountBadge {
  label: string
  viewBox: string
  paths: MountBadgePath[]
}

/** The call a selected layer comes from: 1-based lines and columns, both ends inclusive. */
interface MountSourceRange {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

export interface MountSource {
  filePath: string
  language: string
  content: string
  highlightLine: number | null
  /** the whole owning call when the mount proves it; drawn instead of `highlightLine` */
  highlightRange?: MountSourceRange | null
  /** the layer this answer is about; another layer's answer highlights nothing */
  nodeId?: string | null
  sha256: string
  readOnly: boolean
  modified?: boolean
  applyEndpoint?: string
}

type MountSourceStatus = 'idle' | 'applying' | 'applied' | 'error'

/** A sample state a mount names for its screen (`mount:ready.sessionPresets`): sent back as is with `host:setSession`. */
export interface MountSessionPreset {
  label: string
  session: string
}

const MAX_SESSION_PRESETS = 20
const MAX_PRESET_LABEL = 60

function parseSessionPresets(v: unknown): MountSessionPreset[] {
  if (!Array.isArray(v)) return []
  const out: MountSessionPreset[] = []
  for (const p of v.slice(0, MAX_SESSION_PRESETS)) {
    if (!isObj(p) || typeof p.label !== 'string' || typeof p.session !== 'string') continue
    const label = p.label.trim().slice(0, MAX_PRESET_LABEL)
    if (!label || p.session.length > MAX_MOUNT_SESSION_CHARS) continue
    out.push({ label, session: p.session })
  }
  return out
}

function parseUnavailable(v: unknown): { code: string; message: string } | null {
  if (!isObj(v)) return null
  const code = typeof v.code === 'string' ? v.code.slice(0, 100) : 'UNAVAILABLE'
  const message =
    typeof v.message === 'string' && v.message.trim() ? v.message.trim().slice(0, 500) : 'This screen cannot draw here.'
  return { code, message }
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
  badge: MountBadge | null
  source: MountSource | null
  sourceStatus: MountSourceStatus
  /** the file whose typed edits are sent by themselves; an unsent draft of any other waits for Apply */
  sourceLive: string | null
  sourceMessage: string | null
  sourceDiff: string | null
  capabilities: MountCapability[]
  env: MountEnvState
  playback: MountPlaybackState
  stackCatalog: MountStackCatalog | null
  inlineEdit: MountInlineEdit | null
  /** every component the mounted page reports; empty when it reports none */
  components: MountComponent[]
  /** the component whose instances the host highlights on the frame */
  highlightComponentId: string | null
  /** the component the Inspector is drilled into (edits there are shared across its instances) */
  componentId: string | null
  /** the build the hosted mount last reported in its `meta.json`; the iframe reloads with `?v=<buildId>` when it advances */
  buildId?: string | null
  /** bumped by the toolbar's Refresh: the mount reloads even when its build has not moved */
  reloadNonce?: number
  /** layout crop: the one the mount has drawn (RC-52), or last posted if unwatched. Written only by the crop controller. */
  appliedCrop: MountViewportCrop | null
  /** crop posted and not drawn yet: iframe already has room for it outside the wrapper clip */
  pendingCrop: MountViewportCrop | null
  /** a clear is posted and not drawn yet: the iframe takes the frame's size (the mount lays the uncropped screen out at
      its window size, RC-93) while the wrapper keeps `appliedCrop`'s place and scale over the old picture (RC-52) */
  pendingClear?: boolean
  /** the controller wants this frame cropped but the 48 MP budget has no room: the frame falls back to server tiles */
  cropDenied: boolean
  /** RC-249: the window (CSS px) the budget granted this frame while a crop is live; null: the crop's own size */
  cropWindow?: Size | null
  /**
   * The live document holds an edit (an applied prop, or a non-default theme or font scale) that a server tile
   * cannot show. Set by `mount:propApplied` and a non-default `mount:env`; cleared by `mount:ready`, because a new
   * document has no overrides. While set, the frame shows its live iframe, never the server zoom tile.
   */
  liveEdited: boolean
  /** the interaction session the mount last reported (capability `session`, shared/mountSession.ts); null until it reports, and again after a reload */
  session: string | null
  /** the screen the mount starts on (`mount:ready`'s `preview`), and the one it shows now (`mount:screen`):
   *  src/lib/mountScreens.ts matches them across frames */
  startScreen: string | null
  screen: string | null
  /** RC-447: the page was handed over already drawn (`mount:firstPaint`), so no cover waits for its first paint */
  painted?: boolean
  /** preview nodes handed to an agent, by node id: the request comment and whom it names */
  wiring: Record<string, { commentId: string; agent: string }>
}

export type MountToHost =
  | {
      type: 'mount:ready'
      preview: string
      viewport: { width: number; height: number }
      badge?: MountBadge
      capabilities?: MountCapability[]
      env?: MountEnvState
      playback?: MountPlaybackState
      stackCatalog?: MountStackCatalog
      components?: MountComponent[]
      /** capability `session`: named sample states a preview can offer and reset to (never real data) */
      sessionPresets?: MountSessionPreset[]
      /** the page cannot draw (no WebGL 2, say): it answers the host but shows only why */
      unavailable?: { code: string; message: string }
    }
  | { type: 'mount:state'; components?: MountComponent[] }
  /** the screen the mount moved to (a tap that navigated); `label` is its human name */
  | { type: 'mount:screen'; preview: string; label?: string }
  /** capability `setScreen`: the screen `host:setScreen` asked for is drawn, or was refused and nothing changed */
  | { type: 'mount:firstPaint'; reqId: string }
  | { type: 'mount:screenRefused'; reqId: string }
  /** capability `session`: what the screen shows in this client right now, opaque to the host */
  | { type: 'mount:session'; session: string }
  | { type: 'mount:tapTargets'; reqId: string; screen: string; targets: MountBounds[] }
  | ({ type: 'mount:source'; reqId?: string } & MountSource)
  | { type: 'mount:sourceApplied'; reqId: string; filePath: string; sha256: string; diff?: string }
  | { type: 'mount:sourceError'; reqId: string; filePath: string; message: string; code?: string }
  | ({ type: 'mount:env' } & MountEnvState)
  | ({ type: 'mount:playback' } & MountPlaybackState)
  | { type: 'mount:tree'; revision: number; nodes: MountNode[] }
  | { type: 'mount:selection'; nodeId: string | null; node?: MountNode }
  | { type: 'mount:hover'; nodeId: string | null; bounds?: MountBounds }
  | { type: 'mount:propApplied'; reqId: string; nodeId: string; key: string; value: string | number; elapsedMs: number }
  | ({ type: 'mount:propRefused'; reqId: string } & MountRefusal)
  /** the answer to `host:captureSnapshot`: the mount's rendered surface as PNG bytes (base64, no data-URL prefix) */
  | { type: 'mount:snapshot'; reqId: string; png: string; width: number; height: number }
  | { type: 'mount:snapshotError'; reqId: string; message: string }

export type HostToMount =
  | { type: 'host:requestTree' }
  | { type: 'host:requestTapTargets'; reqId: string }
  | {
      type: 'host:insertPreviewComponent'
      parentNodeId: string
      insertIndex: number
      componentId: string
      defaultProps: Record<string, MountStackArg>
    }
  | { type: 'host:hitTest'; x: number; y: number; mode: 'hover' | 'select' }
  | { type: 'host:select'; nodeId: string | null }
  | {
      type: 'host:setProp'
      reqId: string
      nodeId: string
      key: string
      value: string | number
      /** set when the user explicitly unlocks a shared component edit */
      allowShared?: boolean
      /** set when the edit lands in a component's shared definition and updates every instance */
      componentId?: string
      shared?: true
      /** one id for every edit of one slider drag, so the mount can take them back as one step */
      gesture?: string
    }
  | { type: 'host:selectComponent'; componentId: string | null }
  | { type: 'host:reset'; nodeId?: string; key?: string; filePath?: string }
  | { type: 'host:requestSource'; reqId?: string; nodeId?: string; filePath?: string }
  | { type: 'host:applySource'; reqId: string; filePath: string; content: string; baseSha256: string }
  | { type: 'host:setEnv'; theme?: MountTheme; fontScale?: number }
  | { type: 'host:setPlayback'; paused?: boolean; rate?: number; stepMs?: number; reset?: boolean }
  | { type: 'host:reorderStack'; nodeId: string; itemIds: string[] }
  | { type: 'host:toggleStackItem'; nodeId: string; itemId: string; enabled: boolean }
  | { type: 'host:addStackItem'; nodeId: string; catalogId: string }
  | { type: 'host:removeStackItem'; nodeId: string; itemId: string }
  | { type: 'host:undoStack'; nodeId: string }
  /** ask for the mount's rendered surface as a PNG at `scale` (answered by `mount:snapshot`) */
  | { type: 'host:captureSnapshot'; reqId: string; scale: number }
  /** ask the mount to supersample its backing surface at `scale` (1..4) while keeping 1x CSS layout */
  | { type: 'host:setRenderScale'; scale: number }
  /** only to a mount that advertises `viewportCrop`: draw just this frame-local rect at `scale` (1..16), or the whole frame on `null` */
  | { type: 'host:setViewportCrop'; crop: MountViewportCrop | null }
  /** only to a mount that advertises `session`: show this session (a peer's, while following), or its initial state on `null` */
  | { type: 'host:setSession'; session: string | null }
  /** only to a mount that advertises `setScreen`: show another of its screens in the same page (RC-303) */
  | { type: 'host:setScreen'; reqId: string; screen: string }

const OWNERSHIPS: readonly string[] = ['LOCAL', 'SHARED_COMPONENT', 'REPEATED_INSTANCE', 'SHARED_TOKEN', 'COMPUTED']
const GROUPS: readonly string[] = ['size_space', 'visual', 'typography', 'text_layout']
const KINDS: readonly string[] = ['text', 'number', 'color', 'select']
const CAPABILITIES: readonly MountCapability[] = [
  'env',
  'playback',
  'viewportCrop',
  'session',
  'setScreen',
  'insert',
  'tapTargets',
]
const MAX_NODES = 5000
const MAX_DEPTH = 64
const MAX_SOURCE_CHARS = 1_000_000
const MAX_STACK_ITEMS = 100
const MAX_STACK_CATALOG_ITEMS = 200
const MAX_STACK_ARGS = 16
const MAX_COMPONENTS = 500
const MAX_COMPONENT_IDS = 5000
const MAX_EDITABLE_PROPS = 200
/* a PNG of a large frame at 3x, as base64 */
const MAX_SNAPSHOT_CHARS = 64_000_000

const MOUNT_GROUPS: readonly { id: MountPropGroup; label: string }[] = [
  { id: 'size_space', label: 'Size & Space' },
  { id: 'visual', label: 'Visual' },
  { id: 'typography', label: 'Typography' },
  { id: 'text_layout', label: 'Text & Layout' },
]

/* ---- badge sanitizing ---- */

const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/
const SAFE_COLOR = /^(?:currentColor|none|#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/
const VIEW_BOX = /^-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3}$/
const MAX_BADGE_PATHS = 16
const MAX_PATH_LENGTH = 4096

/** A badge when every part is safe, else null: one bad path drops the whole icon rather than half-drawing it. */
function sanitizeBadge(v: unknown): MountBadge | null {
  if (!isObj(v) || typeof v.label !== 'string' || typeof v.viewBox !== 'string' || !Array.isArray(v.paths)) return null
  if (!VIEW_BOX.test(v.viewBox.trim()) || v.label.length > 80) return null
  if (v.paths.length === 0 || v.paths.length > MAX_BADGE_PATHS) return null
  const paths: MountBadgePath[] = []
  for (const raw of v.paths) {
    if (!isObj(raw) || typeof raw.d !== 'string') return null
    if (raw.d.length === 0 || raw.d.length > MAX_PATH_LENGTH || !PATH_DATA.test(raw.d)) return null
    const path: MountBadgePath = { d: raw.d }
    for (const key of ['fill', 'stroke'] as const) {
      const color = raw[key]
      if (color === undefined) continue
      if (typeof color !== 'string' || !SAFE_COLOR.test(color)) return null
      path[key] = color
    }
    paths.push(path)
  }
  return { label: v.label, viewBox: v.viewBox.trim(), paths }
}

/* ---- detection ---- */

// `detectMountUrl` lives in `shared/mountApps` so both the canvas and server-side MCP tools share one parser.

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

function parseBounds(v: unknown): MountBounds | null {
  if (!isObj(v) || !num(v.x) || !num(v.y) || !num(v.width) || !num(v.height)) return null
  return { x: v.x, y: v.y, width: v.width, height: v.height }
}

const ORIGINS: readonly string[] = [
  'INLINE_LITERAL',
  'THEME_TOKEN',
  'INHERITED',
  'COMPONENT_DEFAULT',
  'LIVE_OVERRIDE',
  'COMPUTED',
]
const MAX_CHAIN = 8
const MAX_TEXT = 240
const clip = (v: unknown): string | undefined => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : undefined)

function parseLayer(v: unknown): MountPropLayer | null {
  /* the layer's name is `label` or `summary` */
  const name = isObj(v)
    ? typeof v.label === 'string'
      ? v.label
      : typeof v.summary === 'string'
        ? v.summary
        : null
    : null
  if (!isObj(v) || !ORIGINS.includes(v.origin as string) || name === null) return null
  if (typeof v.value !== 'string' && !num(v.value)) return null
  const layer: MountPropLayer = {
    origin: v.origin as MountPropOrigin,
    label: name.slice(0, MAX_TEXT),
    value: typeof v.value === 'string' ? v.value.slice(0, MAX_TEXT) : v.value,
    active: v.active === true,
  }
  const sourceRef = clip(v.sourceRef)
  const expression = clip(v.expression)
  const reason = clip(v.reason)
  if (sourceRef) layer.sourceRef = sourceRef
  if (expression) layer.expression = expression
  if (reason) layer.reason = reason
  return layer
}

/** Optional value-resolution trace. A malformed trace is dropped; the prop itself stays usable. */
function parseProvenance(v: unknown): MountPropProvenance | null {
  if (!isObj(v) || !ORIGINS.includes(v.origin as string) || typeof v.summary !== 'string') return null
  if (!Array.isArray(v.chain)) return null
  const chain: MountPropLayer[] = []
  for (const raw of v.chain.slice(0, MAX_CHAIN)) {
    const layer = parseLayer(raw)
    if (layer) chain.push(layer)
  }
  const out: MountPropProvenance = { origin: v.origin as MountPropOrigin, summary: v.summary.slice(0, MAX_TEXT), chain }
  const sourceRef = clip(v.sourceRef)
  const expression = clip(v.expression)
  if (sourceRef) out.sourceRef = sourceRef
  if (expression) out.expression = expression
  if (typeof v.overriddenFrom === 'string') out.overriddenFrom = v.overriddenFrom.slice(0, MAX_TEXT)
  else if (num(v.overriddenFrom)) out.overriddenFrom = v.overriddenFrom
  return out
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
  if (v.unavailable === true) prop.unavailable = true
  if (typeof v.unit === 'string') prop.unit = v.unit
  if (num(v.min)) prop.min = v.min
  if (num(v.max)) prop.max = v.max
  if (Array.isArray(v.options)) prop.options = v.options.filter((o): o is string => typeof o === 'string')
  if (typeof v.refuseReason === 'string') prop.refuseReason = v.refuseReason
  if (num(v.sliderMin)) prop.sliderMin = v.sliderMin
  if (num(v.sliderMax)) prop.sliderMax = v.sliderMax
  const provenance = parseProvenance(v.provenance)
  if (provenance) prop.provenance = provenance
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
  if (v.wiredStatus === 'wired' || v.wiredStatus === 'unwired') node.wiredStatus = v.wiredStatus
  if (typeof v.componentId === 'string' && v.componentId) node.componentId = v.componentId
  const stack = parseStack(v.stack)
  if (stack) node.stack = stack
  if (typeof v.stackCode === 'string') node.stackCode = v.stackCode
  if (num(v.stackUndo) && Number.isInteger(v.stackUndo) && v.stackUndo > 0) node.stackUndo = v.stackUndo
  const p = v.padding
  if (
    isObj(p) &&
    num(p.top) &&
    num(p.right) &&
    num(p.bottom) &&
    num(p.left) &&
    p.top >= 0 &&
    p.right >= 0 &&
    p.bottom >= 0 &&
    p.left >= 0
  ) {
    node.padding = { top: p.top, right: p.right, bottom: p.bottom, left: p.left }
  }
  return node
}

const strings = (v: unknown, cap: number): string[] =>
  Array.isArray(v) ? v.slice(0, cap).filter((x): x is string => typeof x === 'string' && x.length > 0) : []

/** One component, or null when it has no id or name. The rest falls back to a sensible default. */
function parseMountComponent(v: unknown): MountComponent | null {
  if (!isObj(v) || typeof v.id !== 'string' || !v.id || typeof v.name !== 'string' || !v.name) return null
  /* [] means every editable prop, so a restriction that keeps no key inside the cap must fail closed, not open. The
     component stays listed (never dropped), so a later tree cannot rebuild it with every editable prop. */
  const editableProps = strings(v.editableProps, MAX_EDITABLE_PROPS)
  const noSharedEdits = Array.isArray(v.editableProps) && v.editableProps.length > 0 && editableProps.length === 0
  const instanceNodeIds = strings(v.instanceNodeIds, MAX_COMPONENT_IDS)
  const instanceCount =
    num(v.instanceCount) && v.instanceCount >= 0 ? Math.floor(v.instanceCount) : Math.max(1, instanceNodeIds.length)
  const defaultProps: Record<string, MountStackArg> = {}
  if (isObj(v.defaultProps)) {
    for (const [k, x] of Object.entries(v.defaultProps).slice(0, 50)) {
      if (x === null || ['string', 'number', 'boolean'].includes(typeof x)) defaultProps[k] = x as MountStackArg
    }
  }
  return {
    ...(typeof v.fqn === 'string' && v.fqn ? { fqn: v.fqn.slice(0, MAX_TEXT) } : {}),
    ...(Object.keys(defaultProps).length ? { defaultProps } : {}),
    id: v.id,
    name: v.name.slice(0, MAX_TEXT),
    sourceFile: typeof v.sourceFile === 'string' ? v.sourceFile.slice(0, MAX_TEXT) : '',
    line: num(v.line) && v.line >= 1 ? Math.floor(v.line) : null,
    shared: typeof v.shared === 'boolean' ? v.shared : instanceCount > 1,
    instanceCount,
    instanceNodeIds,
    internalNodeIds: strings(v.internalNodeIds, MAX_COMPONENT_IDS),
    editableProps,
    ...(noSharedEdits ? { noSharedEdits: true as const } : {}),
  }
}

/** The `components[]` of a message, or undefined when the field is absent (older mounts) or not a list. */
function parseMountComponents(v: unknown): MountComponent[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: MountComponent[] = []
  const seen = new Set<string>()
  for (const raw of v.slice(0, MAX_COMPONENTS)) {
    const c = parseMountComponent(raw)
    if (c && !seen.has(c.id)) {
      seen.add(c.id)
      out.push(c)
    }
  }
  return out
}

function parseCapabilities(v: unknown): MountCapability[] {
  if (!Array.isArray(v)) return []
  const out: MountCapability[] = []
  for (const item of v) {
    if (typeof item === 'string' && (CAPABILITIES as readonly string[]).includes(item)) {
      const cap = item as MountCapability
      if (!out.includes(cap)) out.push(cap)
    }
  }
  return out
}

function parseStackArgs(v: unknown): MountStackArgs | undefined {
  if (!isObj(v)) return undefined
  const out: MountStackArgs = {}
  for (const [key, value] of Object.entries(v).slice(0, MAX_STACK_ARGS)) {
    if (!key || key.length > MAX_TEXT) continue
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || num(value)) {
      out[key] = typeof value === 'string' ? value.slice(0, MAX_TEXT) : value
    }
  }
  return out
}

function parseStackCategory(v: unknown): MountStackCategory | null {
  return v === 'standard' || v === 'custom' ? v : null
}

function parseStackCatalogItem(v: unknown): MountStackCatalogItem | null {
  if (!isObj(v) || typeof v.id !== 'string' || !v.id || typeof v.name !== 'string' || !v.name) return null
  const category = parseStackCategory(v.category)
  if (!category) return null
  const item: MountStackCatalogItem = {
    id: v.id.slice(0, MAX_TEXT),
    name: v.name.slice(0, MAX_TEXT),
    category,
  }
  const summary = clip(v.summary)
  if (summary) item.summary = summary
  const sourceRef = clip(v.sourceRef)
  if (sourceRef) item.sourceRef = sourceRef
  const defaultArgs = parseStackArgs(v.defaultArgs)
  if (defaultArgs) item.defaultArgs = defaultArgs
  return item
}

function parseStackCatalog(v: unknown): MountStackCatalog | null {
  if (!isObj(v) || typeof v.label !== 'string' || !v.label || !Array.isArray(v.items)) return null
  const items: MountStackCatalogItem[] = []
  for (const raw of v.items.slice(0, MAX_STACK_CATALOG_ITEMS)) {
    const item = parseStackCatalogItem(raw)
    if (item) items.push(item)
  }
  return { label: v.label.slice(0, MAX_TEXT), items }
}

function parseStackItem(v: unknown): MountStackItem | null {
  if (
    !isObj(v) ||
    typeof v.id !== 'string' ||
    !v.id ||
    typeof v.catalogId !== 'string' ||
    !v.catalogId ||
    typeof v.name !== 'string' ||
    !v.name ||
    typeof v.enabled !== 'boolean' ||
    typeof v.editable !== 'boolean'
  )
    return null
  const category = parseStackCategory(v.category)
  const args = parseStackArgs(v.args)
  if (!category || !args) return null
  const item: MountStackItem = {
    id: v.id.slice(0, MAX_TEXT),
    catalogId: v.catalogId.slice(0, MAX_TEXT),
    name: v.name.slice(0, MAX_TEXT),
    category,
    args,
    enabled: v.enabled,
    editable: v.editable,
  }
  const sourceRef = clip(v.sourceRef)
  if (sourceRef) item.sourceRef = sourceRef
  if (v.preview === true) item.preview = true
  return item
}

function parseStack(v: unknown): MountStackItem[] | undefined {
  if (!Array.isArray(v)) return undefined
  const stack: MountStackItem[] = []
  for (const raw of v.slice(0, MAX_STACK_ITEMS)) {
    const item = parseStackItem(raw)
    if (item) stack.push(item)
  }
  return stack
}

function parseEnvState(v: unknown): MountEnvState | null {
  if (!isObj(v)) return null
  if (v.theme !== 'light' && v.theme !== 'dark') return null
  if (!num(v.fontScale) || v.fontScale <= 0 || v.fontScale > 8) return null
  return { theme: v.theme, fontScale: v.fontScale }
}

function parsePlaybackState(v: unknown): MountPlaybackState | null {
  if (!isObj(v) || typeof v.paused !== 'boolean') return null
  if (!num(v.rate) || v.rate <= 0 || v.rate > 16) return null
  const frameTimeMs = num(v.frameTimeMs) && v.frameTimeMs >= 0 ? v.frameTimeMs : 0
  return { paused: v.paused, rate: v.rate, frameTimeMs }
}

/** a screen id or label longer than this is not one */
const MAX_SCREEN_CHARS = 200

function parseSourceRange(raw: unknown): MountSourceRange | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const [startLine, startColumn, endLine, endColumn] = [r.startLine, r.startColumn, r.endLine, r.endColumn].map((v) =>
    Number.isInteger(v) && (v as number) >= 1 ? (v as number) : null,
  )
  if (!startLine || !startColumn || !endLine || !endColumn) return null
  if (endLine < startLine || (endLine === startLine && endColumn < startColumn)) return null
  return { startLine, startColumn, endLine, endColumn }
}

/** A mount → host envelope, or null when it is not a well-formed `doop-mount/v1` message. */
export function parseMountMessage(data: unknown): MountToHost | null {
  if (!isObj(data) || data.protocol !== MOUNT_PROTOCOL || typeof data.type !== 'string') return null
  switch (data.type) {
    case 'mount:ready': {
      const vp = isObj(data.viewport) ? data.viewport : null
      const badge = data.badge === undefined ? null : sanitizeBadge(data.badge)
      const capabilities = parseCapabilities(data.capabilities)
      const env = data.env === undefined ? null : parseEnvState(data.env)
      const playback = data.playback === undefined ? null : parsePlaybackState(data.playback)
      const stackCatalog = data.stackCatalog === undefined ? null : parseStackCatalog(data.stackCatalog)
      const components = parseMountComponents(data.components)
      const sessionPresets = parseSessionPresets(data.sessionPresets)
      const unavailable = parseUnavailable(data.unavailable)
      return {
        type: 'mount:ready',
        preview: typeof data.preview === 'string' ? data.preview : '',
        viewport: { width: num(vp?.width) ? vp.width : 0, height: num(vp?.height) ? vp.height : 0 },
        ...(badge ? { badge } : {}),
        ...(capabilities.length > 0 ? { capabilities } : {}),
        ...(env ? { env } : {}),
        ...(playback ? { playback } : {}),
        ...(stackCatalog ? { stackCatalog } : {}),
        ...(components ? { components } : {}),
        ...(sessionPresets.length > 0 ? { sessionPresets } : {}),
        ...(unavailable ? { unavailable } : {}),
      }
    }
    case 'mount:snapshot': {
      if (typeof data.reqId !== 'string') return null
      if (typeof data.error === 'string') {
        return {
          type: 'mount:snapshotError',
          reqId: data.reqId,
          message: data.error || 'the snapshot could not be captured',
        }
      }
      const errObj = data.error && typeof data.error === 'object' ? (data.error as Record<string, unknown>) : null
      if (errObj) {
        return {
          type: 'mount:snapshotError',
          reqId: data.reqId,
          message: typeof errObj.message === 'string' ? errObj.message : 'the snapshot could not be captured',
        }
      }
      const raw = typeof data.png === 'string' ? data.png : typeof data.dataUrl === 'string' ? data.dataUrl : null
      if (!raw) return null
      /* a data URL is accepted as well as bare base64 */
      const png = raw.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
      if (!png || png.length > MAX_SNAPSHOT_CHARS) return null
      return {
        type: 'mount:snapshot',
        reqId: data.reqId,
        png,
        width: num(data.width) && data.width > 0 ? data.width : 0,
        height: num(data.height) && data.height > 0 ? data.height : 0,
      }
    }
    case 'mount:snapshotError': {
      if (typeof data.reqId !== 'string') return null
      return {
        type: 'mount:snapshotError',
        reqId: data.reqId,
        message: typeof data.message === 'string' ? data.message : 'the snapshot could not be captured',
      }
    }
    case 'mount:state': {
      const components = parseMountComponents(data.components)
      return { type: 'mount:state', ...(components ? { components } : {}) }
    }
    case 'mount:screen': {
      if (typeof data.preview !== 'string' || !data.preview || data.preview.length > MAX_SCREEN_CHARS) return null
      const label =
        typeof data.label === 'string' && data.label && data.label.length <= MAX_SCREEN_CHARS ? data.label : undefined
      return { type: 'mount:screen', preview: data.preview, ...(label ? { label } : {}) }
    }
    case 'mount:firstPaint':
    case 'mount:screenRefused':
      return typeof data.reqId === 'string'
        ? { type: data.drawn === false ? 'mount:screenRefused' : data.type, reqId: data.reqId } // no frame drawn: failed
        : null
    case 'mount:tapTargets': {
      if (typeof data.reqId !== 'string' || typeof data.screen !== 'string' || !Array.isArray(data.targets)) return null
      const targets: MountBounds[] = []
      for (const raw of data.targets.slice(0, MAX_NODES)) {
        const bounds = parseBounds(raw)
        if (bounds && bounds.width > 0 && bounds.height > 0) targets.push(bounds)
      }
      return { type: 'mount:tapTargets', reqId: data.reqId, screen: data.screen, targets }
    }
    case 'mount:session': {
      if (typeof data.session !== 'string' || data.session.length > MAX_MOUNT_SESSION_CHARS) return null
      return { type: 'mount:session', session: data.session }
    }
    case 'mount:source': {
      if (typeof data.filePath !== 'string' || !data.filePath || typeof data.content !== 'string') return null
      if (data.content.length > MAX_SOURCE_CHARS || typeof data.sha256 !== 'string') return null
      return {
        type: 'mount:source',
        filePath: data.filePath,
        language: typeof data.language === 'string' ? data.language : 'text',
        content: data.content,
        highlightLine: num(data.highlightLine) && data.highlightLine >= 1 ? Math.floor(data.highlightLine) : null,
        highlightRange: parseSourceRange(data.highlightRange),
        ...(typeof data.reqId === 'string' ? { reqId: data.reqId } : {}),
        ...(typeof data.nodeId === 'string' || data.nodeId === null ? { nodeId: data.nodeId } : {}),
        sha256: data.sha256,
        readOnly: data.readOnly === true,
        ...(typeof data.modified === 'boolean' ? { modified: data.modified } : {}),
        ...(typeof data.applyEndpoint === 'string' ? { applyEndpoint: data.applyEndpoint } : {}),
      }
    }
    case 'mount:sourceApplied': {
      /* the mount names the new digest `sha256` or `newSha256` */
      const sha =
        typeof data.sha256 === 'string' ? data.sha256 : typeof data.newSha256 === 'string' ? data.newSha256 : null
      if (typeof data.reqId !== 'string' || typeof data.filePath !== 'string' || !sha) return null
      const diff = typeof data.diff === 'string' && data.diff.length <= MAX_SOURCE_CHARS ? data.diff : undefined
      return {
        type: 'mount:sourceApplied',
        reqId: data.reqId,
        filePath: data.filePath,
        sha256: sha,
        ...(diff !== undefined ? { diff } : {}),
      }
    }
    case 'mount:sourceError': {
      if (typeof data.reqId !== 'string') return null
      return {
        type: 'mount:sourceError',
        reqId: data.reqId,
        filePath: typeof data.filePath === 'string' ? data.filePath : '',
        message: typeof data.message === 'string' ? data.message : 'the source could not be applied',
        ...(typeof data.code === 'string' ? { code: data.code } : {}),
      }
    }
    case 'mount:env': {
      const env = parseEnvState(data.env ?? data)
      return env ? { type: 'mount:env', ...env } : null
    }
    case 'mount:playback': {
      const playback = parsePlaybackState(data.playback ?? data)
      return playback ? { type: 'mount:playback', ...playback } : null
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
        ...(data.code === 'OWNERSHIP_LOCKED' || data.code === 'VALIDATION_ERROR' ? { code: data.code } : {}),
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
    badge: null,
    source: null,
    sourceStatus: 'idle',
    sourceLive: null,
    sourceMessage: null,
    sourceDiff: null,
    capabilities: [],
    env: { theme: 'light', fontScale: 1 },
    playback: { paused: false, rate: 1, frameTimeMs: 0 },
    stackCatalog: null,
    inlineEdit: null,
    components: [],
    session: null,
    startScreen: null,
    screen: null,
    highlightComponentId: null,
    componentId: null,
    appliedCrop: null,
    pendingCrop: null,
    cropDenied: false,
    liveEdited: false,
    wiring: {},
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

/** The layers from the root down to `id`, itself last; empty when the tree has no such layer. */
function mountNodePath(nodes: readonly MountNode[], id: string): MountNode[] {
  for (const node of nodes) {
    if (node.id === id) return [node]
    const below = mountNodePath(node.children, id)
    if (below.length) return [node, ...below]
  }
  return []
}

/** The separator of a layer's id path: ids hold `/`, `:` and `#`, never a spaced `>`. */
export const MOUNT_PATH_SEPARATOR = ' > '

/** A layer by where it sits, `mount:<rootId> > … > <nodeId>`: what a designer's comment is pinned by, so an agent
 *  reads the layer's ancestry as well as its id. A layer the tree does not hold is its bare `mount:<nodeId>`. */
export function mountPathSelector(nodes: readonly MountNode[], id: string): string {
  const path = mountNodePath(nodes, id)
  return `${MOUNT_SELECTOR_PREFIX}${(path.length ? path.map((n) => n.id) : [id]).join(MOUNT_PATH_SEPARATOR)}`
}

/** Replace one prop's value in a tree, sharing everything else. */
function withPropValue(nodes: MountNode[], nodeId: string, key: string, value: string | number): MountNode[] {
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

export function findMountComponent(components: readonly MountComponent[], id: string | null): MountComponent | null {
  return id ? (components.find((c) => c.id === id) ?? null) : null
}

/**
 * The component whose shared definition an edit to `nodeId` may change: only while the Inspector is drilled into
 * that component, and only for a node that is one of its internals.
 */
export function sharedEditComponent(
  st: Pick<MountFrameState, 'components' | 'componentId'> | undefined,
  node: MountNode,
): MountComponent | null {
  if (!st) return null
  const component = findMountComponent(st.components, st.componentId)
  if (!component || !component.internalNodeIds.includes(node.id)) return null
  return node.ownership === 'SHARED_COMPONENT' || node.ownership === 'REPEATED_INSTANCE' ? component : null
}

/** A node is editable only when it is the one place a change lands, or an explicit shared edit is active. */
export function mountEditRefusal(
  node: MountNode,
  key: string,
  sharedOrUnlocked: MountComponent | boolean | null = false,
): MountRefusal | null {
  const prop = node.props[key]
  const shared = typeof sharedOrUnlocked === 'object' ? sharedOrUnlocked : null
  const unlocked = sharedOrUnlocked === true
  if (shared && (node.ownership === 'SHARED_COMPONENT' || node.ownership === 'REPEATED_INSTANCE')) {
    if (shared.noSharedEdits || (shared.editableProps.length > 0 && !shared.editableProps.includes(key))) {
      return {
        nodeId: node.id,
        key,
        ownership: node.ownership,
        usedInCount: node.usedInCount,
        reason: `${shared.name} does not expose this property for editing`,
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
  if (node.ownership !== 'LOCAL' && !(unlocked && node.ownership === 'SHARED_COMPONENT')) {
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

export function mountLayerNodes(nodes: readonly MountNode[], wired?: ReadonlySet<string>): LayerNode[] {
  return nodes.map((node) => ({
    selector: mountSelector(node.id),
    tag: node.kind,
    label: node.name,
    detail: node.wiredStatus === 'unwired' && !wired?.has(node.id) ? `${node.kind} · ⚠ Unwired` : node.kind,
    kind: node.kind === 'text' ? 'text' : node.kind === 'image' ? 'image' : 'box',
    hidden: false,
    locked: false,
    children: mountLayerNodes(node.children, wired),
  }))
}

const NON_INLINE_TEXT_KEY =
  /(?:url|uri|src|href|path|file|video|audio|image|img|icon|asset|shader|endpoint|mime|type|id)$/i
const NON_INLINE_TEXT_VAL =
  /^(?:https?:\/\/|\/|data:)|\.(?:mp4|webm|mov|m3u8|png|jpe?g|webp|svg|gif|kt|tsx?|json)(?:\?|$)/i

/** The editable display-text prop of a node, if it has one: what a double-click on a text node goes to.
 *  Excludes asset URLs / file paths (e.g. `videoUrl: ".../sample-reel.mp4"`) and full-frame non-text containers. */
export function mountTextPropKey(node: MountNode | null): string | null {
  if (!node || node.ownership !== 'LOCAL') return null
  const isFullFrameContainer =
    node.bounds.width >= 300 && node.bounds.height >= 240 && !/text|label|title|heading|button/i.test(node.kind)
  if (isFullFrameContainer) return null
  for (const [key, prop] of Object.entries(node.props)) {
    if (prop.kind !== 'text' || !prop.editable) continue
    if (NON_INLINE_TEXT_KEY.test(key)) continue
    if (NON_INLINE_TEXT_VAL.test(String(prop.value ?? '').trim())) continue
    return key
  }
  return null
}

/* ---- host runtime: registry, sending, receiving ---- */

const windows = new Map<string, Window>()
const mountOrigins = new WeakMap<Window, string>()
let installed = false
let reqCounter = 0
/** frameId → the last source request sent, so an answer to an older one is dropped */
const SOURCE_REQ_PREFIX = 'src-'
const latestSourceReq = new Map<string, string>()

/** Asks the mount for a node's or a file's source; only the answer to the newest ask is shown. */
export function requestMountSource(frameId: string, target: { nodeId?: string; filePath?: string } = {}): void {
  const reqId = `${SOURCE_REQ_PREFIX}${++reqCounter}`
  latestSourceReq.set(frameId, reqId)
  sendToMount(frameId, { type: 'host:requestSource', reqId, ...target })
}
/**
 * reqId → what was asked, and the tree revision it was asked at, so an answer can be matched to its node; `undone` once a stack
 * Undo of its node, or a reset of it, was sent after it, which the mount applies after it
 */
type PendingEdit = MountPropEdit & { frameId: string; url: string; revision: number; undone?: true }
const pending = new Map<string, PendingEdit>()
const editOf = ({ frameId: _f, url: _u, revision: _r, undone: _d, ...edit }: PendingEdit): MountPropEdit => edit
/** Drop the edits, kept or unanswered, of the frames `gone` names: none is sent again, and no late answer brings one back. */
function dropFrameEdits(gone: (frameId: string) => boolean): void {
  forgetLiveEditsWhere(gone)
  for (const [reqId, asked] of pending) if (gone(asked.frameId)) pending.delete(reqId)
}
/** one refusal of a typed value; `gen` tells it from a later refusal of the same value */
interface RefusedDraft {
  frameId: string
  nodeId: string
  key: string
  value: string
  gen: number
}
let refusalGen = 0
/** draft key → the last value the mount refused for it, so a confirmed Reset clears exactly that draft (RC-269) */
const refusedDrafts = new Map<string, RefusedDraft>()
/** frameId → the Design resets sent and not yet shown by a tree, each with the refusals it was sent after */
const pendingResets = new Map<string, { nodeId: string; key?: string; refused: RefusedDraft[] }[]>()
/** reqId → who is waiting for a snapshot of which frame */
const pendingSnapshots = new Map<string, { frameId: string; settle: (png: Blob | null) => void }>()

/** How long a mount gets to answer `host:captureSnapshot` before the caller falls back. */
const MOUNT_SNAPSHOT_TIMEOUT_MS = 8_000

function base64ToBlob(base64: string, type: string): Blob | null {
  try {
    const bin = atob(base64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new Blob([bytes], { type })
  } catch {
    return null
  }
}

/** How a capture treats the frame's live crop (see the crop controller below). */
export type MountSnapshotMode =
  /** today's capture: whatever the mount draws now */
  | 'plain'
  /** export: take the crop off, capture the whole frame, put the latest wanted crop back */
  | 'fullFrame'
  /** keep-alive: wait until the crop clears, then capture */
  | 'whenUncropped'
  /** backdrop queue: answer null at once while cropped */
  | 'skipIfCropped'

const snapshotErrors = new Map<string, string>()

/** What the mount said when it refused its last capture. */
export function mountSnapshotError(frameId: string): string | undefined {
  return snapshotErrors.get(frameId)
}

/** One capture, asked of the mount now. `cancel` settles it null. */
function startSnapshot(frameId: string, scale: number, timeoutMs: number) {
  snapshotErrors.delete(frameId)
  let cancel: () => void = () => {}
  const promise = new Promise<Blob | null>((resolve) => {
    const reqId = `snap-${++reqCounter}`
    const timer = setTimeout(() => settle(null), timeoutMs)
    function settle(png: Blob | null) {
      clearTimeout(timer)
      pendingSnapshots.delete(reqId)
      resolve(png)
    }
    cancel = () => settle(null)
    pendingSnapshots.set(reqId, { frameId, settle })
    /* RC-447: mid-switch the page still draws the screen it is leaving */
    if (switches.has(frameId) || !sendToMount(frameId, { type: 'host:captureSnapshot', reqId, scale })) settle(null)
  })
  return { promise, cancel }
}

/**
 * Ask the live mount for a PNG of what it is showing, at `scale`. Resolves null when the frame has no
 * registered window, the mount reports an error, or it does not answer within `timeoutMs` — the caller
 * decides what to fall back to. `mode` says what to do while the frame is cropped (default `plain`: nothing).
 */
export function requestMountSnapshot(
  frameId: string,
  scale = 1,
  timeoutMs = MOUNT_SNAPSHOT_TIMEOUT_MS,
  mode: MountSnapshotMode = 'plain',
): Promise<Blob | null> {
  if (mode === 'plain') return startSnapshot(frameId, scale, timeoutMs).promise
  const rec = cropRecord(frameId)
  if (mode === 'skipIfCropped') {
    return rec.sent ? Promise.resolve(null) : startSnapshot(frameId, scale, timeoutMs).promise
  }
  if (mode === 'whenUncropped') {
    if (!rec.sent) return startSnapshot(frameId, scale, timeoutMs).promise
    return new Promise((resolve) => {
      rec.deferred?.resolve(null)
      rec.deferred = { scale, timeoutMs, resolve }
    })
  }
  return new Promise((resolve) => {
    const lease = { scale, timeoutMs, resolve }
    if (rec.lease) rec.queue.push(lease)
    else runLease(frameId, rec, lease)
  })
}

/* ---- crop controller: one record per frame, the only writer of `appliedCrop` and of `host:setViewportCrop` ---- */

interface CropLease {
  scale: number
  timeoutMs: number
  resolve: (png: Blob | null) => void
}

interface CropRecord {
  /** the latest crop the hook asked for */
  wanted: MountViewportCrop | null
  /** the last crop posted to the mount */
  sent: MountViewportCrop | null
  /** an export capture is in flight: the crop is off on the wire and `wanted` is not posted */
  lease: { cancel: () => void } | null
  /** exports waiting for the lease */
  queue: CropLease[]
  /** one background capture waiting for the crop to clear */
  deferred: { scale: number; timeoutMs: number; resolve: (png: Blob | null) => void } | null
  /** bumped on every reset, so work started before it cannot touch the new state */
  gen: number
  /** RC-249: the stage the crop was measured on, the px the budget charges for `sent` once it is drawn (a granted
      window's backing, or the crop's own), the px of a grant waiting for canvases to shrink, and a clear waiting
      behind the release crop */
  stage?: Size
  charge?: number
  granted?: number
  reserved?: number
  releasing?: { after: (() => void)[]; timer: ReturnType<typeof setTimeout> } | null
}
type Size = { width: number; height: number }

/** Sum of `w x h x scale^2 x dpr^2` over every sent crop stays at or below this (about 192 MB of RGBA). */
export const MOUNT_CROP_BUDGET_PX = 48_000_000

const cropRecords = new Map<string, CropRecord>()

function cropRecord(frameId: string): CropRecord {
  let rec = cropRecords.get(frameId)
  if (!rec) {
    rec = { wanted: null, sent: null, lease: null, queue: [], deferred: null, gen: 0 }
    cropRecords.set(frameId, rec)
  }
  return rec
}

const cropDpr = () => {
  const dpr = (globalThis as { devicePixelRatio?: number }).devicePixelRatio
  return typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0 ? dpr : 1
}

const cropCost = (c: MountViewportCrop) => c.width * c.height * c.scale * c.scale * cropDpr() * cropDpr()

/** A copy with only the wire fields (a geometry result's `soft` flag stays on this side). */
function wireCrop(c: MountViewportCrop): MountViewportCrop {
  const out: MountViewportCrop = { x: c.x, y: c.y, width: c.width, height: c.height, scale: c.scale }
  if (c.baseWidth !== undefined && c.baseHeight !== undefined) {
    out.baseWidth = c.baseWidth
    out.baseHeight = c.baseHeight
  }
  return out
}

/** Post a crop (or null) and record it as sent; layout moves when the mount draws it, or at once if unwatched. */
function postCrop(frameId: string, rec: CropRecord, crop: MountViewportCrop | null): boolean {
  const watched = watchMountFrames(frameId)
  if (watched && needsCanvasGrowthWait(frameId, crop)) {
    rec.sent = crop
    handOverCrop(frameId, crop, true)
    return true
  }
  if (!sendToMount(frameId, { type: 'host:setViewportCrop', crop })) return false
  rec.sent = crop
  if (watched) handOverCrop(frameId, crop, false)
  else {
    dropHandover(frameId)
    useStore.getState().patchMountFrame(frameId, { appliedCrop: crop, pendingCrop: null, pendingClear: false })
  }
  return true
}

/* ---- crop hand-over (RC-52): align layout, crop draw and canvas backing-store resize ---- */

/** Fallback timeout when a watched mount never draws (stalled, hidden or throttled). */
export const CROP_HANDOVER_MAX_MS = 1000
/** Max time a growing crop waits for a canvas backing buffer to resize before posting anyway. */
export const CROP_RESIZE_WAIT_MS = 150

type CropHandover = {
  posted: MountViewportCrop | null
  received: MountViewportCrop | null | undefined
  awaitResize: boolean
  resizeTimer: ReturnType<typeof setTimeout> | null
  timer: ReturnType<typeof setTimeout>
}
type WatchEntry = { frameId: string; canvas: HTMLCanvasElement | null; observer: MutationObserver | null }

const handovers = new Map<string, CropHandover>()
const canvasSyncCallbacks = new Map<string, () => void>()
const WATCH = Symbol('doop-crop-watch')
type WatchedWindow = Window & { [WATCH]?: WatchEntry }

type PageState = Extract<MountPageMessage, { type: 'page:state' }>
const pageStates = new WeakMap<Window, PageState>()

/** The page's own background colour, when it is one. */
export function mountPageBackground(win: Window | null | undefined): string | undefined {
  return win ? pageStates.get(win)?.background : undefined
}

/** A mounted page is someone's app code: take only numbers and a plain colour from it. */
function readPageState(data: PageState): PageState | null {
  const size = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 32768
  const c = data.canvas
  if (![data.dpr, data.innerWidth, data.innerHeight].every(size)) return null
  if (c && ![c.width, c.height, c.clientWidth, c.clientHeight].every(size)) return null
  const colour = /^rgba?\([\d., %/]+\)$/.test(data.background) && data.background !== 'rgba(0, 0, 0, 0)'
  return { ...data, background: colour ? data.background : '' }
}

const asCrop = (value: unknown): MountViewportCrop | null | undefined => {
  if (value === null) return null
  const c = value as MountViewportCrop | undefined
  return c && [c.x, c.y, c.width, c.height, c.scale].every(Number.isFinite) ? c : undefined
}

function onPageMessage(frameId: string, source: Window, data: MountPageMessage) {
  const state = data.type === 'page:state' ? readPageState(data) : null
  if (!state || watchedCanvas(source as WatchedWindow) !== undefined) return
  pageStates.set(source, state)
  const h = handovers.get(frameId)
  const drawn = asCrop(state.received)
  if (h && drawn !== undefined) h.received = drawn
  if (h && h.received !== undefined) settleHandover(frameId)
  onMountCanvasChange(frameId)
}

const clearHandoverTimers = (h: CropHandover) => {
  clearTimeout(h.timer)
  if (h.resizeTimer) clearTimeout(h.resizeTimer)
}

function findMountCanvas(root: Document | ShadowRoot | null | undefined): HTMLCanvasElement | null {
  if (!root) return null
  try {
    const hit = root.querySelector('canvas')
    if (hit) return hit
    for (const el of root.querySelectorAll('*')) {
      const nested = el.shadowRoot ? findMountCanvas(el.shadowRoot) : null
      if (nested) return nested
    }
  } catch {
    return null
  }
  return null
}

/** Ratio between a mount `<canvas>` backing buffer (CSS px) and its CSS box, or `{ x: 1, y: 1 }` when matched. */
export function computeCanvasScaleCompensation(
  win: Window | null | undefined,
  cached?: HTMLCanvasElement | null,
): { x: number; y: number; canvas: MountPageCanvas | null; bufW: number; bufH: number } {
  const none = { x: 1, y: 1, canvas: null, bufW: 0, bufH: 0 }
  if (!win) return none
  try {
    /* Match the bitmap in this render task when its document can be read. */
    let page: PageState | undefined
    let canvas: MountPageCanvas | null = null
    try {
      const doc = win.document
      if (doc) canvas = cached?.isConnected ? cached : findMountCanvas(doc)
      else page = pageStates.get(win)
    } catch {
      page = pageStates.get(win)
    }
    if (page) canvas = page.canvas
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return { ...none, canvas: canvas ?? null }
    const ratio = page ? page.dpr : win.devicePixelRatio
    const dpr = typeof ratio === 'number' && ratio > 0 ? ratio : 1
    const [bufW, bufH, cssW, cssH] = [canvas.width / dpr, canvas.height / dpr, canvas.clientWidth, canvas.clientHeight]
    if (cssW <= 0 || cssH <= 0) return { x: 1, y: 1, canvas, bufW, bufH }
    const x = Math.abs(bufW - cssW) <= 1 ? 1 : bufW / cssW
    const y = Math.abs(bufH - cssH) <= 1 ? 1 : bufH / cssH
    return { x, y, canvas, bufW, bufH }
  } catch {
    return none
  }
}

export function registerMountCanvasSync(frameId: string, sync: (() => void) | null) {
  if (sync) canvasSyncCallbacks.set(frameId, sync)
  else canvasSyncCallbacks.delete(frameId)
}

const canvasFitsCrop = (bufW: number, bufH: number, c: MountViewportCrop) =>
  bufW >= Math.round(c.width * c.scale) - 1 && bufH >= Math.round(c.height * c.scale) - 1

function observeMountCanvas(win: WatchedWindow, entry: WatchEntry) {
  if (entry.canvas?.isConnected) return
  const canvas = findMountCanvas(win.document)
  if (!canvas || canvas === entry.canvas) return
  entry.observer?.disconnect()
  entry.canvas = canvas
  entry.observer =
    typeof MutationObserver === 'function' ? new MutationObserver(() => onMountCanvasChange(entry.frameId)) : null
  entry.observer?.observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] })
}

function flushResizedCrop(frameId: string, h: CropHandover) {
  if (handovers.get(frameId) !== h || !h.awaitResize) return
  h.awaitResize = false
  if (h.resizeTimer) clearTimeout(h.resizeTimer)
  h.resizeTimer = null
  sendToMount(frameId, { type: 'host:setViewportCrop', crop: h.posted })
}

function onMountCanvasChange(frameId: string) {
  canvasSyncCallbacks.get(frameId)?.()
  const h = handovers.get(frameId)
  /* a mount may resize its canvas and redraw in its resize callback, with no animation frame after it
     (RC-52 P1): its clear is on screen once the canvas has the window's size */
  if (h?.received === null) settleHandover(frameId)
  continueRelease(frameId)
  /* RC-249 review: a canvas that shrank gives its room to frames still waiting */
  reconcileCrops()
  if (!h?.awaitResize || !h.posted) return
  const win = windows.get(frameId) as WatchedWindow | undefined
  const { bufW, bufH } = computeCanvasScaleCompensation(win, watchedCanvas(win))
  if (canvasFitsCrop(bufW, bufH, h.posted)) flushResizedCrop(frameId, h)
}

/** The canvas watched in a same-origin page; an isolated one throws on any such read. */
function watchedCanvas(win: WatchedWindow | undefined): HTMLCanvasElement | null | undefined {
  try {
    return win?.[WATCH]?.canvas
  } catch {
    return undefined
  }
}

function watchMountFrames(frameId: string): boolean {
  const win = windows.get(frameId) as WatchedWindow | undefined
  if (!win) return false
  try {
    const known = win[WATCH]
    if (known) {
      known.frameId = frameId
      observeMountCanvas(win, known)
      return true
    }
    const raf = win.requestAnimationFrame
    if (typeof raf !== 'function' || typeof win.addEventListener !== 'function') return false
    const entry: WatchEntry = { frameId, canvas: null, observer: null }
    win.addEventListener('message', (event: MessageEvent) => {
      const d = event.data as { protocol?: unknown; type?: unknown; crop?: MountViewportCrop | null } | null
      const h =
        d?.protocol === MOUNT_PROTOCOL && d.type === 'host:setViewportCrop' ? handovers.get(entry.frameId) : null
      if (h) h.received = d!.crop ?? null
    })
    win.requestAnimationFrame = (callback: FrameRequestCallback) =>
      raf.call(win, (time: number) => {
        try {
          callback(time)
        } finally {
          observeMountCanvas(win, entry)
          settleHandover(entry.frameId)
          onMountCanvasChange(entry.frameId)
        }
      })
    win[WATCH] = entry
    pageStates.delete(win)
    observeMountCanvas(win, entry)
    return true
  } catch {
    return pageStates.has(win)
  }
}

function needsCanvasGrowthWait(frameId: string, crop: MountViewportCrop | null): boolean {
  if (!crop || !useStore.getState().mountFrames[frameId]?.appliedCrop) return false
  const win = windows.get(frameId) as WatchedWindow | undefined
  const { canvas, bufW, bufH } = computeCanvasScaleCompensation(win, watchedCanvas(win))
  return Boolean(canvas && bufW > 0 && bufH > 0 && !canvasFitsCrop(bufW, bufH, crop))
}

function handOverCrop(frameId: string, crop: MountViewportCrop | null, awaitResize = false) {
  const st = useStore.getState().mountFrames[frameId]
  const prev = handovers.get(frameId)
  if (prev) clearHandoverTimers(prev)
  if (!st || (!prev && sameMountViewportCrop(st.appliedCrop, crop))) {
    handovers.delete(frameId)
    if (st?.pendingCrop || st?.pendingClear)
      useStore.getState().patchMountFrame(frameId, { pendingCrop: null, pendingClear: false })
    return
  }
  const h: CropHandover = {
    posted: crop,
    received: prev?.received,
    awaitResize,
    resizeTimer: null,
    timer: setTimeout(() => {
      if (handovers.get(frameId) !== h) return
      dropHandover(frameId)
      useStore.getState().patchMountFrame(frameId, { appliedCrop: h.posted, pendingCrop: null, pendingClear: false })
    }, CROP_HANDOVER_MAX_MS),
  }
  if (awaitResize) h.resizeTimer = setTimeout(() => flushResizedCrop(frameId, h), CROP_RESIZE_WAIT_MS)
  handovers.set(frameId, h)
  useStore.getState().patchMountFrame(frameId, { pendingCrop: crop, pendingClear: crop === null })
}

/** The mount's canvas backing buffer has its window's size (true when there is no canvas to wait for). */
function canvasAtWindowSize(frameId: string): boolean {
  const win = windows.get(frameId) as WatchedWindow | undefined
  const { canvas, bufW, bufH } = computeCanvasScaleCompensation(win, watchedCanvas(win))
  if (!win || !canvas || bufW <= 0 || bufH <= 0) return true
  const size = pageStates.get(win) ?? win
  return Math.abs(bufW - size.innerWidth) <= 1 && Math.abs(bufH - size.innerHeight) <= 1
}

function settleHandover(frameId: string) {
  const h = handovers.get(frameId)
  if (!h || h.received === undefined) return
  /* a clear is drawn at the mount's window size: until its canvas has that size, the picture is still the old crop's,
     so the frame keeps the crop's place (RC-52 P1: moving at once showed it shifted by the crop's x/y) */
  if (h.received === null && !canvasAtWindowSize(frameId)) return
  const drawn = h.received
  h.received = undefined
  const done = !h.awaitResize && sameMountViewportCrop(drawn, h.posted)
  if (done) dropHandover(frameId)
  const patch = done ? { appliedCrop: drawn, pendingCrop: null, pendingClear: false } : { appliedCrop: drawn }
  /* committed in this task, so the layout and the mount's picture reach the screen together */
  flushSync(() => useStore.getState().patchMountFrame(frameId, patch))
  if (done) continueRelease(frameId)
}

function dropHandover(frameId: string) {
  const h = handovers.get(frameId)
  if (!h) return
  clearHandoverTimers(h)
  handovers.delete(frameId)
}

/** Record whether the budget is what keeps a wanted crop off (the frame then shows tiles again). */
function markCropDenied(frameId: string, denied: boolean) {
  const st = useStore.getState().mountFrames[frameId]
  if (st && st.cropDenied !== denied) useStore.getState().patchMountFrame(frameId, { cropDenied: denied })
}

/** A capture waiting for the crop to clear goes out as soon as `sent` is null. */
function flushDeferred(frameId: string, rec: CropRecord) {
  const waiting = rec.deferred
  if (!waiting || rec.sent) return
  rec.deferred = null
  void startSnapshot(frameId, waiting.scale, waiting.timeoutMs).promise.then(waiting.resolve)
}

let reconciling = false

/** Room freed: give frames that still want a crop their turn, the selected one first. */
function reconcileCrops() {
  if (reconciling) return
  reconciling = true
  try {
    const selected = useStore.getState().selectedId
    const ids = [...cropRecords.keys()].sort((a, b) => Number(b === selected) - Number(a === selected))
    for (const id of ids) applyWantedCrop(id)
  } finally {
    reconciling = false
  }
}

/**
 * RC-249 review: the device px a frame holds now: its canvas while a crop is sent (never less than the charge), else
 * only a canvas still larger than its window (the mount has not drawn its resize yet).
 */
function heldPx(frameId: string, rec: CropRecord) {
  const win = windows.get(frameId) as WatchedWindow | undefined
  const { canvas, bufW, bufH } = computeCanvasScaleCompensation(win, watchedCanvas(win))
  const lags = canvas && (bufW > canvas.clientWidth + 1 || bufH > canvas.clientHeight + 1)
  let px = canvas && (rec.sent || lags) ? canvas.width * canvas.height : 0
  /* an isolated page only says how big its canvas is: it holds no more of the budget than Doop ever granted it */
  if (win && pageStates.has(win)) px = Math.min(px, rec.granted ?? 0)
  return Math.max(px, rec.sent ? (rec.charge ?? 0) : 0)
}

/**
 * Post the wanted crop if it differs from the sent one. True only when the wanted crop itself was posted. A crop the
 * budget refuses clears whatever older crop the mount still holds (the layout never keeps a stale rect) and stays
 * `wanted`, so it is posted when room frees. RC-249 review: a frame is charged its granted window (else its crop, as
 * before), other windows narrow to their crops before a crop is refused, and a grant waits for canvases that have not
 * shrunk yet.
 */
function applyWantedCrop(frameId: string): boolean {
  const rec = cropRecords.get(frameId)
  if (!rec || rec.lease) return false
  const st = useStore.getState().mountFrames[frameId]
  if (!st || !st.capabilities.includes('viewportCrop')) return false
  rec.reserved = 0
  const target = rec.wanted
  if (!target) markCropDenied(frameId, false)
  if (sameMountViewportCrop(target, rec.sent)) return false
  const clear = () =>
    postClear(frameId, rec, () => {
      flushDeferred(frameId, rec)
      reconcileCrops()
    })
  if (!target) return rec.releasing ? false : clear()
  const others = [...cropRecords.entries()].filter(([id]) => id !== frameId)
  /* what the others hold now, and what they will once their mounts drew the crops sent (or grants waiting) */
  const held = () => others.reduce((sum, [id, r]) => sum + heldPx(id, r), 0)
  const charged = () => others.reduce((sum, [, r]) => sum + Math.max(r.sent ? (r.charge ?? 0) : 0, r.reserved ?? 0), 0)
  const over = (used: number, px: number) => used + px > MOUNT_CROP_BUDGET_PX
  const cost = cropCost(target)
  const wide = rec.stage ? mountCropWindowSize(rec.stage, cropDpr()) : null
  const wideCost = wide ? Math.max(cost, wide.width * wide.height * cropDpr() ** 2) : 0
  if (wide && !over(Math.max(held(), charged()), wideCost)) return grant(frameId, rec, target, wide, wideCost)
  if (cost > MOUNT_CROP_BUDGET_PX) return deny(frameId, clear)
  /* the others' windows go back to their crops' size (what they charged before RC-249) when that makes room */
  const narrow = others.filter(([, r]) => r.sent && (r.charge ?? 0) > cropCost(r.sent))
  const saved = narrow.reduce((sum, [, r]) => sum + (r.charge ?? 0) - cropCost(r.sent!), 0)
  if (over(charged(), cost) && !over(charged() - saved, cost))
    for (const [id, r] of narrow) {
      r.charge = cropCost(r.sent!)
      patchCropWindow(id, null)
    }
  if (over(charged(), cost) && useStore.getState().selectedId === frameId) {
    /* the selected frame goes first: others lose their crop (they keep wanting it) until it fits */
    for (const [id, r] of others) {
      if (!over(charged(), cost)) break
      if (postClear(id, r, () => flushDeferred(id, r))) markCropDenied(id, true)
    }
  }
  if (over(charged(), cost)) return deny(frameId, clear)
  /* room is on its way: a canvas keeps its old size until its mount draws the resize (reconciled then), and the
     others cannot take this room meanwhile */
  if (over(held(), cost)) {
    rec.reserved = cost
    return false
  }
  return grant(frameId, rec, target, null, cost)
}

function deny(frameId: string, clear: () => boolean) {
  markCropDenied(frameId, true)
  clear()
  return false
}

function grant(frameId: string, rec: CropRecord, target: MountViewportCrop, window: Size | null, charge: number) {
  cancelRelease(rec)
  if (!postCrop(frameId, rec, wireCrop(target))) return false
  rec.charge = charge
  rec.granted = Math.max(rec.granted ?? 0, charge)
  patchCropWindow(frameId, window)
  markCropDenied(frameId, false)
  /* a replacement that is smaller than the old crop frees room for frames still waiting */
  reconcileCrops()
  return true
}

function patchCropWindow(frameId: string, window: Size | null) {
  const st = useStore.getState().mountFrames[frameId]
  if (st && (st.cropWindow?.width !== window?.width || st.cropWindow?.height !== window?.height))
    useStore.getState().patchMountFrame(frameId, { cropWindow: window })
}

/** A clear on a watched mount waits this long at most for the release crop and its canvas resize. */
const RELEASE_MAX_MS = 2000

/** The release crop is drawn (no hand-over left), and `sized`: on a canvas of the frame's size, or with no canvas. */
function releaseState(frameId: string, release: MountViewportCrop) {
  const win = windows.get(frameId) as WatchedWindow | undefined
  const { canvas, bufW, bufH } = computeCanvasScaleCompensation(win, watchedCanvas(win))
  const applied = useStore.getState().mountFrames[frameId]?.appliedCrop ?? null
  const drawn = !handovers.has(frameId) && sameMountViewportCrop(applied, release)
  const fits = !canvas || bufW <= 0 || (Math.abs(bufW - release.width) <= 1 && Math.abs(bufH - release.height) <= 1)
  return { drawn, sized: drawn && fits }
}

/**
 * Take the crop off; `then` runs once the clear is posted. RC-249 review: on a watched mount the release crop (the
 * whole frame at 1x) goes first, and the clear once the mount drew it on a frame-sized canvas (or after
 * `RELEASE_MAX_MS`), since a mount may draw the clear on its old canvas. True when anything was posted or is on its way.
 */
function postClear(frameId: string, rec: CropRecord, then?: () => void): boolean {
  const from = rec.sent
  if (!from) return false
  if (rec.releasing) {
    if (then) rec.releasing.after.push(then)
    return true
  }
  const [width, height] = [from.baseWidth ?? 0, from.baseHeight ?? 0]
  const release = width > 0 && height > 0 ? mountReleaseCrop({ width, height }) : null
  if (!release || !watchMountFrames(frameId) || (isMountReleaseCrop(from) && releaseState(frameId, from).sized)) {
    if (!postCrop(frameId, rec, null)) return false
    then?.()
    return true
  }
  if (!isMountReleaseCrop(from) && !postCrop(frameId, rec, release)) return false
  rec.charge = 0
  rec.releasing = { after: then ? [then] : [], timer: setTimeout(() => finishRelease(frameId), RELEASE_MAX_MS) }
  continueRelease(frameId)
  return true
}

/** The release crop drawn: on a frame-sized canvas the clear goes out, else the window takes the frame's size. */
function continueRelease(frameId: string) {
  const rec = cropRecords.get(frameId)
  const sent = rec?.releasing ? rec.sent : null
  if (!sent || !isMountReleaseCrop(sent)) return
  const { drawn, sized } = releaseState(frameId, sent)
  if (sized) finishRelease(frameId)
  else if (drawn) patchCropWindow(frameId, null)
}

function finishRelease(frameId: string) {
  const rec = cropRecords.get(frameId)
  const waiting = rec?.releasing?.after ?? []
  if (!rec?.releasing) return
  cancelRelease(rec)
  if (rec.sent) postCrop(frameId, rec, null)
  for (const then of waiting) then()
  reconcileCrops()
}

function cancelRelease(rec: CropRecord) {
  if (rec.releasing) clearTimeout(rec.releasing.timer)
  rec.releasing = null
}

/** Forget a frame's crop state: its window changed or reloaded. Nothing is posted, nothing restored. */
function resetCropController(frameId: string) {
  const rec = cropRecords.get(frameId)
  if (!rec) return
  const hadCrop = rec.sent !== null
  rec.gen++
  rec.wanted = null
  rec.sent = null
  rec.reserved = 0
  cancelRelease(rec)
  const lease = rec.lease
  rec.lease = null
  const queued = rec.queue.splice(0)
  const waiting = rec.deferred
  rec.deferred = null
  lease?.cancel()
  for (const q of queued) q.resolve(null)
  waiting?.resolve(null)
  markCropDenied(frameId, false)
  const hadHandover = handovers.has(frameId)
  dropHandover(frameId)
  if (hadCrop || hadHandover) {
    useStore.getState().patchMountFrame(frameId, { appliedCrop: null, pendingCrop: null, pendingClear: false })
    if (hadCrop) reconcileCrops()
  }
}

/** Export capture: crop off, capture the whole frame, then put the LATEST wanted crop back. */
function runLease(frameId: string, rec: CropRecord, lease: CropLease) {
  const gen = rec.gen
  /* RC-249 review: the capture starts once the clear is posted (it may wait behind the release crop) */
  const held = { cancel: () => lease.resolve(null) }
  rec.lease = held
  const capture = () => captureLease(frameId, rec, lease, gen, held)
  if (!postClear(frameId, rec, capture)) capture()
}

function captureLease(frameId: string, rec: CropRecord, lease: CropLease, gen: number, held: { cancel: () => void }) {
  if (rec.gen !== gen || rec.lease !== held) return
  flushDeferred(frameId, rec)
  reconcileCrops()
  const snap = startSnapshot(frameId, lease.scale, lease.timeoutMs)
  held.cancel = snap.cancel
  void snap.promise.then((png) => {
    if (rec.gen !== gen) {
      lease.resolve(png)
      return
    }
    rec.lease = null
    const next = rec.queue.shift()
    if (next) runLease(frameId, rec, next)
    else applyWantedCrop(frameId)
    lease.resolve(png)
  })
}

/** The frame's window changed or reloaded (also for the same `WindowProxy`): the crop state starts over. */
export function registerMountWindow(frameId: string, win: Window | null, origin?: string): void {
  if (win && origin) mountOrigins.set(win, origin)
  const prev = windows.get(frameId) as WatchedWindow | undefined
  if (prev && prev !== win) {
    try {
      prev[WATCH]?.observer?.disconnect()
      if (prev[WATCH]) prev[WATCH] = { frameId, canvas: null, observer: null }
    } catch {
      /* cross-origin or detached */
    }
  }
  if (win) windows.set(frameId, win)
  else windows.delete(frameId)
  switches.get(frameId)?.cancel()
  resetCropController(frameId)
}

type MountReady = Extract<MountToHost, { type: 'mount:ready' }>
const readyOf = new WeakMap<object, MountReady>()
/** frames whose page is switching to their screen; until it has, what it says is about the screen it is leaving */
const switches = new Map<string, { reqId: string; settle: (drawn: boolean) => void; cancel: () => void }>()
const MOUNT_SWITCH_TIMEOUT_MS = 3_000 // longer than the page's own 2 s wait for that first paint

/** A session is state the host sets per frame, and `setScreen` does not say what becomes of it: those pages reload. */
export function canSwitchMountScreen(win: Window | null): boolean {
  const caps = win ? readyOf.get(win)?.capabilities : undefined
  return !!caps?.includes('setScreen') && !caps.includes('session')
}

/** Show `screen` in the warm page `win`, now this frame's. `done(false)`: it did not, so load the frame's page. */
export function switchMountScreen(frameId: string, win: Window, screen: string, done: (drawn: boolean) => void): void {
  registerMountWindow(frameId, win)
  const ready = readyOf.get(win)
  const st = useStore.getState().mountFrames[frameId]
  if (!ready || !st) return done(false)
  useStore.getState().patchMountFrame(frameId, { ready: false })
  const reqId = `screen-${++reqCounter}`
  const cancel = () => {
    clearTimeout(timer)
    switches.delete(frameId)
  }
  const settle = (drawn: boolean) => {
    cancel()
    if (drawn) {
      applyMountMessage(frameId, { ...ready, preview: screen, components: undefined })
      useStore.getState().patchMountFrame(frameId, { painted: true })
    } else readyOf.delete(win)
    done(drawn)
  }
  const timer = setTimeout(() => settle(false), MOUNT_SWITCH_TIMEOUT_MS)
  switches.set(frameId, { reqId, settle, cancel })
  /* the last frame's pause, theme and crop are still the page's: a paused page refuses, and this frame's own are
     applied from the start values once it is ready */
  sendToMount(frameId, { type: 'host:setPlayback', paused: false, rate: 1 })
  const env = st.env.theme !== 'light' || Math.abs(st.env.fontScale - 1) > 0.001 ? st.env : ready.env
  if (ready.capabilities?.includes('env'))
    sendToMount(frameId, { type: 'host:setEnv', theme: env?.theme ?? 'light', fontScale: env?.fontScale ?? 1 })
  if (ready.capabilities?.includes('viewportCrop')) sendToMount(frameId, { type: 'host:setViewportCrop', crop: null })
  sendToMount(frameId, { type: 'host:setScreen', reqId, screen })
}

/** The frame has a page mounted that can answer (RC-290: a capture that failed with no page is not the page's fault). */
export const hasMountWindow = (frameId: string): boolean => windows.has(frameId)

/** RC-290: pages paused only because they are off the stage. A person's own play or pause takes the page back. */
const offStagePaused = new Set<string>()
export function setMountOffStage(frameId: string, off: boolean): void {
  if (off ? useStore.getState().mountFrames[frameId]?.playback.paused : !offStagePaused.delete(frameId)) return
  if (off) offStagePaused.add(frameId)
  sendToMount(frameId, { type: 'host:setPlayback', paused: off })
}

export function sendToMount(frameId: string, msg: HostToMount): boolean {
  const win = windows.get(frameId)
  if (!win) return false
  if (msg.type === 'host:reset') {
    forgetLiveEdits(frameId, msg.nodeId, msg.key)
    for (const asked of pending.values())
      if (
        asked.frameId === frameId &&
        (!msg.nodeId || asked.nodeId === msg.nodeId) &&
        (!msg.key || asked.key === msg.key)
      )
        asked.undone = true
  }
  win.postMessage({ protocol: MOUNT_PROTOCOL, frameId, ...msg }, mountOrigins.get(win) ?? '*')
  return true
}

/** Why a visitor without edit access cannot preview a change (RC-195): a field hint, not the shared-node banner. */
const VIEW_ONLY_REASON = 'View only: ask for edit access to preview changes here'

/** Edit one property. Fails closed: a view-only visitor, a node that is not LOCAL or a read-only prop never reaches the mount. */
export function setMountProp(
  frameId: string,
  nodeId: string,
  key: string,
  value: string | number,
  allowShared = false,
  gesture?: string,
): MountRefusal | null {
  const st = useStore.getState().mountFrames[frameId]
  const node = st ? findMountNode(st.nodes, nodeId) : null
  if (!node) return null
  const shared = sharedEditComponent(st, node)
  const refusal = canEditOpenCanvas(useStore.getState())
    ? mountEditRefusal(node, key, shared ?? allowShared)
    : { nodeId, key, ownership: node.ownership, usedInCount: node.usedInCount, reason: VIEW_ONLY_REASON }
  if (refusal) {
    useStore.getState().patchMountFrame(frameId, { refusal })
    return refusal
  }
  refusedDrafts.delete(mountDraftKey(frameId, nodeId, key))
  const edit: MountPropEdit = {
    type: 'host:setProp',
    nodeId,
    key,
    value,
    ...(allowShared && node.ownership === 'SHARED_COMPONENT' ? { allowShared: true } : {}),
    ...(shared ? { componentId: shared.id, shared: true as const } : {}),
  }
  /* an older value still waiting for its node would be sent after this one: it takes this value (RC-301) */
  if (st && liveEditWaits(frameId, nodeId, key)) keepLiveEdit(frameId, st.url, edit, false)
  postPropEdit(frameId, edit, gesture)
  return null
}

function postPropEdit(frameId: string, edit: MountPropEdit, gesture?: string): void {
  const reqId = `req-${++reqCounter}`
  const st = useStore.getState().mountFrames[frameId]
  pending.set(reqId, { ...edit, frameId, url: st?.url ?? '', revision: st?.revision ?? 0 })
  sendToMount(frameId, { ...edit, reqId, ...(gesture ? { gesture } : {}) })
}

/** Highlight every instance of a component on its frame (`null` clears it). Hover and click both land here. */
export function selectMountComponent(frameId: string, componentId: string | null): boolean {
  const st = useStore.getState().mountFrames[frameId]
  if (!st) return false
  if (componentId !== null && !findMountComponent(st.components, componentId)) return false
  useStore.getState().patchMountFrame(frameId, { highlightComponentId: componentId })
  return sendToMount(frameId, { type: 'host:selectComponent', componentId })
}

/** Drill into a component: its internals, its source file, and edits that reach every instance. */
export function openMountComponent(frameId: string, componentId: string): boolean {
  const store = useStore.getState()
  const component = findMountComponent(store.mountFrames[frameId]?.components ?? [], componentId)
  if (!component) return false
  store.patchMountFrame(frameId, { componentId, highlightComponentId: componentId, refusal: null })
  sendToMount(frameId, { type: 'host:selectComponent', componentId })
  if (component.sourceFile) requestMountSource(frameId, { filePath: component.sourceFile })
  const first = component.internalNodeIds[0] ?? null
  if (first) store.pickElement({ frameId, selector: mountSelector(first) }, true)
  return true
}

/** Leave the drill-in: back to the frame, with the highlight cleared. */
export function closeMountComponent(frameId: string): void {
  const st = useStore.getState().mountFrames[frameId]
  if (!st || st.componentId === null) return
  useStore.getState().patchMountFrame(frameId, { componentId: null, highlightComponentId: null, refusal: null })
  sendToMount(frameId, { type: 'host:selectComponent', componentId: null })
}

/** The mount URL that shows one component alone: the frame's own URL plus `component=<id>`. */
export function componentPopoutUrl(mountUrl: string, componentId: string): string {
  try {
    const u = new URL(mountUrl)
    u.searchParams.set('component', componentId)
    return u.toString()
  } catch {
    const [base = '', hash = ''] = mountUrl.split(/(?=#)/)
    return `${base}${base.includes('?') ? '&' : '?'}component=${encodeURIComponent(componentId)}${hash}`
  }
}

/** The HTML of a standalone frame that mounts `url`. */
export function mountFrameHtml(url: string): string {
  return `<!doctype html><html><head><meta name="${MOUNT_META_NAME}" content="${url}"></head><body></body></html>`
}

/** Drop a live override of one prop (or of the whole node). A view-only visitor has none to drop. */
export function resetMountProp(frameId: string, nodeId: string, key?: string): boolean {
  if (!canEditOpenCanvas(useStore.getState())) return false
  if (!sendToMount(frameId, { type: 'host:reset', nodeId, ...(key ? { key } : {}) })) return false
  /* the refusals this reset answers, as they are now: one that arrives after it is not the reset's to clear */
  const refused = [...refusedDrafts.values()].filter(
    (r) => r.frameId === frameId && r.nodeId === nodeId && (!key || r.key === key),
  )
  pendingResets.set(frameId, [...(pendingResets.get(frameId) ?? []), { nodeId, ...(key ? { key } : {}), refused }])
  return true
}

/**
 * A reset is confirmed once a tree shows none of its props as a live override. Only then does the draft the mount
 * refused for such a prop go, and only while it is still that refused value: a newer or unrelated draft stays (RC-269).
 */
function settleResets(frameId: string, nodes: MountNode[]): void {
  const waiting = pendingResets.get(frameId)
  if (!waiting) return
  const left = waiting.filter(({ nodeId, key, refused }) => {
    const node = findMountNode(nodes, nodeId)
    if (!node) return true
    const keys = key ? [key] : Object.keys(node.props)
    if (keys.some((k) => node.props[k]?.provenance?.origin === 'LIVE_OVERRIDE')) return true
    for (const r of refused) {
      const draftKey = mountDraftKey(frameId, nodeId, r.key)
      /* a newer attempt or refusal since the reset was sent owns the draft now */
      if (refusedDrafts.get(draftKey)?.gen !== r.gen) continue
      refusedDrafts.delete(draftKey)
      useMountDrafts.getState().clearDraft(frameId, nodeId, r.key, r.value)
    }
    return false
  })
  if (left.length > 0) pendingResets.set(frameId, left)
  else pendingResets.delete(frameId)
}

/** Update live preview environment (theme / fontScale) when the mount advertises `"env"`. */
export function setMountEnv(frameId: string, patch: { theme?: MountTheme; fontScale?: number }): boolean {
  const store = useStore.getState()
  const st = store.mountFrames[frameId]
  if (!st || !st.capabilities.includes('env')) return false
  const next: MountEnvState = {
    theme: patch.theme === 'light' || patch.theme === 'dark' ? patch.theme : st.env.theme,
    fontScale: num(patch.fontScale) && patch.fontScale > 0 ? patch.fontScale : st.env.fontScale,
  }
  store.patchMountFrame(frameId, { env: next })
  return sendToMount(frameId, {
    type: 'host:setEnv',
    ...(patch.theme !== undefined ? { theme: next.theme } : {}),
    ...(patch.fontScale !== undefined ? { fontScale: next.fontScale } : {}),
  })
}

const CROP_EDGE_SLACK = 1e-6

const validBase = (c: MountViewportCrop) => {
  if (c.baseWidth === undefined && c.baseHeight === undefined) return true
  return (
    num(c.baseWidth) &&
    num(c.baseHeight) &&
    c.baseWidth > 0 &&
    c.baseHeight > 0 &&
    c.x + c.width <= c.baseWidth + CROP_EDGE_SLACK &&
    c.y + c.height <= c.baseHeight + CROP_EDGE_SLACK
  )
}

const validCrop = (c: MountViewportCrop) =>
  [c.x, c.y].every((v) => num(v) && v >= 0) &&
  [c.width, c.height].every((v) => num(v) && v > 0) &&
  num(c.scale) &&
  c.scale >= 1 &&
  c.scale <= 16 &&
  validBase(c)

/**
 * Ask a mount for a crop of the frame (or the whole frame on `null`). Fails closed: a mount without `viewportCrop`
 * never gets it. The controller keeps the latest ask as `wanted` and posts it unless an export holds the frame or the
 * 48 MP budget has no room; true only when a message was posted.
 */
export function setMountViewportCrop(frameId: string, crop: MountViewportCrop | null, stage?: Size): boolean {
  const st = useStore.getState().mountFrames[frameId]
  if (!st || !st.capabilities.includes('viewportCrop')) return false
  if (crop && !validCrop(crop)) return false
  cropRecord(frameId).wanted = crop ? wireCrop(crop) : null
  if (stage && stage.width > 0 && stage.height > 0) cropRecord(frameId).stage = { ...stage }
  return applyWantedCrop(frameId)
}

/** Control live animation playback when the mount advertises `"playback"`. */
export function setMountPlayback(
  frameId: string,
  patch: { paused?: boolean; rate?: number; stepMs?: number; reset?: boolean },
): boolean {
  if (typeof patch.paused === 'boolean') offStagePaused.delete(frameId)
  const store = useStore.getState()
  const st = store.mountFrames[frameId]
  if (!st || !st.capabilities.includes('playback')) return false
  const next: MountPlaybackState = {
    paused: typeof patch.paused === 'boolean' ? patch.paused : st.playback.paused,
    rate: num(patch.rate) && patch.rate > 0 ? patch.rate : st.playback.rate,
    frameTimeMs: patch.reset ? 0 : st.playback.frameTimeMs + (num(patch.stepMs) && patch.stepMs > 0 ? patch.stepMs : 0),
  }
  store.patchMountFrame(frameId, { playback: next })
  return sendToMount(frameId, {
    type: 'host:setPlayback',
    ...(typeof patch.paused === 'boolean' ? { paused: patch.paused } : {}),
    ...(num(patch.rate) && patch.rate > 0 ? { rate: patch.rate } : {}),
    ...(num(patch.stepMs) && patch.stepMs > 0 ? { stepMs: patch.stepMs } : {}),
    ...(patch.reset ? { reset: true } : {}),
  })
}

const optimisticStacks = new Map<string, { baseRevision: number; stack: MountStackItem[] }>()

function patchNodeStack(
  nodes: readonly MountNode[],
  nodeId: string,
  updater: (stack: MountStackItem[]) => MountStackItem[],
): MountNode[] {
  return nodes.map((node) => {
    const children = node.children.length ? patchNodeStack(node.children, nodeId, updater) : node.children
    if (node.id === nodeId) {
      return { ...node, stack: updater([...(node.stack ?? [])]), children }
    }
    return children === node.children ? node : { ...node, children }
  })
}

function applyOptimisticOverrides(frameId: string, revision: number, nodes: MountNode[]): MountNode[] {
  let out = nodes
  const prefix = `${frameId}:`
  for (const [key, entry] of optimisticStacks) {
    if (!key.startsWith(prefix)) continue
    if (revision > entry.baseRevision) {
      optimisticStacks.delete(key)
      continue
    }
    const nodeId = key.slice(prefix.length)
    out = patchNodeStack(out, nodeId, () => entry.stack)
  }
  return out
}

function applyOptimisticStack(
  frameId: string,
  nodeId: string,
  updater: (stack: MountStackItem[]) => MountStackItem[],
): void {
  const store = useStore.getState()
  const st = store.mountFrames[frameId]
  if (!st) return
  let nextStack: MountStackItem[] = []
  const nodes = patchNodeStack(st.nodes, nodeId, (cur) => {
    nextStack = updater(cur)
    return nextStack
  })
  optimisticStacks.set(`${frameId}:${nodeId}`, { baseRevision: st.revision, stack: nextStack })
  const selectedNode = st.selectedId ? (findMountNode(nodes, st.selectedId) ?? st.selectedNode) : null
  store.patchMountFrame(frameId, { nodes, selectedNode })
}

/** True while a stack change sent to the page has no answer yet: no tree or acknowledgement holds it (RC-607). */
export function hasUnconfirmedStackEdit(frameId: string): boolean {
  if ([...optimisticStacks.keys()].some((key) => key.startsWith(`${frameId}:`))) return true
  return [...pending.values()].some((asked) => asked.frameId === frameId && asked.key.startsWith('stack.'))
}

/**
 * The node a stack edit may change, or null: fails closed for a view-only visitor and for a node that is not LOCAL (a shared or
 * repeated one, drill-in included), since one change would reach every instance (RC-197).
 */
function stackEditTarget(frameId: string, nodeId: string): MountNode | null {
  const store = useStore.getState()
  const st = store.mountFrames[frameId]
  const node = st ? findMountNode(st.nodes, nodeId) : null
  if (!node || !canEditOpenCanvas(store) || node.ownership !== 'LOCAL') return null
  return node
}

/** Send a stack change; a new attempt drops the last stack refusal of this node, so an old error never outlives a retry. */
function sendStackEdit(frameId: string, msg: Extract<HostToMount, { type: `host:${string}Stack${string}` }>): boolean {
  const store = useStore.getState()
  const refusal = store.mountFrames[frameId]?.refusal
  if (refusal?.key === 'stack' && refusal.nodeId === msg.nodeId) store.patchMountFrame(frameId, { refusal: null })
  return sendToMount(frameId, msg)
}

/** Step the node's stack back one change; sent only when the mount reports a step to undo. */
export function undoMountStack(frameId: string, nodeId: string): boolean {
  const node = stackEditTarget(frameId, nodeId)
  if (!node?.stackUndo) return false
  const outstanding = optimisticStacks.delete(`${frameId}:${nodeId}`)
  if (!sendStackEdit(frameId, { type: 'host:undoStack', nodeId })) return false
  /* a stack change with no tree yet is shown here only: the mount may apply it and this Undo in one frame that ends as it was,
     and send no tree, so ask for one to put the shown stack back */
  if (outstanding) sendToMount(frameId, { type: 'host:requestTree' })
  /* an edit the mount has not acknowledged yet is applied before this Undo, which may take it back without a new tree (a frame
     that ends as it was is not sent again): its late acknowledgement must not show its value */
  for (const asked of pending.values()) if (asked.frameId === frameId && asked.nodeId === nodeId) asked.undone = true
  return true
}

/**
 * Send a complete order only when it names every current stack item once and every read-only (authored) item keeps its place.
 * Optimistically updates the UI immediately.
 */
export function reorderMountStack(frameId: string, nodeId: string, itemIds: string[]): boolean {
  const node = stackEditTarget(frameId, nodeId)
  const current = node?.stack ?? []
  if (!node || itemIds.length !== current.length || new Set(itemIds).size !== current.length) return false
  if (current.some((item, i) => !itemIds.includes(item.id) || (!item.editable && itemIds[i] !== item.id))) return false
  const byId = new Map(current.map((item) => [item.id, item]))
  applyOptimisticStack(frameId, nodeId, () => itemIds.map((id) => byId.get(id)!).filter(Boolean))
  return sendStackEdit(frameId, { type: 'host:reorderStack', nodeId, itemIds })
}

export function toggleMountStackItem(frameId: string, nodeId: string, itemId: string, enabled: boolean): boolean {
  const node = stackEditTarget(frameId, nodeId)
  const item = node?.stack?.find((candidate) => candidate.id === itemId)
  if (!item || !item.editable) return false
  applyOptimisticStack(frameId, nodeId, (stack) =>
    stack.map((entry) => (entry.id === itemId ? { ...entry, enabled } : entry)),
  )
  return sendStackEdit(frameId, { type: 'host:toggleStackItem', nodeId, itemId, enabled })
}

export function addMountStackItem(frameId: string, nodeId: string, catalogId: string): boolean {
  const state = useStore.getState().mountFrames[frameId]
  const spec = state?.stackCatalog?.items.find((item) => item.id === catalogId)
  if (!state || !stackEditTarget(frameId, nodeId) || !spec) return false
  applyOptimisticStack(frameId, nodeId, (stack) => [
    ...stack,
    {
      id: `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      catalogId: spec.id,
      name: spec.name,
      category: spec.category,
      args: { ...spec.defaultArgs },
      enabled: true,
      ...(spec.sourceRef ? { sourceRef: spec.sourceRef } : {}),
      editable: true,
    },
  ])
  return sendStackEdit(frameId, { type: 'host:addStackItem', nodeId, catalogId })
}

/** Ask the mount to render a reported component live, as the `insertIndex`th child of `parentNodeId`. Fails closed. */
export function insertMountComponent(
  frameId: string,
  componentId: string,
  parentNodeId: string,
  insertIndex: number,
): boolean {
  const st = useStore.getState().mountFrames[frameId]
  const component = st ? findMountComponent(st.components, componentId) : null
  const parent = st ? findMountNode(st.nodes, parentNodeId) : null
  if (!component || !parent) return false
  const index = Math.max(0, Math.min(Math.floor(insertIndex), parent.children.length))
  return sendToMount(frameId, {
    type: 'host:insertPreviewComponent',
    parentNodeId,
    insertIndex: index,
    componentId,
    defaultProps: { ...component.defaultProps },
  })
}

export function removeMountStackItem(frameId: string, nodeId: string, itemId: string): boolean {
  const node = stackEditTarget(frameId, nodeId)
  const item = node?.stack?.find((candidate) => candidate.id === itemId)
  if (!item || !item.editable) return false
  applyOptimisticStack(frameId, nodeId, (stack) => stack.filter((entry) => entry.id !== itemId))
  return sendStackEdit(frameId, { type: 'host:removeStackItem', nodeId, itemId })
}

/** Begin direct canvas inline text editing on the selected LOCAL text node. */
export function startMountInlineTextEdit(frameId: string): boolean {
  const store = useStore.getState()
  const st = store.mountFrames[frameId]
  if (!st || st.interact) return false
  const node =
    st.selectedNode && st.selectedNode.id === st.selectedId ? st.selectedNode : findMountNode(st.nodes, st.selectedId)
  const propKey = mountTextPropKey(node)
  if (!node || !propKey) return false
  const initialValue = String(node.props[propKey]?.value ?? '')
  const draft = useMountDrafts.getState().drafts[mountDraftKey(frameId, node.id, propKey)]
  store.patchMountFrame(frameId, {
    inlineEdit: {
      nodeId: node.id,
      propKey,
      initialValue,
      value: draft ?? initialValue,
    },
  })
  return true
}

/** Live-update the active canvas inline text edit and stream `host:setProp`. */
export function updateMountInlineTextEdit(frameId: string, value: string): void {
  const store = useStore.getState()
  const edit = store.mountFrames[frameId]?.inlineEdit
  if (!edit) return
  store.patchMountFrame(frameId, { inlineEdit: { ...edit, value } })
  useMountDrafts.getState().setDraft(frameId, edit.nodeId, edit.propKey, value)
  setMountProp(frameId, edit.nodeId, edit.propKey, value)
}

/** Commit the active canvas inline text edit (`Enter` or blur) and close the floating input. */
export function commitMountInlineTextEdit(frameId: string): void {
  const store = useStore.getState()
  const edit = store.mountFrames[frameId]?.inlineEdit
  if (!edit) return
  useMountDrafts.getState().setDraft(frameId, edit.nodeId, edit.propKey, edit.value)
  setMountProp(frameId, edit.nodeId, edit.propKey, edit.value)
  store.patchMountFrame(frameId, { inlineEdit: null })
}

/** Cancel the active canvas inline text edit (`Escape`), restoring the pre-edit value via `host:setProp`. */
export function cancelMountInlineTextEdit(frameId: string): void {
  const store = useStore.getState()
  const edit = store.mountFrames[frameId]?.inlineEdit
  if (!edit) return
  useMountDrafts.getState().clearDraft(frameId, edit.nodeId, edit.propKey)
  setMountProp(frameId, edit.nodeId, edit.propKey, edit.initialValue)
  store.patchMountFrame(frameId, { inlineEdit: null })
}

/** The banner "Not editable here" is only true for a locked node. A LOCAL prop that refused a value gets a field hint. */
export function isOwnershipRefusal(r: MountRefusal): boolean {
  return r.code === 'OWNERSHIP_LOCKED' || (r.code !== 'VALIDATION_ERROR' && r.ownership !== 'LOCAL')
}

/** Send the edited source to the mount. Fails closed on a read-only source and for a view-only visitor (RC-199). The edit stays in the draft store until confirmed. */
export function applyMountSource(frameId: string, content: string, auto = false): boolean {
  const store = useStore.getState()
  const source = store.mountFrames[frameId]?.source
  if (!source || source.readOnly || !canEditOpenCanvas(store)) return false
  const reqId = `req-${++reqCounter}`
  const sent: SentSource = { frameId, filePath: source.filePath, content, baseSha256: source.sha256, auto }
  pendingSource.set(reqId, sent)
  /* a live send keeps the last diff until its own arrives, so the panel does not jump between keys */
  store.patchMountFrame(frameId, {
    sourceStatus: 'applying',
    sourceMessage: null,
    ...(auto ? {} : { sourceDiff: null }),
  })
  const written = draftAsFile(frameId, source, content)
  if (!written) return postSource(reqId, sent)
  /* out from here on, so one send at a time holds while the host formats */
  void written.then(({ file, view }) => {
    /* a reload dropped it */
    if (pendingSource.get(reqId) !== sent) return
    const now = useStore.getState()
    const open = now.mountFrames[frameId]?.source
    const changed = open?.filePath === sent.filePath && open.sha256 !== sent.baseSha256
    const nothing = file === source.content
    if (sent.discarded || changed || nothing || !canEditOpenCanvas(now)) {
      pendingSource.delete(reqId)
      now.patchMountFrame(frameId, { sourceStatus: 'idle' })
      /* the text shown, typed back: nothing is unsent */
      if (nothing && content === view) useMountDrafts.getState().clearSourceDraft(frameId, sent.filePath, content)
      return sendQueuedSource(frameId)
    }
    if (file !== content) sent.file = file
    postSource(reqId, sent)
  })
  return true
}

function postSource(reqId: string, { frameId, filePath, content, file, baseSha256 }: SentSource): boolean {
  const posted = sendToMount(frameId, {
    type: 'host:applySource',
    reqId,
    filePath,
    content: file ?? content,
    baseSha256,
  })
  if (!posted) {
    pendingSource.delete(reqId)
    useStore.getState().patchMountFrame(frameId, { sourceStatus: 'error', sourceMessage: 'the mount is not connected' })
  }
  return posted
}

/** The person typed: apply once they pause (RC-436). */
export const queueMountSource = (frameId: string): void => queueSourceApply(frameId, applyMountSource)
/** An IME composition is under way: send nothing until it ends and `queueMountSource` runs. */
export const holdMountSource = (frameId: string): void => void holdSourceApply(frameId, applyMountSource)

/** Esc in the source editor. */
export const discardMountSource = (frameId: string): void => discardSourceDraft(frameId, applyMountSource)

function frameOfSource(source: MessageEventSource | null): string | null {
  if (!source) return null
  for (const [frameId, win] of windows) if (win === source) return frameId
  return null
}

/** A new component list, dropping a highlight or drill-in whose component is gone. */
function withComponents(st: MountFrameState, components: MountComponent[]): Partial<MountFrameState> {
  const has = (id: string | null) => id !== null && components.some((c) => c.id === id)
  return {
    components,
    highlightComponentId: has(st.highlightComponentId) ? st.highlightComponentId : null,
    componentId: has(st.componentId) ? st.componentId : null,
  }
}

/**
 * What to ask a freshly reloaded page for, so the Code tab stays where it was. A selection inside the drilled-in
 * component stays on that component's own file (the same rule `mount:selection` applies), judged against the new
 * page's component list; any other selection asks for its node; with none, the open file is asked for again.
 */
function reloadSourceTarget(
  st: MountFrameState,
  components: readonly MountComponent[],
): { nodeId: string } | { filePath: string } | Record<string, never> {
  if (st.selectedId) {
    const drilled = findMountComponent(components, st.componentId)
    if (drilled?.sourceFile && drilled.internalNodeIds.includes(st.selectedId)) return { filePath: drilled.sourceFile }
    return { nodeId: st.selectedId }
  }
  return st.source ? { filePath: st.source.filePath } : {}
}

/**
 * The mount page is about to reload (a new build, or the toolbar's Refresh): its tree counter starts over, so the
 * old tree and revision go and the new page's first `mount:tree` (revision 1) is accepted rather than dropped as
 * older than the last one. The pick (`selectedId`, the canvas selection) stays and is matched to a node of the new tree; `selectedNode` goes until it is.
 */
export function resetMountForReload(
  frameId: string,
  patch: Partial<MountFrameState> = {},
  { keepEdits = false } = {},
): void {
  const store = useStore.getState()
  if (!store.mountFrames[frameId]) return
  readyOf.delete(windows.get(frameId)!) // a WeakMap takes a missing window
  switches.get(frameId)?.cancel()
  resetCropController(frameId)
  dropSourceRequests(frameId)
  /* the new page holds no override, so a reset sent to the old one is never shown by a tree */
  pendingResets.delete(frameId)
  /* asked for on purpose, or a new build that may hold the edits as code: it starts clean */
  if (!keepEdits) dropFrameEdits((id) => id === frameId)
  store.patchMountFrame(frameId, {
    ...patch,
    appliedCrop: null,
    pendingCrop: null,
    pendingClear: false,
    cropDenied: false,
    ready: false,
    revision: -1,
    nodes: [],
    /* the old node is the old build's: it is matched again by `selectedId` when the new tree arrives, and a layer
       the rebuild removed or renamed must not keep its selection box */
    selectedNode: null,
    hoverId: null,
    hoverBounds: null,
    inlineEdit: null,
  })
}

/** Apply one validated mount message to the store. */
function deriveSharedComponents(nodes: readonly MountNode[]): MountComponent[] {
  const byKey = new Map<string, MountComponent>()
  const walk = (list: readonly MountNode[]) => {
    for (const n of list) {
      if (n.ownership === 'SHARED_COMPONENT') {
        const cleanFile = (n.sourceRef ?? '').replace(/:\d+$/, '')
        const key = cleanFile ? `shared:${cleanFile}:${n.kind}` : `shared:${n.kind}:${n.name}`
        const existing = byKey.get(key)
        if (existing) {
          if (!existing.instanceNodeIds.includes(n.id)) existing.instanceNodeIds.push(n.id)
          if (!existing.internalNodeIds.includes(n.id)) existing.internalNodeIds.push(n.id)
          existing.instanceCount = Math.max(existing.instanceCount, existing.instanceNodeIds.length, n.usedInCount)
        } else {
          const lineMatch = (n.sourceRef ?? '').match(/:(\d+)$/)
          byKey.set(key, {
            id: key,
            name: n.kind || n.name,
            sourceFile: cleanFile,
            line: lineMatch ? Number(lineMatch[1]) : 1,
            shared: true,
            instanceCount: Math.max(1, n.usedInCount),
            instanceNodeIds: [n.id],
            internalNodeIds: [n.id],
            editableProps: Object.keys(n.props).filter((k) => n.props[k]?.editable),
          })
        }
      }
      if (n.children.length) walk(n.children)
    }
  }
  walk(nodes)
  return [...byKey.values()]
}

const agentReplies = new Map<string, { frameId: string; done: (message: MountToHost) => void }>()
/** Correlated, frame-bound RPC through the existing isolated mount transport. */
export function requestAgentMount(frameId: string, command: HostToMount & { reqId: string }): Promise<MountToHost> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      agentReplies.delete(command.reqId)
      reject(new Error('Mount timed out; read before retrying.'))
    }, 6000)
    agentReplies.set(command.reqId, {
      frameId,
      done: (message) => {
        clearTimeout(timer)
        resolve(message)
      },
    })
    if (!sendToMount(frameId, command)) {
      clearTimeout(timer)
      agentReplies.delete(command.reqId)
      reject(new Error('Open the mounted screen as an editor.'))
    }
  })
}
export function applyMountMessage(frameId: string, msg: MountToHost): void {
  if ('reqId' in msg && msg.reqId) {
    const waiting = agentReplies.get(msg.reqId)
    if (waiting?.frameId === frameId) {
      agentReplies.delete(msg.reqId)
      waiting.done(msg)
    }
  }
  if (msg.type === 'mount:snapshot' || msg.type === 'mount:snapshotError') {
    const asked = pendingSnapshots.get(msg.reqId)
    /* only the window that was asked may answer */
    if (asked && asked.frameId === frameId) {
      if (msg.type === 'mount:snapshotError') snapshotErrors.set(frameId, msg.message)
      asked.settle(msg.type === 'mount:snapshot' ? base64ToBlob(msg.png, 'image/png') : null)
    }
    return
  }
  const store = useStore.getState()
  let st = store.mountFrames[frameId]
  if (!st) {
    /* Fast cached iframes (e.g. after switching canvas/file in the same tab) can post mount:ready/mount:tree
       before React's useMountDetection effect commits — seed mountFrames[frameId] instead of dropping the message! */
    const frame = store.canvas?.frames.find((f) => f.id === frameId)
    const detected = frame ? detectMountUrl(frame.html) : null
    if (!detected) return
    st = emptyMountState(detected)
    store.setMountFrame(frameId, st)
  }
  const swap = switches.get(frameId)
  if (swap) {
    if ((msg.type === 'mount:firstPaint' || msg.type === 'mount:screenRefused') && msg.reqId === swap.reqId)
      swap.settle(msg.type === 'mount:firstPaint')
    return
  }
  switch (msg.type) {
    case 'mount:ready': {
      dropSourceRequests(frameId)
      const keepUserPlayback = st.playback.paused || Math.abs(st.playback.rate - 1) > 0.001
      const keepUserEnv = st.env.theme !== 'light' || Math.abs(st.env.fontScale - 1) > 0.001
      /* asked of a page that closed before it answered, or before this one listened: still the newest values */
      for (const [reqId, asked] of pending) {
        if (asked.frameId !== frameId) continue
        pending.delete(reqId)
        if (!asked.undone) keepLiveEdit(frameId, asked.url, editOf(asked), false)
      }
      requeueLiveEdits(frameId, st.url)
      store.patchMountFrame(frameId, {
        ready: true,
        painted: false,
        /* a new document counts its trees from the start: the old page's count must not drop them */
        revision: -1,
        liveEdited: false,
        /* its preview inserts are gone, and their node ids get reused */
        wiring: {},
        /* a new document starts from its initial session; it reports that next */
        session: null,
        startScreen: msg.preview || null,
        screen: msg.preview || null,
        badge: msg.badge ?? null,
        capabilities: msg.capabilities ?? [],
        stackCatalog: msg.stackCatalog ?? null,
        ...(msg.env && !keepUserEnv ? { env: msg.env } : {}),
        ...(msg.playback && !keepUserPlayback ? { playback: msg.playback } : {}),
        ...(msg.components ? withComponents(st, msg.components) : {}),
      })
      if (keepUserPlayback && msg.capabilities?.includes('playback')) {
        sendToMount(frameId, { type: 'host:setPlayback', paused: st.playback.paused, rate: st.playback.rate })
      }
      if (keepUserEnv && msg.capabilities?.includes('env')) {
        sendToMount(frameId, { type: 'host:setEnv', theme: st.env.theme, fontScale: st.env.fontScale })
      }
      sendToMount(frameId, { type: 'host:requestTree' })
      /* A reload or a new build brings a new document, and the source held here is the old build's. Ask the
         ready document for the current selection's source (or the file already open when nothing is selected);
         the answer replaces the text, and an unsent draft is kept in the draft store, keyed by file. */
      requestMountSource(frameId, reloadSourceTarget(st, msg.components ?? st.components))
      return
    }
    case 'mount:state':
      if (msg.components) store.patchMountFrame(frameId, withComponents(st, msg.components))
      return
    case 'mount:screen':
      if (st.screen !== msg.preview) store.patchMountFrame(frameId, { screen: msg.preview })
      return
    case 'mount:session':
      if (st.capabilities.includes('session') && st.session !== msg.session)
        store.patchMountFrame(frameId, { session: msg.session })
      return
    case 'mount:source': {
      /* an answer to an older request (the selection moved on) never replaces the newer one */
      if (msg.reqId !== undefined && latestSourceReq.get(frameId) !== msg.reqId) return
      const sameFile = st.source?.filePath === msg.filePath
      const awaited = endReread(frameId)
      /* another file opened (the editor may be closed, so this cannot be left to it), or this one changed other than
         by a send still out or by the rollback of a failed render: what was typed waits for Apply */
      const changed =
        awaited !== undefined
          ? msg.sha256 !== awaited
          : st.source?.sha256 !== msg.sha256 && ![...pendingSource.values()].some((p) => p.frameId === frameId)
      if (!sameFile || changed) cancelSourceApply(frameId)
      store.patchMountFrame(frameId, {
        source: {
          filePath: msg.filePath,
          language: msg.language,
          content: msg.content,
          highlightLine: msg.highlightLine,
          highlightRange: msg.highlightRange ?? null,
          /* left out when the mount names no node (a legacy mount); null when it answered for no layer */
          ...(msg.nodeId !== undefined ? { nodeId: msg.nodeId } : {}),
          sha256: msg.sha256,
          readOnly: msg.readOnly,
          ...(msg.modified !== undefined ? { modified: msg.modified } : {}),
          ...(msg.applyEndpoint ? { applyEndpoint: msg.applyEndpoint } : {}),
        },
        ...(sameFile ? {} : { sourceStatus: 'idle', sourceMessage: null, sourceDiff: null }),
      })
      if (awaited !== undefined) sendQueuedSource(frameId, msg.sha256)
      return
    }
    case 'mount:sourceApplied': {
      const asked = pendingSource.get(msg.reqId)
      pendingSource.delete(msg.reqId)
      if (!asked) return
      sourceConfirmed(asked)
      useMountDrafts.getState().rebaseSourceDraft(frameId, asked.filePath, msg.sha256)
      /* the mount confirmed this text: it is now the source, and only a draft of exactly it goes */
      const cur = st.source
      /* the editor moved to another file while this was out: that file is left alone */
      if (cur && cur.filePath !== asked.filePath) {
        useMountDrafts.getState().clearSourceDraft(frameId, asked.filePath, asked.content)
        return sendQueuedSource(frameId)
      }
      store.patchMountFrame(frameId, {
        /* a new digest means new lines: the range mapped on the old text no longer points at its call */
        source: cur
          ? {
              ...cur,
              content: asked.file ?? asked.content,
              sha256: msg.sha256,
              ...(cur.sha256 !== msg.sha256 ? { highlightLine: null, highlightRange: null } : {}),
            }
          : cur,
        sourceStatus: 'applied',
        sourceMessage: null,
        sourceDiff: msg.diff && msg.diff.trim().length > 0 ? msg.diff : null,
      })
      useMountDrafts.getState().clearSourceDraft(frameId, asked.filePath, asked.content)
      sendQueuedSource(frameId)
      return
    }
    case 'mount:sourceError': {
      /* a lookup the selection has moved past cannot fail the answer now shown */
      if (msg.reqId.startsWith(SOURCE_REQ_PREFIX) && latestSourceReq.get(frameId) !== msg.reqId) return
      const sent = pendingSource.get(msg.reqId)
      pendingSource.delete(msg.reqId)
      const shown = st.source
      /* a failed render says nothing about the text (RC-199): show it at once and do not remember it against the text,
         so typing the same text again sends it again */
      const renderFailed = sent !== undefined && msg.code === 'RENDER_FAILED'
      if (!sent || (renderFailed && shown?.filePath === sent.filePath))
        store.patchMountFrame(frameId, { sourceStatus: 'error', sourceMessage: msg.message })
      else if (!renderFailed) sourceRefused(sent, msg.message)
      /* RENDER_FAILED: the mount put the last good code back after this Apply, and a source read while it was pending may hold
       the draft that never drew; read it again so the unsent edit shows as unsent and Apply can retry on the current digest */
      if (renderFailed && shown?.filePath === sent.filePath) {
        holdForReread(sent)
        requestMountSource(frameId, shown.nodeId ? { nodeId: shown.nodeId } : { filePath: shown.filePath })
      } else if (sent) sendQueuedSource(frameId)
      /* the read that was awaited failed: nothing more to wait for */
      else if (endReread(frameId) !== undefined) sendQueuedSource(frameId)
      return
    }
    case 'mount:env':
      store.patchMountFrame(frameId, {
        env: { theme: msg.theme, fontScale: msg.fontScale },
        ...(msg.theme !== 'light' || msg.fontScale !== 1 ? { liveEdited: true } : {}),
      })
      return
    case 'mount:playback':
      store.patchMountFrame(frameId, {
        playback: { paused: msg.paused, rate: msg.rate, frameTimeMs: msg.frameTimeMs },
      })
      return
    case 'mount:tree': {
      if (msg.revision < st.revision) return
      settleResets(frameId, msg.nodes)
      const mergedNodes = applyOptimisticOverrides(frameId, msg.revision, msg.nodes)
      const selectedNode = st.selectedId ? (findMountNode(mergedNodes, st.selectedId) ?? st.selectedNode) : null
      const hoverBounds = st.hoverId
        ? (findMountNode(mergedNodes, st.hoverId)?.bounds ?? st.hoverBounds)
        : st.hoverBounds
      const derivedComponents = st.components.length === 0 ? deriveSharedComponents(mergedNodes) : null
      store.patchMountFrame(frameId, {
        revision: msg.revision,
        nodes: mergedNodes,
        selectedNode,
        hoverBounds,
        ...(derivedComponents && derivedComponents.length > 0 ? withComponents(st, derivedComponents) : {}),
      })
      if (st.ready)
        for (const edit of takeLiveEdits(frameId, (id) => !!findMountNode(msg.nodes, id))) postPropEdit(frameId, edit)
      return
    }
    case 'mount:selection': {
      const node = msg.node ?? findMountNode(st.nodes, msg.nodeId)
      store.patchMountFrame(frameId, {
        selectedId: msg.nodeId,
        selectedNode: node,
        refusal: null,
        ...(st.inlineEdit && st.inlineEdit.nodeId !== msg.nodeId ? { inlineEdit: null } : {}),
      })
      if (msg.nodeId) {
        /* inside a drill-in, the Code tab stays on the component's own file */
        const drilled = findMountComponent(st.components, st.componentId)
        if (drilled?.sourceFile && drilled.internalNodeIds.includes(msg.nodeId))
          requestMountSource(frameId, { filePath: drilled.sourceFile })
        else requestMountSource(frameId, { nodeId: msg.nodeId })
      }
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
      /* the value the mount stored; a tree that came after the request already shows it or something newer (an Undo), so it wins,
         and so does an Undo sent after it, tree or no tree */
      const nodes =
        asked && (asked.undone || st.revision > asked.revision)
          ? st.nodes
          : withPropValue(st.nodes, msg.nodeId, msg.key, msg.value)
      if (asked && !asked.undone) keepLiveEdit(frameId, st.url, { ...editOf(asked), value: msg.value }, true)
      store.patchMountFrame(frameId, {
        nodes,
        selectedNode: findMountNode(nodes, st.selectedId) ?? st.selectedNode,
        refusal: null,
        liveEdited: true,
      })
      /* Draft subscribers fall back to the stored prop: publish it before clearing their draft. */
      useMountDrafts.getState().clearDraft(frameId, msg.nodeId, msg.key, String(asked?.value ?? msg.value))
      return
    }
    case 'mount:propRefused': {
      const asked = pending.get(msg.reqId)
      pending.delete(msg.reqId)
      if (asked)
        refusedDrafts.set(mountDraftKey(frameId, asked.nodeId, asked.key), {
          frameId,
          nodeId: asked.nodeId,
          key: asked.key,
          value: String(asked.value),
          gen: ++refusalGen,
        })
      const { type: _type, reqId: _reqId, ...refusal } = msg
      store.patchMountFrame(frameId, { refusal })
      return
    }
  }
}

function onMessage(ev: MessageEvent): void {
  const frameId = frameOfSource(ev.source)
  if (!frameId) return
  const expectedOrigin = mountOrigins.get(ev.source as Window)
  if (expectedOrigin && expectedOrigin !== ev.origin) return
  if (ev.data?.protocol === MOUNT_PAGE_PROTOCOL) {
    onPageMessage(frameId, ev.source as Window, ev.data)
    return
  }
  const msg = parseMountMessage(ev.data)
  if (msg?.type === 'mount:ready') readyOf.set(ev.source!, msg)
  if (msg) applyMountMessage(frameId, msg)
}

/** Listen once for mount messages and mirror the host's element pick into the mount. */
export function installMountBridge(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('message', onMessage)
  /* RC-301: a frame id can come back, after a delete or in another canvas: it starts without the old one's edits */
  useStore.subscribe((s, prev) => {
    if (s.canvas?.frames === prev.canvas?.frames) return
    const same = s.canvas?.id === prev.canvas?.id
    dropFrameEdits((id) => !same || !s.canvas?.frames.some((f) => f.id === id))
  })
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
      useStore.getState().patchMountFrame(left.frameId, { selectedId: null, selectedNode: null, inlineEdit: null })
      sendToMount(left.frameId, { type: 'host:select', nodeId: null })
    }
  })
}

/** Test seam: forget every registered window and pending request. */
export function resetMountBridgeForTests(): void {
  windows.clear()
  pending.clear()
  resetLiveEditsForTests()
  optimisticStacks.clear()
  refusedDrafts.clear()
  pendingResets.clear()
  resetLiveApplyForTests()
  latestSourceReq.clear()
  for (const s of [...switches.values()]) s.cancel()
  for (const { settle } of [...pendingSnapshots.values()]) settle(null)
  pendingSnapshots.clear()
  for (const id of [...cropRecords.keys()]) resetCropController(id)
  cropRecords.clear()
  for (const h of handovers.values()) clearHandoverTimers(h)
  handovers.clear()
  canvasSyncCallbacks.clear()
  reqCounter = 0
  useMountDrafts.getState().reset()
}
