import { historicalBranchLabel, useBranchHistory } from './BranchHistory'
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { MountPageViewContext, mountUrlWithPageView, mountViewFit, viewSource } from '../lib/mountPageView'
import { cancelHoverRest, dropHoverWake, restOnMount } from '../lib/mountWake'
import { createPortal, flushSync } from 'react-dom'
import type { CommentAnnotation, ElementComment, Frame, SourceRef } from '../../shared/types'
import { canCommentOpenCanvas, canEditOpenCanvas, pickedSelectors, useStore } from '../lib/store'
import { resolveAnnotation, type AnnotationGesture } from '../lib/mountAnnotations'
import { AnnotationShape, MountAnnotationOverlays, MountAnnotationSurface } from './MountAnnotations'
import { resolveSourceAtDisplayPoint } from '../lib/externalRendererBridge'
import {
  externalRendererSelectorForNode,
  formatSourceRef,
  parseExternalRendererNodeId,
  renderComposeDataUrl,
  sourceRefDisplayRect,
} from '../lib/externalRendererUi'
import { isCanvasElement } from '../lib/drawing'
import { isLayerLocked, standaloneSelector } from '../lib/layerEdits'
import { documentRect } from '../lib/frameBleed'
import { drawingDropFrame, moveDrawing, shapesOverMounts } from '../lib/drawingMove'
import { useElementMove } from './ElementMove'
import { FrameLabelLayer } from './FrameLabelLayer'
import { MOBILE_QUERY } from '../hooks/use-mobile'
import { ImageCropEditor, loadImageCrop, type ImageCropSource } from './ImageCropEditor'
import { PathEditor } from './PathEditor'
import { loadPathEdit, type PathEditSource } from '../lib/pathEditing'
import { currentPageCanvas } from '../lib/pages'
import {
  askFrameWindow,
  finishFrameSettle,
  noteFrameDocument,
  onFrameMessage,
  postToFrame,
  registerFrameWindow,
  requestFrame,
  unregisterFrameWindow,
} from '../lib/frameBridge'
import type { FrameRequests, RuntimePortMessage } from '../frame-runtime/protocol'
import { api } from '../lib/api'
import { mountCommentHit, scaleMountBounds, scaleMountNodes } from '../lib/mountComment'
import { commentPayload } from '../lib/commentPayload'
import { resolveFrameLink } from '../lib/elementLink'
import { sendWs } from '../lib/ws'
import { throttle } from '../lib/throttle'
import { getIdentity } from '../lib/identity'
import { FRAME_BOOTSTRAP } from '../lib/frameRuntime'
import { serveAssetRequest } from '../lib/frameAssets'
import { FramePreview } from './FramePreview'
import { MOD_KEY, replayWithKeys, snapBypassHeld, swallowAltKeyupOnce } from '../lib/keys'
import { FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY, counterZoom } from '../lib/layoutZoom'
import { recordCreates, recordUpdate, recordUpdates, trackSave } from '../lib/history'
import {
  imageBoxStyle,
  imageHtml,
  imageResizeMode,
  imageShellBox,
  imageShellSrc,
  imageShellStyle,
  keepsRatio,
  pictureBox,
  pictureSize,
  resizedImage,
  type ImageBox,
} from '../lib/imageCrop'
import { snapFrame } from '../lib/snap'
import { visibleGuides } from '../lib/guides'
import { gesture } from '../lib/gesture'
import { setOpenTextEdit, setTextEditor } from '../lib/textToolTarget'
import { resolvePointerAction } from '../lib/tools'
import { FrameContextMenu } from './FrameContextMenu'
import { MountCompareOverlay } from './MountCompareOverlay'
import { FrameApprovalBadge } from './FrameApproval'
import { ElementContextMenu, type LiveHit } from './ElementContextMenu'
import { TextFormatToolbar } from './TextFormatToolbar'
import type { TextFormatState } from '../lib/richText'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu'
import { framePageId } from '../../shared/pages'
import { posthog } from '../lib/posthog'
import { isResidentLimit } from './TeamAllowance'
import { CommentComposer, CommentPin, CommentThread } from './CommentPopovers'
import { PixelGrid } from './PixelGrid'
import { FrameKindIcon, useFrameKind } from './FrameKindIcon'
import {
  MountControlBar,
  MountOverlay,
  MountSignIn,
  NeutralMountFrame,
  getMountBackdropUrl,
  useMountDetection,
} from './NeutralMountFrame'
import { SameScreenChip, SameScreenOutline } from './SameScreen'
import { isTypingTarget } from '../lib/keys'
import {
  mountLayersReady,
  captureMountSnapshot,
  getMountSnapshotFullUrl,
  getMountSnapshotUrl,
  mountMissing,
  mountPictureOutdated,
  resumeMountFrame,
  subscribeMountSnapshots,
  suspendMountFrame,
} from '../lib/mountKeepAlive'
import { MOUNT_LOADING } from '../lib/mountLoading'
import { useMountBootSlot } from '../lib/useMountBootSlot'
import {
  detectMountUrl,
  frameHitPoint,
  mountSelector,
  sendToMount,
  startMountInlineTextEdit,
} from '../lib/neutralMountBridge'
import { FRAME_COMMENT_SELECTOR, isElementComment, isFrameComment, elementCommentPosition } from '../../shared/comments'
import { elementIdSelector } from '../../shared/elementId'
import { cn } from '@/lib/utils'
import { Badge } from './ui/badge'
import { Tooltip } from './ui/tooltip'
import { ErrorFallback } from './ui/error-boundary'
import { EditIcon, EyeClosedIcon, GithubIcon, LockIcon, SyncIcon } from './ui/icons'
import { isSyncedFrame } from '../lib/sync'
import { isGithubFrame, isGithubPlaceholder } from '../lib/github'
import { AgentIcon } from './AgentIcon'
import { ElementResizeHandles, type ElementGeometry } from './ElementResizeHandles'
import { selectionBox } from '../lib/elementRotate'
import { FrameResizeHandles } from './FrameResizeHandles'
import { keepAnchorTurned, keepRatioAfterSnap, resizeFrameRect } from '../lib/frameResize'
import {
  pointerAngle,
  rotateVector,
  rotatedBounds,
  rotatedBy,
  turnedDropRect,
  unrotatePoint,
} from '../../shared/frameRotation'
import { frontOf, stackOf } from '../../shared/frameStack'
import { sizeLabel, type ResizeHandle } from '../lib/elementResize'
import { withFontFaces } from '../../shared/fonts'
import { withWebFontLinks } from '../../shared/webFonts'
import { DOOP_ATTR } from '../../shared/doopAttrs'
import { composeFrame, frameSource, useComposedFrame } from '@/lib/frameCompose'
import { canvasFonts } from '../lib/customFonts'
import { t as translate, useT } from '../lib/i18n'

function isLinkedPreview(frameId: string): boolean {
  const link = new URLSearchParams(location.search)
  return link.get('frame') === frameId && !link.has('comment')
}

/** ?comment=<rootId> — the link in a comment email. The thread opens once
 *  Stage has selected the linked frame (deselection closes popovers, and on
 *  first paint no frame is selected yet). Frames that do not hold the
 *  comment ignore it: only a root with that id ever renders an open popover. */
function deepLinkedThread(): string | null {
  return new URLSearchParams(location.search).get('comment')
}

/** Where a pointer event landed relative to an element, in design px (screen
 *  px over the camera zoom: the frame lives inside the zoomed stage). */
function designPoint(e: { clientX: number; clientY: number }, el: Element, rotation = 0): { x: number; y: number } {
  const box = el.getBoundingClientRect()
  const zoom = useStore.getState().viewport.zoom
  if (!rotation) return { x: (e.clientX - box.left) / zoom, y: (e.clientY - box.top) / zoom }
  /* a turned frame's box is the axis-aligned bounds of the turned element:
     the press is turned back about its centre to land in the design */
  const size =
    el instanceof HTMLElement
      ? { width: el.offsetWidth * zoom, height: el.offsetHeight * zoom }
      : { width: box.width, height: box.height }
  const at = unrotatePoint({ x: e.clientX, y: e.clientY }, box, size, rotation)
  return { x: at.x / zoom, y: at.y / zoom }
}

/** Where a press landed on its target, as `offsetX` measured it; `offsetX`
 *  itself counts zoomed px in Chromium under the world's CSS zoom. */
function designOffset(e: React.PointerEvent<HTMLElement>, rotation = 0): { x: number; y: number } {
  return designPoint(e, e.target instanceof HTMLElement ? e.target : e.currentTarget, rotation)
}

interface ModifierState {
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** ⌘ alone on a Mac, Ctrl alone elsewhere: the chord that follows a link. */
function linkModifier(e: ModifierState): boolean {
  return (MOD_KEY === '⌘' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey
}

/** Whether the link chord is held, shared by every frame: one set of
 *  listeners for the page, not one per frame on the pointer's hottest path.
 *  Every key and every pointer move or press re-reads the chord from the event
 *  itself, so a key-up the page never saw (released while another window or a
 *  frame had focus) cannot leave it stuck on. */
const linkChord = (() => {
  let held = false
  const listeners = new Set<() => void>()
  const set = (next: boolean) => {
    if (next === held) return
    held = next
    for (const listener of listeners) listener()
  }
  const read = (e: KeyboardEvent | PointerEvent) => set(linkModifier(e))
  const reset = () => set(false)
  const onKey = (e: KeyboardEvent) => read(e)
  const onPointer = (e: PointerEvent) => read(e)
  function attach() {
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    window.addEventListener('pointermove', onPointer, true)
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('blur', reset)
    document.addEventListener('visibilitychange', reset)
  }
  function detach() {
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('keyup', onKey)
    window.removeEventListener('pointermove', onPointer, true)
    window.removeEventListener('pointerdown', onPointer, true)
    window.removeEventListener('blur', reset)
    document.removeEventListener('visibilitychange', reset)
  }
  return {
    subscribe(listener: () => void) {
      if (!listeners.size) attach()
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size) return
        detach()
        held = false
      }
    },
    held: () => held,
  }
})()

/** True while the link chord is held, so links only look followable when a
 *  click would follow them. */
function useLinkModifier(): boolean {
  return useSyncExternalStore(linkChord.subscribe, linkChord.held)
}

/* Counter-scale contract: chrome that keeps constant on-screen size divides
   by the `--zoom` variable the Stage publishes (capped at 2.4× when zoomed
   far out, so a pin or label never dwarfs the frame it sits on). Preserve
   these expressions exactly. */
const COUNTER_SCALE = '[transform:scale(min(calc(1/var(--zoom,1)),2.4))]'
/* The text formatting bar and the composer are not capped, like the rest of the
   comment UI (CommentPopovers): screen UI the user reads and types in keeps
   its size at every zoom, the way Figma's comment pins do. */
const POPOVER_SCALE = '[transform:scale(calc(1/var(--zoom,1)))_translateY(calc(-100%_-_8px))]'

/* screen px between a frame's name and its top edge, at every zoom */
const LABEL_GAP = 6

/** The world y of the lowest point a frame reaches, turned or not. */
function badgeBottom(frame: Frame): number {
  const b = rotatedBounds(frame, frame.rotation ?? 0)
  return b.y + b.height
}
/* a selected frame's outline, grips and popovers paint above every frame on
   the page (whose z-indexes are their ranks in the paint order), so a layer
   in front never covers the selection being worked on */
const SELECTION_CHROME_Z = 1_000_000
/** How long after `mount:ready` a mount page may still show its loading cover: the runtime's 150 ms fade, and some slack. */
const MOUNT_COVER_MS = 200
const EDITOR_CHIP =
  'inline-flex items-center gap-1 rounded-full px-[7px] py-0.5 text-micro font-semibold text-white animate-[chip-in_0.25s_ease] @max-[180px]/title:px-[4px] @max-[180px]/title:py-[3px]'
/* a frame narrower on screen than a chip's words keeps only its icon, so
   neighbouring frames' chips never run into each other */
const EDITOR_CHIP_TEXT = '@max-[180px]/title:hidden'

/** A hidden frame's place on the stage: nothing, unless it is selected —
 *  then a dashed box with its name, so a pick from the Layers panel still
 *  shows where the frame sits. It takes no pointer events: there is nothing
 *  to drag, and the eye in the Layers panel is the way back. */
export function HiddenFrameView({ frame, stack }: { frame: Frame; stack?: number }) {
  const selected = useStore((s) => s.selectedIds.includes(frame.id))
  if (!selected) return null
  return (
    <div
      className="pointer-events-none absolute"
      style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height, zIndex: stack }}
    >
      <div
        className={cn(
          'absolute -top-[26px] left-0 flex origin-bottom-left items-center gap-1.5 whitespace-nowrap text-label/4.5 font-semibold text-ink-faint',
          COUNTER_SCALE,
        )}
      >
        <EyeClosedIcon width={11} height={11} />
        <span>{frame.name}</span>
      </div>
      <div className="absolute inset-0 border border-dashed border-ink-faint bg-paper-deep/40 outline-2 outline-offset-1 outline-dashed outline-brand" />
    </div>
  )
}

/** A frame whose view failed to render keeps its box on the board, with the
 *  fallback in the middle at screen size. The box is empty canvas to the
 *  Stage (`data-frame-failed`), so pans and marquees still start on it. */
export function FrameFailed({ frame, stack, retry }: { frame: Frame; stack?: number; retry: () => void }) {
  return (
    <div
      data-frame-failed
      className="absolute grid place-items-center border border-dashed border-line bg-surface"
      style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height, zIndex: stack }}
    >
      <div className={cn('w-max', COUNTER_SCALE)} onPointerDown={(e) => e.stopPropagation()}>
        <ErrorFallback retry={retry} />
      </div>
    </div>
  )
}

/* Figma-style ⌥-drag duplicate cursor: a doubled pointer, hotspot on the
   front arrow's tip. `copy` is the fallback where custom cursors fail. */
const DUP_CURSOR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M9 8v12.6l3.4-2.9 2 4.6 2.3-1-2-4.5 4.5-.4z" fill="#000" stroke="#fff" stroke-width="1.2"/><path d="M4 3v12.6l3.4-2.9 2 4.6 2.3-1-2-4.5 4.5-.4z" fill="#000" stroke="#fff" stroke-width="1.2"/></svg>`
const DUP_CURSOR = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(DUP_CURSOR_SVG)}") 4 3, copy`

/** True while ⌥ is held. The duplicate cursor must be showing BEFORE the
 *  drag starts: Chromium freezes the effective cursor for the duration of a
 *  pointer drag, so a swap at drag-start never paints. */
function useDupModifier(): boolean {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => setHeld(e.altKey)
    const reset = () => setHeld(false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
      window.removeEventListener('blur', reset)
    }
  }, [])
  return held
}

/** Re-render the iframe at most every `ms` — keeps streaming chunk updates smooth. */
function useThrottledValue<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  const last = useRef(0)
  useEffect(() => {
    const wait = Math.max(0, last.current + ms - Date.now())
    const t = window.setTimeout(() => {
      last.current = Date.now()
      setV(value)
    }, wait)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return v
}

interface ProbeHit {
  selector: string
  /** the `data-doop-id` the element already wears, if something stamped one */
  elementId?: string
  /** where the click landed, in design px, when the hit came from one */
  point?: { x: number; y: number }
  tag: string
  text: string
  snippet: string
  rect: { x: number; y: number; width: number; height: number }
  /** whether a width/height applies to the box (not an inline text run) */
  sizable?: boolean
  /** the element's own turn, degrees clockwise, and its box before it:
   *  the selection furniture is drawn on the box and turned with it */
  rotation?: number
  box?: { width: number; height: number }
  /** inside a locked layer: selectable, but it takes no edits */
  locked?: boolean
  /** Compose source location when the hit came from a Compose PNG overlay */
  sourceRef?: SourceRef
  /** the layer selector (`mount:<nodeId>`) a mount annotation's comment is sent with, while the probe itself
   *  stays the frame's `body` so no layer is selected by drawing one */
  pinSelector?: string
  /** how a mount annotation (layer, rectangle, arrow) was drawn; it travels with the anchor it made */
  annotation?: CommentAnnotation
  /** which annotation draft this is: a new one gets a fresh composer, never the last one's text */
  draftId?: number
}

/* what a surface click's probe is for; see `probeIntent` */
type ProbeIntent = 'pick' | 'comment' | 'toggle'

/** Ask the frame's runtime where the element behind `selector` is now:
 *  comment pins, outlines of a pick. `then` hears only an answer. */
function locate(
  iframe: HTMLIFrameElement | null,
  selector: string,
  then: (found: FrameRequests['doop:locate']['reply']) => void,
) {
  const win = iframe?.contentWindow
  if (!win) return
  void askFrameWindow(win, 'doop:locate', { selector }).then((reply) => {
    if (reply) then(reply)
  })
}

/* a comment on the frame as a whole, anchored at the point clicked */
function frameCommentHit(x: number, y: number): ProbeHit {
  return { selector: FRAME_COMMENT_SELECTOR, tag: 'frame', text: '', snippet: '', rect: { x, y, width: 0, height: 0 } }
}

/* where a comment made from the frame's name is pinned: just inside its
   top-left corner, under the name it was made from */
const FRAME_NAME_COMMENT_AT = 12

type DragRect = { id: string; x: number; y: number; width: number; height: number; rotation?: number }

interface HoverHit {
  tag: string
  /** the runtime's positional path to the element, the same language the picked element's `probe` speaks */
  selector: string
  rect: { x: number; y: number; width: number; height: number }
  href?: string | null
  /** the box of the link around the pointer, in design px */
  linkRect?: { x: number; y: number; width: number; height: number } | null
}

/* Counter-scaled overlays (labels, pins, popovers) get their scale from the
   `--zoom` CSS variable the Stage sets, so a viewport change never re-renders
   this component — memo holds as long as the frame and layout zoom are unchanged. */
/* the stand-ins an ⌥ drag shows at the originals' origins: local-only
   frames, which no write path may carry anywhere */
const ephemeralFrames = new Set<string>()

export function MountPictureProgress({
  frames,
  readOnly,
  picturesPending,
}: {
  frames: Frame[]
  readOnly: boolean
  picturesPending: boolean
}) {
  const mounts = useMemo(() => frames.filter((f) => !f.hidden && detectMountUrl(f.html)), [frames])
  const text = useSyncExternalStore(subscribeMountSnapshots, () => {
    const pictured = mounts.filter((f) => getMountSnapshotUrl(f.id))
    const stale = pictured.filter((f) => mountPictureOutdated(f.id)).length
    const waiting = readOnly && !picturesPending && pictured.length < mounts.length
    const hint = waiting ? ' Waiting for an editor.' : ''
    return `${pictured.length}/${mounts.length} previews available${stale ? ` (${stale} stale)` : ''}.${hint}`
  })
  if (!mounts.length) return null
  return (
    <output className="pointer-events-none absolute top-[calc(var(--chrome-top,0px)+16px)] left-1/2 z-[34] w-max max-w-[80%] -translate-x-1/2 rounded-pill bg-surface px-3 py-1.5 text-center text-label text-ink shadow-pop">
      {text}
    </output>
  )
}

const missingPreviewWord = { signin: 'Sign in', unpublished: 'No build', timeout: 'Failed', nopicture: 'Failed' }

export const FrameView = memo(function FrameView({
  frame,
  stack,
  layoutZoom,
  mounted = true,
  hidden = false,
  offPage = false,
  findMatch,
  onFollowLink,
}: {
  frame: Frame
  /** its place in the page's paint order (the Stage's z-index), front highest */
  stack?: number
  layoutZoom: number
  /** False while the frame is culled (far, small or over the live cap): it keeps its box but holds no iframe (frameCulling). */
  mounted?: boolean
  /** A hidden mount frame kept alive (see mountKeepAlive): invisible, untouchable and paused, but still the same iframe. */
  hidden?: boolean
  offPage?: boolean
  findMatch?: boolean
  onFollowLink?: (source: Frame, href: string) => void
}) {
  const t = useT()
  const [menuTarget, setMenuTarget] = useState<
    'frame' | 'loading' | { selector: string | null; html: string; hit?: LiveHit }
  >('frame')
  const [menuProbe, setMenuProbe] = useState<{ request: number; html: string; x: number; y: number } | null>(null)
  const menuKind = useRef<'frame' | 'element'>('frame')
  /* the element a reader had picked when they opened the frame menu, which
     is the only menu they get: its link is offered there */
  const [menuElement, setMenuElement] = useState<ProbeHit | null>(null)
  const menuRequest = useRef(0)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const linkPress = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  /* the design point the latest hover probe was asked at, and the one its
     answer (the `hover` drawn) is for: probes are throttled with no trailing
     one, so the drawn hover can be for a spot the pointer has left */
  const hoverAsked = useRef<{ x: number; y: number } | null>(null)
  const hoverAnswered = useRef<{ x: number; y: number } | null>(null)
  const sentCursor = useRef<string | null>(null)
  const syncCursorRef = useRef(() => {})
  // oxlint-disable-next-line react/refs -- the latest sync, for listeners and observers attached once
  syncCursorRef.current = () => {
    const surface = surfaceRef.current
    const win = iframeRef.current?.contentWindow
    if (!surface || !win) return
    const cursor = getComputedStyle(surface).cursor || 'default'
    if (cursor === sentCursor.current) return
    sentCursor.current = cursor
    postToFrame(win, { type: 'doop:cursor', cursor })
  }
  const elementMove = useElementMove(frame, layoutZoom)
  const labelLayer = useContext(FrameLabelLayer)
  const [pathEdit, setPathEdit] = useState<PathEditSource | null>(null)
  const [cropEdit, setCropEdit] = useState<ImageCropSource | null>(null)
  const editRequest = useRef(0)
  const closePathEdit = useCallback(() => {
    editRequest.current++
    setPathEdit(null)
  }, [])
  const closeCropEdit = useCallback(() => {
    editRequest.current++
    setCropEdit(null)
  }, [])
  const selected = useStore((s) => s.selectedIds.includes(frame.id))
  /* toolbar, size badge, grips and rotate zones act on one frame: a multi-selection keeps only the outlines */
  const soleSelected = useStore((s) => s.selectedIds.length === 1 && s.selectedIds[0] === frame.id)
  const contextMenuOpen = useStore((s) => s.ctxMenu?.frameId === frame.id)
  /* space held: the shield stays up even in edit mode, so the press reaches
     the Stage and pans instead of vanishing into the editable iframe */
  const panMode = useStore((s) => s.panMode)
  const fileDragging = useStore((s) => s.fileDragging)
  /* the canvas tool: Hand lets presses fall through to the Stage, Comment
     turns a click on the surface into a comment on the element under it */
  const tool = useStore((s) => s.tool)
  /* a view or comment link: the frame can be selected and looked at, never
     moved, resized or edited — the server refuses those writes anyway */
  const readOnly = useStore((s) => !canEditOpenCanvas(s))
  const select = useStore((s) => s.select)
  const flash = useStore((s) => s.flashes[frame.id])
  const stream = useStore((s) => s.streams[frame.id])
  const externalFrame = useStore((s) => s.externalRendererFramesById[frame.id] ?? null)
  const isExternalStale = useStore(
    (s) =>
      (s.externalRendererFrameId === frame.id || s.externalRendererFrameIds.includes(frame.id)) &&
      (s.externalRendererStatus === 'stale' || s.externalRendererStatus === 'error'),
  )
  const externalRendererMessage = useStore((s) => s.externalRendererMessage)
  /* select the stable presences map, derive in render — a selector that
     builds a fresh array re-renders every frame on EVERY store update
     (zustand compares by identity), which defeats the memo above */
  const presences = useStore((s) => s.presences)
  const me = getIdentity().clientId
  const editors = Object.values(presences).filter((p) => p.activeFrameId === frame.id && p.clientId !== me)
  const [dragging, setDragging] = useState(false)
  /* a pasted image being resized: the picture as each move leaves it, drawn
     by a plain <img> over the frame while its document is hidden, so the
     drag never waits on the document (rewritten on every move, it caught up a
     beat late and stuttered). Its markup is written once, at the release, and
     the stand-in stays until the document shows that markup (`until`). */
  const [imageDrag, setImageDrag] = useState<{
    src: string
    box: ImageBox
    /* the image's own inline styles: opacity, corner radius, filters */
    style: Record<string, string>
    until?: string
  } | null>(null)
  /* a standalone shape on its way across the canvas shows as itself alone:
     no ring, grips or size badge until it is let go */
  const [shapeMoving, setShapeMoving] = useState(false)
  /* a standalone element dragged over a frame: the frame it would go into,
     highlighted in the world the way a drawing's drop target is */
  const [dropTarget, setDropTarget] = useState<{ frame: Frame; world: Element } | null>(null)
  /* a grip on the selected element is being dragged: no hover outlines
     meanwhile, and the selection outline follows the element */
  const [resizing, setResizing] = useState(false)
  /* ⌥-drag (Figma-style duplicate): the original stays behind, the copy
     rides the cursor — the doubled cursor shows from the moment ⌥ is held */
  const [duping, setDuping] = useState(false)
  const dupKeyHeld = useDupModifier()
  const linkKeyHeld = useLinkModifier()
  const [editing, setEditing] = useState(false)
  /* A frame that has entered an edit session keeps its iframe for the page's lifetime: the runtime's last
     text save arrives on a delay and a removed iframe's message is dropped, so there is no safe moment to
     release it. Frames nobody edited (the bulk of a canvas) are still culled. */
  const [everEdited, setEverEdited] = useState(false)
  /* a frame that declares a neutral extension mount is that live page, not a doop document */
  const baseMountUrl = detectMountUrl(frame.html)
  const pageView = useContext(MountPageViewContext)
  const appliesView = !offPage && !!baseMountUrl && !!pageView?.source && viewSource(baseMountUrl) === pageView.source
  const variant = appliesView ? pageView.selected : undefined
  const mountFit = mountViewFit(frame.width, variant?.width)
  const unavailableView = appliesView && !!pageView.requested && !variant
  const mountUrl = unavailableView
    ? null
    : variant && baseMountUrl
      ? mountUrlWithPageView(baseMountUrl, variant.id)
      : baseMountUrl
  useMountDetection(frame.id, mountUrl)
  const previewSize = useStore((s) => {
    const width = frame.width * s.viewport.zoom
    return !mountUrl || width >= 160 ? 'full' : width >= 48 ? 'compact' : 'tiny'
  })
  const compactPreview = previewSize !== 'full'
  const [compareUrl, setCompareUrl] = useState<string | null>(null)
  if (compareUrl && (!soleSelected || hidden || compareUrl !== mountUrl)) setCompareUrl(null)
  const comparing = Boolean(compareUrl)
  function toggleCompare() {
    select(frame.id)
    setCompareUrl(comparing ? null : mountUrl)
  }
  const frameKind = useFrameKind(frame.id, !!mountUrl)
  /* the fallback backdrop is keyed by the build revision, so a new build or a Refresh must re-render it */
  useStore((s) => s.mountFrames[frame.id]?.buildId ?? null)
  useStore((s) => s.mountFrames[frame.id]?.reloadNonce ?? 0)
  /* Unified tools: Select (V) = inspect/select layers, Hand (H) = live interact inside mount frames.
     While in Hand (H) mode, hide all Select-mode inspection chrome (bounding boxes, rulers, popups, control bar)
     without clearing selection state, so pressing V restores the exact previous inspection instantly. */
  const hideSelectInspection = tool === 'hand' && !panMode
  /* following a peer, a mount shows their session (mountFollow.ts): it is watched, so the shield stays up */
  const following = useStore((s) => s.following !== null)
  const mountInteract = Boolean(mountUrl && hideSelectInspection && !following)
  const liveMountSelectedBounds = useStore((s) => {
    if (!mountUrl) return null
    const st = s.mountFrames[frame.id]
    if (!st?.selectedId) return null
    const find = (list: typeof st.nodes): (typeof st.nodes)[number]['bounds'] | null => {
      for (const n of list) {
        if (n.id === st.selectedId) return n.bounds
        const hit = find(n.children)
        if (hit) return hit
      }
      return null
    }
    return find(st.nodes) ?? (st.selectedNode?.id === st.selectedId ? st.selectedNode.bounds : null)
  })
  const keepIframe = !unavailableView && !externalFrame && !mountUrl && (mounted || everEdited)
  /* A hidden frame keeps only an iframe that was live when it was hidden, even if culling changes. */
  /* of a multi-selection only the focused frame passes culling's cap: a select-all must not boot every page (RC-290) */
  const focused = useStore((s) => s.selectedId === frame.id)
  const [lastVisibleMount, setLastVisibleMount] = useState(mounted || focused)
  if (!hidden && lastVisibleMount !== (mounted || focused)) setLastVisibleMount(mounted || focused)
  const keepMount = mounted || focused || (hidden && lastVisibleMount)
  /* eight Wasm mounts must not all boot at once: a frame renders its iframe when it has a boot slot */
  const linkedPreview = !!mountUrl && selected && isLinkedPreview(frame.id)
  const hasRecordedBranch = useStore(({ canvas }) => {
    if (!linkedPreview || !canvas) return false
    const pageId = framePageId(canvas, frame)
    return !!canvas.pages?.find((page) => page.id === pageId)?.mount
  })
  const unknownLinkedPreview = linkedPreview && !hasRecordedBranch
  const history = useBranchHistory()
  const historical = useStore((s) => (s.canvas ? history[framePageId(s.canvas, frame)] : undefined))
  const mountSlot = useMountBootSlot(frame, !!mountUrl && keepMount && !historical, selected, hidden)
  /* RC-290: the frame's picture (its last snapshot, else the server's) stands in while it holds no iframe and covers a
     booting page until it says ready; old pictures stay visible while the current build is captured */
  const snapshotUrl = useSyncExternalStore(subscribeMountSnapshots, () =>
    !variant || useStore.getState().mountFrames[frame.id]?.url === mountUrl ? getMountSnapshotUrl(frame.id) : null,
  )
  const fullSnapshotUrl = useSyncExternalStore(subscribeMountSnapshots, () =>
    variant ? null : getMountSnapshotFullUrl(frame.id),
  )
  const needsFullSnapshot = useStore(
    (s) => !!fullSnapshotUrl && !hidden && frame.width * s.viewport.zoom * window.devicePixelRatio > 390,
  )
  const outdated = useSyncExternalStore(subscribeMountSnapshots, () => mountPictureOutdated(frame.id))
  const marked = useSyncExternalStore(subscribeMountSnapshots, () => mountMissing(frame.id))
  const missing = mountUrl ? marked : null
  /* a picture of the page once it is up, and again when it is let go (deselected, or out of Hand), so a culled frame
     shows the page as it was last seen */
  const mountReady = useStore((s) => s.mountFrames[frame.id]?.ready ?? false)
  useEffect(() => {
    if (!mountReady) return
    const t = setTimeout(() => captureMountSnapshot(frame.id), 600)
    return () => clearTimeout(t)
  }, [mountReady, frame.id, selected, mountInteract])
  /* RC-301: a page that says ready is not painted yet (the Compose runtime only then starts fading its loading cover out,
     over 150 ms), so the picture stays that much longer.
     ponytail: a fixed wait from the next frame; hide on `mount:firstPaint` once the runtime sends it on boot too. */
  const [mountPainted, setMountPainted] = useState(false)
  if (mountPainted && !mountReady) setMountPainted(false)
  const handedOverPainted = useStore((s) => s.mountFrames[frame.id]?.painted ?? false)
  useEffect(() => {
    if (!mountReady) return
    let timer = 0
    const raf = requestAnimationFrame(() => (timer = window.setTimeout(() => setMountPainted(true), MOUNT_COVER_MS)))
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [mountReady])
  const layersReady = useStore((s) => mountLayersReady(s.mountFrames[frame.id]))
  /* RC-645: a ready page may never send a tree (or send it late): past the load ceiling only the label ends */
  const treeless = useStore((s) => !!s.mountFrames[frame.id]?.ready) && !layersReady
  const [treeGivenUp, setTreeGivenUp] = useState(false)
  useEffect(() => {
    if (!treeless) return
    const timer = window.setTimeout(() => setTreeGivenUp(true), MOUNT_LOADING.failMs)
    return () => {
      window.clearTimeout(timer)
      setTreeGivenUp(false)
    }
  }, [treeless])
  const loadingLayers =
    !!mountUrl && keepMount && !layersReady && !treeGivenUp && !missing && !frame.locked && !hideSelectInspection
  const livePicture = keepMount && mountSlot && mountReady && (mountPainted || handedOverPainted)
  const stalePicture = snapshotUrl && outdated && !livePicture
  useEffect(() => () => dropHoverWake(frame.id), [frame.id])
  /* a resting mouse or pen boots the page, unless the camera moved, the tool changed or the frame was locked since */
  function restForLayers(pointerType: string, buttons: number) {
    if (!mountUrl) return
    const { viewport } = useStore.getState()
    if (tool !== 'select' || pointerType === 'touch' || buttons) return cancelHoverRest()
    restOnMount(frame.id, () => {
      const s = useStore.getState()
      const locked = s.canvas?.frames.find((f) => f.id === frame.id)?.locked
      return s.viewport === viewport && s.tool === 'select' && !locked
    })
  }
  /* hide pauses the live page, show resumes it; the iframe itself is never touched */
  const wasHidden = useRef(hidden)
  useEffect(() => {
    if (wasHidden.current === hidden) return
    wasHidden.current = hidden
    if (!mountUrl) return
    if (hidden) suspendMountFrame(frame.id)
    else resumeMountFrame(frame.id)
  }, [hidden, mountUrl, frame.id])
  /* after exiting edit mode, hold renders until the final serialized HTML
     lands in the store — otherwise a stale post would morph the edit away */
  const [suspendPost, setSuspendPost] = useState(false)

  /* one throttle per frame, so a group drag broadcasts every member —
     a single throttle would keep only the last frame written each tick */
  const dragSenders = useRef(new Map<string, (f: DragRect) => void>()).current
  function sendDrag(id: string, f: DragRect) {
    let send = dragSenders.get(id)
    if (!send) {
      send = throttle((r: DragRect) => {
        sendWs({
          type: 'frame:drag',
          frameId: r.id,
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          ...(r.rotation !== undefined ? { rotation: r.rotation } : {}),
        })
      }, 50)
      dragSenders.set(id, send)
    }
    send(f)
  }

  function startDrag(
    e: React.PointerEvent<HTMLDivElement>,
    mode: 'move' | 'resize',
    probeOnClick = false,
    panelOnClick = false,
    skipElement = false,
    /* the grip a resize pulls; a move ignores it */
    handle: ResizeHandle = 'se',
  ): { move: (event: PointerEvent) => void; up: () => void } | undefined {
    if ((pathEdit || cropEdit) && probeOnClick) return
    const s = useStore.getState()
    const action = resolvePointerAction({
      tool: s.tool,
      target: 'frame',
      button: e.button,
      pointerType: e.pointerType,
      spaceHeld: s.panMode,
    })
    /* a pan (Hand, space held, middle button): let the event reach the
       Stage, which pans */
    if (action === 'pan') return
    if (action === 'comment') {
      /* the Comment tool: no drag — the frame is selected and a click on its
         surface opens the composer on the element under the pointer */
      e.stopPropagation()
      e.preventDefault()
      /* one unsent note at a time: a press that would start another (a frame's title included)
         brings the holding frame's note back and starts nothing */
      if (s.draftHeldFor(frame.id)) return
      if (!s.selectedIds.includes(frame.id)) select(frame.id)
      if (probeOnClick) {
        const at = designOffset(e, frame.rotation)
        probeAt(at.x, at.y, 'comment')
      } else if (panelOnClick) {
        /* the frame's name: a comment on the frame as a whole, the one a
           frame filled edge to edge by its layers leaves no background for */
        commentOnFrame()
      }
      return
    }
    /* a locked frame is not the stage's to select, move or resize: the press
       falls through to the Stage, which treats it as empty canvas */
    if (action !== 'frame-drag' || frame.locked) return
    if (!canEditOpenCanvas(s)) {
      e.stopPropagation()
      if (!s.selectedIds.includes(frame.id)) select(frame.id)
      return
    }
    // A new surface press supersedes the previous click, including an iframe
    // reply that is already in flight when the next layer starts moving.
    if (mode === 'move' && probeOnClick && !skipElement) cancelProbe()
    if (
      mode === 'move' &&
      probeOnClick &&
      !skipElement &&
      !externalFrame &&
      !mountUrl &&
      elementMove.start(
        e,
        (press, move, released) => {
          const drag = startDrag(press, mode, probeOnClick, panelOnClick, true)
          if (move) drag?.move(move)
          if (released) drag?.up()
        },
        (selector, picked) => {
          /* a double-click on a picked group goes into it, else edits. The
             browser's own dblclick may have gone in already: from the pick
             the press saw, both go to the same layer. A press that saw no
             pick (the first click's hit test still out) goes by the pick now */
          const at = designOffset(e, frame.rotation)
          void enterGroup(at, picked.length ? picked : undefined).then((entered) => {
            if (!entered) void enterElementEdit({ selector })
          })
        },
        (hit) => {
          clearHover()
          setProbe(hit)
        },
      )
    )
      return
    e.stopPropagation()
    e.preventDefault()
    /* ⌥-drag duplicates, Figma-style, read live through the gesture: while
       ⌥ is held a copy of every dragged frame shows at its origin, and the
       chord at release decides — held: the originals stay put and new frames
       land where the drag ended; off: a plain move. Nothing is written or
       broadcast for the copies before the release */
    let altHeld = mode === 'move' && e.altKey
    let altSeen = altHeld
    /* ⇧-click on the surface of the one selected frame adds the element
       under the pointer to the picked set (or drops it) once the press
       turns out to be a click; elsewhere plain ⇧-click adds the frame to
       (or drops it from) the selection, and a dropped frame does not start
       a drag */
    const togglesElement =
      mode === 'move' &&
      probeOnClick &&
      e.shiftKey &&
      !e.altKey &&
      s.selectedIds.length === 1 &&
      s.selectedIds[0] === frame.id
    if (togglesElement) {
      /* the frame stays selected: a drag moves it, a click picks */
    } else if (mode === 'move' && e.shiftKey && !e.altKey) {
      useStore.getState().toggleSelect(frame.id)
      if (!useStore.getState().selectedIds.includes(frame.id)) return
    } else if (!useStore.getState().selectedIds.includes(frame.id)) {
      /* clicking a frame already in a group keeps the group — the drag
         moves all of them */
      const panelShowing = useStore.getState().elementPanelOpen && !!useStore.getState().selectedElement
      select(frame.id)
      /* a standalone shape is the whole of its shell: with the element panel
         up, the press picks it at once, so the panel swaps to it in place
         instead of closing until the click's probe answers a beat later */
      const shape = panelShowing && mode === 'move' && probeOnClick ? standaloneSelector(frame) : null
      if (shape) useStore.getState().pickElement({ frameId: frame.id, selector: shape })
    } else if (panelOnClick && useStore.getState().selectedElement?.frameId === frame.id) {
      /* grabbing the title bar while one of its elements is picked means
         "the whole frame now" — drop the element selection */
      useStore.getState().pickElement(null)
      closePopovers() // and its outline, so a stale target never lingers
    }
    setDragging(true)
    clearHover()
    const start = { x: e.clientX, y: e.clientY }
    const off = designOffset(e, frame.rotation)
    const orig = { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
    /* the drag's baseline: finger position and frame rect the deltas are
       measured from. Starts at pointer-down, and re-anchors while a pinch
       owns the finger so the drag resumes from where the finger is (and at
       the zoom it is now) rather than jumping by the pinch's displacement */
    let base = { x: start.x, y: start.y, rect: orig }
    let moved = false
    /* a pasted image resizes as in Figma: scaled with its box, cropped with ⌘
       (Ctrl elsewhere), squished with ⌃ on a Mac, decided live from the keys */
    const origHtml = frame.html
    const imageAtPress = mode === 'resize' ? imageShellBox(origHtml, orig) : null
    const imageSrc = imageAtPress ? imageShellSrc(origHtml) : null
    const imageStyle = imageAtPress ? imageShellStyle(origHtml) : {}
    const sizeOf = pictureSize(imageSrc)
    /* where the picture itself is drawn at the press, which a squish stretches
       over; asked again on each move until the picture's size is known */
    let squishFrom: ImageBox | null = null
    let imageNow: ImageBox | null = null
    /* where the pointer let go, for a standalone element dropped on a frame */
    let last = { x: start.x, y: start.y }
    const stage = e.currentTarget.closest('.stage')
    if (altHeld) setDuping(true)
    /* a move carries every selected frame along (locked ones stay put — a
       Layers-panel selection may hold one); a resize is this frame only */
    const frames = currentPageCanvas()?.frames ?? []
    const selectedIds = mode === 'move' ? useStore.getState().selectedIds : [frame.id]
    const group = frames
      .filter((f) => selectedIds.includes(f.id) && !f.locked)
      .map((f) => ({ id: f.id, orig: { x: f.x, y: f.y, width: f.width, height: f.height } }))
    const groupIds = new Set(group.map((g) => g.id))
    const world = stage?.querySelector('.world') ?? null
    /* a standalone element is one thing on the canvas: a drag of it alone
       can land in a frame, and can be called off */
    const standaloneMove = mode === 'move' && isCanvasElement(frame.html) && group.length === 1 && !!stage
    const toWorld = (clientX: number, clientY: number) => {
      const box = stage!.getBoundingClientRect()
      const vp = useStore.getState().viewport
      return { x: (clientX - box.left - vp.x) / vp.zoom, y: (clientY - box.top - vp.y) / vp.zoom }
    }
    let target: Frame | null = null
    let cancelled = false
    /* the local frames standing in for the copies at the origin while ⌥ is
       held: store-only, never saved and never broadcast */
    const tempCopies: string[] = []
    // oxlint-disable-next-line react/purity -- startDrag runs on a pointer press, never during render
    const dupTag = Math.random().toString(36).slice(2)
    const removeTempCopies = () => {
      for (const id of tempCopies.splice(0)) {
        ephemeralFrames.delete(id)
        useStore.getState().removeFrame(id)
      }
    }
    const syncDupCopies = () => {
      if (mode !== 'move') return
      if (!altHeld || !moved) {
        removeTempCopies()
        return
      }
      const live = useStore.getState().canvas?.frames ?? []
      for (const g of group) {
        const id = `dup-${dupTag}-${g.id}`
        if (tempCopies.includes(id)) continue
        const srcFrame = live.find((f) => f.id === g.id) ?? frames.find((f) => f.id === g.id)
        if (!srcFrame) continue
        tempCopies.push(id)
        ephemeralFrames.add(id)
        /* the stand-in paints behind what it copies: the dragged frame and
           its group are what the eye follows */
        useStore.getState().upsertFrame({
          ...srcFrame,
          id,
          x: g.orig.x,
          y: g.orig.y,
          width: g.orig.width,
          height: g.orig.height,
          z: (srcFrame.z ?? srcFrame.createdAt) - 0.5,
        })
      }
    }
    const setAlt = (held: boolean) => {
      if (held) altSeen = true
      if (held === altHeld) return
      altHeld = held
      if (mode === 'move') setDuping(held)
      syncDupCopies()
    }
    const pageId = useStore.getState().activePageId
    let unsubscribe = () => {}
    /* Escape, a cancelled pointer or a page change puts the element back
       where it was: nothing is saved and nothing enters a frame */
    const cancel = () => {
      if (cancelled) return
      cancelled = true
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      unsubscribe()
      for (const g of group) {
        useStore.getState().patchFrameLocal(g.id, g.orig)
        if (imageAtPress) setImageDrag(null)
        /* peers followed the drag's broadcasts: they follow it back too */
        sendDrag(g.id, { id: g.id, ...g.orig })
      }
      /* nothing was ever written for the copies: the local stand-ins just go */
      removeTempCopies()
      setDragging(false)
      setShapeMoving(false)
      if (altHeld) setDuping(false)
      useStore.getState().setSnapGuides([])
      setDropTarget(null)
    }
    const onKey = (ev: KeyboardEvent) => {
      /* Ctrl pressed or let go mid-drag frees or snaps the frame at once, its
         guide going or coming back with it, as in Figma */
      const replays =
        ev.key === 'Control' || (mode === 'resize' && (ev.key === 'Meta' || ev.key === 'Alt' || ev.key === 'Shift'))
      if (replays && !ev.repeat && moved)
        onMove(replayWithKeys({ pointerId: e.pointerId, clientX: last.x, clientY: last.y }, ev))
      /* ⌥ resizes from the centre: its release is heard here, not by the menu bar */
      if (mode === 'resize' && ev.key === 'Alt') ev.preventDefault()
      if (mode !== 'move') return
      if (ev.key === 'Escape') cancel()
      if (ev.key === 'Alt') {
        /* a release heard for itself: without this the menu bar takes it */
        ev.preventDefault()
        setAlt(ev.type === 'keydown')
      }
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    /* every move can leave stand-ins: a cancelled pointer or a page change
       ends any of them, not only a standalone element's */
    if (mode === 'move') {
      window.addEventListener('pointercancel', cancel)
      unsubscribe = useStore.subscribe((state) => {
        if (state.activePageId !== pageId || state.canvas?.id !== frame.canvasId) cancel()
      })
    }

    function onMove(ev: PointerEvent) {
      if (ev.pointerId !== e.pointerId) return
      /* a second finger turns the gesture into a pinch: the frame stays put */
      if (gesture.pinching) {
        const cur = useStore.getState().canvas?.frames.find((x) => x.id === frame.id)
        base = { x: ev.clientX, y: ev.clientY, rect: cur ? { ...cur } : base.rect }
        return
      }
      if (Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) > 4) moved = true
      if (standaloneMove && moved) setShapeMoving(true)
      last = { x: ev.clientX, y: ev.clientY }
      if (mode === 'move') {
        setAlt(ev.altKey)
        syncDupCopies()
      }
      const zoom = useStore.getState().viewport.zoom
      const dx = (ev.clientX - base.x) / zoom
      const dy = (ev.clientY - base.y) / zoom
      const from = base.rect
      /* a turned frame's grips pull along its own axes: the travel is turned
         back by its rotation, and the far corner stays where it was */
      const turn = mode === 'resize' ? (frame.rotation ?? 0) : 0
      const pull = rotateVector({ x: dx, y: dy }, -turn)
      /* ⌥ resizes from the centre, as in Figma; a turned frame turns about
         its centre, so that one needs no re-anchoring */
      /* a pasted image keeps its proportions unless squished or cropped */
      const keepRatio = ev.shiftKey || (!!imageAtPress && keepsRatio(imageResizeMode(ev)))
      const resized =
        mode === 'resize'
          ? resizeFrameRect(handle, from, { dx: pull.x, dy: pull.y }, { keepRatio, fromCenter: ev.altKey })
          : null
      const raw =
        mode === 'move' || !resized
          ? { ...from, x: Math.round(from.x + dx), y: Math.round(from.y + dy) }
          : ev.altKey
            ? resized
            : keepAnchorTurned(handle, from, resized, turn)
      /* edges pull onto neighbouring frames' edges/centers and the page's
         ruler guides; Ctrl (on a Mac too, as in Figma) held mid-drag drags
         free — ⌥ is the duplicate chord on a move now, so the bypass
         is no longer its — and a resize still answers to ⌥ as well. Frames
         riding along in the group are not neighbours, and neither is a
         hidden frame — there is nothing on the stage to line up with. */
      const others = currentPageCanvas()?.frames.filter((f) => !f.hidden && !groupIds.has(f.id)) ?? []
      /* a turned frame's edges lie along nothing: no snapping while resizing it */
      const free = (mode === 'move' ? snapBypassHeld(ev) : ev.altKey || (!imageAtPress && snapBypassHeld(ev))) || !!turn
      let snapped = free ? { ...raw, guides: [] } : snapFrame(mode, raw, others, zoom, visibleGuides(), handle)
      /* with Shift the ratio wins: the snapped axis leads, the other follows */
      if (mode === 'resize' && keepRatio && !free) snapped = keepRatioAfterSnap(handle, from, raw, snapped)
      /* the guides and every frame of the group change in one store update: each one
         has every subscriber on the canvas check again */
      if (mode === 'move') {
        /* the snapped delta of the dragged frame moves the whole group */
        const sdx = snapped.x - orig.x
        const sdy = snapped.y - orig.y
        const patches = Object.fromEntries(group.map((g) => [g.id, { x: g.orig.x + sdx, y: g.orig.y + sdy }]))
        useStore.getState().patchFramesLocal(patches, snapped.guides)
      } else {
        const { x, y, width, height } = snapped
        if (imageAtPress && imageSrc) {
          const fit = imageResizeMode(ev)
          if (fit === 'squish') squishFrom ??= pictureBox(imageAtPress, orig, sizeOf())
          const box = resizedImage(imageAtPress, orig, { x, y, width, height }, fit, {
            rotation: frame.rotation ?? 0,
            squishFrom,
          })
          imageNow = box
          /* the stand-in's box is in percentages of the frame, so both land in
             one render: the store renders its change at once and this state's
             a render later, which drew a crop against the old size, a jitter */
          flushSync(() => {
            setImageDrag({ src: imageSrc, box, style: imageStyle })
            useStore.getState().patchFramesLocal({ [frame.id]: { x, y, width, height } }, snapped.guides)
          })
        } else useStore.getState().patchFramesLocal({ [frame.id]: { x, y, width, height } }, snapped.guides)
      }
      const live = useStore.getState().canvas?.frames ?? []
      for (const g of group) {
        const f = live.find((x) => x.id === g.id)
        if (f) sendDrag(f.id, { id: f.id, x: f.x, y: f.y, width: f.width, height: f.height })
      }
      if (standaloneMove && moved) {
        const next = drawingDropFrame(toWorld(ev.clientX, ev.clientY), frame.id)
        if (next?.id !== target?.id) {
          target = next
          setDropTarget(next && world ? { frame: next, world } : null)
        }
      }
    }
    function onUp() {
      if (cancelled) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      unsubscribe()
      setDropTarget(null)
      setDragging(false)
      setShapeMoving(false)
      if (altHeld) setDuping(false)
      useStore.getState().setSnapGuides([])
      if (altSeen) swallowAltKeyupOnce()
      const live = useStore.getState().canvas?.frames ?? []
      /* a standalone element let go over a frame goes into that frame, as a
         drawing dragged there does; its own position is not saved, the
         transfer takes it from where it is now */
      if (standaloneMove && moved) {
        const into = drawingDropFrame(toWorld(last.x, last.y), frame.id)
        const current = live.find((x) => x.id === frame.id)
        if (into && current && !altHeld) {
          const box = { x: current.x, y: current.y, width: current.width, height: current.height }
          /* written into the frame's document, so carried through its turn */
          const rect = turnedDropRect(box, box, current, into)
          /* the transfer starts from where the element was before the drag,
             so undo puts it back there rather than where it was let go */
          useStore.getState().patchFrameLocal(frame.id, orig)
          const pressed = { ...current, ...orig }
          /* a drawn shape's transform-aware geometry comes from its document,
             so it keeps its rotation and scale inside the frame; a lifted
             element has none and is placed by its box */
          void requestFrame(frame.id, 'doop:drawing-hit', {
            /* probed at its centre: a rotated shape leaves its corners empty */
            x: current.width / 2,
            y: current.height / 2,
            standalone: true,
          })
            .then((reply) => {
              const hit = reply?.hit ?? undefined
              return moveDrawing(pressed, undefined, rect, into.id, hit)
            })
            .catch((err: unknown) => {
              useStore.getState().patchFrameLocal(frame.id, orig)
              useStore.getState().pushNotice(err instanceof Error ? err.message : translate('stage.moveElementFailed'))
            })
          closePopovers()
          return
        }
      }
      /* ⌥ held at release: the drag was a duplicate. At once, each original
         goes back to its origin and its stand-in takes the place the drag
         ended at — identical boxes trading places, so nothing blinks, and
         the original is never written to again by this gesture. The copies
         are created there as one undo step, each replacing its stand-in */
      if (mode === 'move' && altHeld && moved) {
        const store = useStore.getState()
        const front = frontOf(live)
        const dropping = group.flatMap((g) => {
          const cur = live.find((x) => x.id === g.id)
          const srcFrame = frames.find((f) => f.id === g.id)
          if (!cur || !srcFrame) return []
          const rect = { x: cur.x, y: cur.y, width: cur.width, height: cur.height }
          const temp = `dup-${dupTag}-${g.id}`
          if (!tempCopies.includes(temp)) {
            tempCopies.push(temp)
            ephemeralFrames.add(temp)
          }
          store.upsertFrame({ ...cur, id: temp, ...rect, z: front })
          store.patchFrameLocal(g.id, g.orig)
          sendDrag(g.id, { id: g.id, ...g.orig })
          return [{ g, rect, srcFrame, temp }]
        })
        tempCopies.splice(0)
        /* a newer selection or page leaves the user where they went */
        const pageAtRelease = store.activePageId
        const selectionAtRelease = store.selectedIds
        const dropTemp = (id: string) => {
          ephemeralFrames.delete(id)
          useStore.getState().removeFrame(id)
        }
        /* tracked whole, through the history entry: an undo pressed while
           the copies are still on their way waits for them, then undoes them */
        trackSave(
          Promise.allSettled(
            dropping.map(({ rect, srcFrame }) => {
              const canvas = useStore.getState().canvas
              const sourcePage = canvas ? framePageId(canvas, srcFrame) : srcFrame.pageId
              return api.createFrame(
                srcFrame.canvasId,
                {
                  name: srcFrame.name,
                  html: srcFrame.html,
                  ...(srcFrame.rotation ? { rotation: srcFrame.rotation } : {}),
                  ...rect,
                },
                /* an Alt-drag copy: the new frame's page inherits the authors of the page it was copied from */
                sourcePage ? [{ canvasId: srcFrame.canvasId, pageId: sourcePage }] : undefined,
              )
            }),
          ).then((results) => {
            const now = useStore.getState()
            const created: Frame[] = []
            const fallbacks: { frameId: string; before: typeof orig; after: typeof orig }[] = []
            results.forEach((result, i) => {
              const d = dropping[i]!
              if (result.status === 'fulfilled') {
                if (now.canvas?.id === d.srcFrame.canvasId) {
                  created.push(result.value)
                  /* the new frame first, then its stand-in out: one repaint */
                  now.upsertFrame(result.value)
                }
                dropTemp(d.temp)
              } else {
                /* a copy that failed leaves the gesture a plain move for its
                   frame, unless the original changed or disappeared while the
                   create was in flight */
                console.error(result.reason)
                dropTemp(d.temp)
                if (now.canvas?.id !== d.srcFrame.canvasId) return
                const current = now.canvas.frames.find((f) => f.id === d.g.id)
                const untouched =
                  !!current &&
                  !current.locked &&
                  !current.hidden &&
                  current.x === d.g.orig.x &&
                  current.y === d.g.orig.y &&
                  current.width === d.g.orig.width &&
                  current.height === d.g.orig.height &&
                  current.rotation === d.srcFrame.rotation &&
                  current.updatedAt === d.srcFrame.updatedAt
                if (!untouched) return
                now.patchFrameLocal(d.g.id, d.rect)
                sendDrag(d.g.id, { id: d.g.id, ...d.rect })
                trackSave(api.updateFrame(d.g.id, d.rect).catch(console.error))
                fallbacks.push({ frameId: d.g.id, before: d.g.orig, after: d.rect })
              }
            })
            if (created.length) {
              posthog.capture('frame_duplicated', { via: 'drag' })
              recordCreates(created)
              const after = useStore.getState()
              const sameSelection =
                after.selectedIds.length === selectionAtRelease.length &&
                after.selectedIds.every((id, i) => id === selectionAtRelease[i])
              if (after.activePageId === pageAtRelease && sameSelection) after.selectMany(created.map((f) => f.id))
            }
            const [only, ...more] = fallbacks
            if (only && !more.length) recordUpdate(only.frameId, only.before, only.after)
            else if (more.length) recordUpdates(fallbacks)
          }),
        )
        closeElementPopovers()
        return
      }
      /* ⌥ off at release: the copies were never real, and the stand-ins go */
      removeTempCopies()
      /* the resized image's markup lands now, once */
      if (imageNow && imageSrc) {
        const html = imageHtml(origHtml, imageNow)
        if (html !== origHtml) {
          useStore.getState().patchFrameLocal(frame.id, { html })
          setImageDrag({ src: imageSrc, box: imageNow, style: imageStyle, until: html })
        } else setImageDrag(null)
      }
      const updates: {
        frameId: string
        before: typeof orig & { html?: string }
        after: typeof orig & { html?: string }
      }[] = []
      const canvas = useStore.getState().canvas
      const raised = new Map(
        canvas && mode === 'move' && moved
          ? shapesOverMounts(
              canvas,
              live.filter((f) => group.some((g) => g.id === f.id)),
            ).map((w) => [w.id, w.z])
          : [],
      )
      /* a click leaves every frame where it was: nothing to save, and no
         update for the room to announce. A drag under the click threshold
         still changed the frame on every move, so what counts is the rect */
      for (const g of group) {
        const f = live.find((x) => x.id === g.id)
        if (!f) continue
        const rect = { x: f.x, y: f.y, width: f.width, height: f.height }
        /* a cropped or squished image saves its markup with its box, one step */
        const html = useStore.getState().canvas?.frames.find((x) => x.id === f.id)?.html ?? f.html
        const reshaped = !!imageAtPress && f.id === frame.id && html !== origHtml
        if (
          !reshaped &&
          rect.x === g.orig.x &&
          rect.y === g.orig.y &&
          rect.width === g.orig.width &&
          rect.height === g.orig.height
        )
          continue
        const z = raised.get(f.id)
        if (z !== undefined) useStore.getState().patchFrameLocal(f.id, { z })
        const after = { ...rect, ...(reshaped && { html }), ...(z !== undefined && { z }) }
        const before = { ...g.orig, ...(reshaped && { html: origHtml }), ...(z !== undefined && { z: stackOf(f) }) }
        trackSave(api.updateFrame(f.id, after).catch(console.error))
        updates.push({ frameId: f.id, before, after })
      }
      const [only, ...more] = updates
      if (only && !more.length) recordUpdate(only.frameId, only.before, only.after)
      else if (more.length) recordUpdates(updates)
      /* a click (no drag) on the frame surface targets the element under
         the cursor: probe it and pick it */
      if (!moved && probeOnClick) probeAt(off.x, off.y, togglesElement ? 'toggle' : 'pick')
      /* a moved frame carries its picked element along, so the pick (and
         the panel showing it) stays; a press on a layer that cannot move
         lands here too, and must not close the panel it was meant for. A
         resize reflows the document under the outline, so it lets go. */
      else if (moved && mode === 'move') closeElementPopovers()
      else if (moved) closePopovers()
      /* a click (no drag) on the frame name opens the details panel, unless
         the person closed it; a phone has no rail to reopen it from, so there
         the name is the way back and opens the slot again */
      if (!moved && panelOnClick) {
        const s = useStore.getState()
        if (window.matchMedia(MOBILE_QUERY).matches) s.openInspector()
        else s.showInspector()
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return { move: onMove, up: onUp }
  }

  /** A press on a rotate zone outside a corner: the frame turns about its
   *  centre with the pointer, Shift snapping to 15°, and the turn is saved
   *  once on release as one undo step. Esc puts the frame back. */
  function startRotate(e: React.PointerEvent<HTMLDivElement>) {
    const s = useStore.getState()
    const action = resolvePointerAction({
      tool: s.tool,
      target: 'frame',
      button: e.button,
      pointerType: e.pointerType,
      spaceHeld: s.panMode,
    })
    if (action !== 'frame-drag' || frame.locked || !canEditOpenCanvas(s)) return
    e.stopPropagation()
    e.preventDefault()
    if (!s.selectedIds.includes(frame.id)) select(frame.id)
    const surface = surfaceRef.current
    if (!surface) return
    /* the rotation's centre is the frame's centre, which the turned box's
       bounds share whatever the rotation */
    const box = surface.getBoundingClientRect()
    const center = { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    const startRotation = frame.rotation ?? 0
    const startAngle = pointerAngle(center, { x: e.clientX, y: e.clientY })
    setDragging(true)
    clearHover()
    let cancelled = false
    const pageId = s.activePageId
    const framePage = s.canvas ? framePageId(s.canvas, frame) : undefined
    let unsubscribe = () => {}
    const stop = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', onKey, true)
      unsubscribe()
      setDragging(false)
    }
    const cancel = () => {
      if (cancelled) return
      cancelled = true
      stop()
      useStore.getState().patchFrameLocal(frame.id, { rotation: startRotation })
      sendDrag(frame.id, {
        id: frame.id,
        x: frame.x,
        y: frame.y,
        width: frame.width,
        height: frame.height,
        rotation: startRotation,
      })
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') cancel()
    }
    function onMove(ev: PointerEvent) {
      if (ev.pointerId !== e.pointerId) return
      const angle = pointerAngle(center, { x: ev.clientX, y: ev.clientY })
      const rotation = rotatedBy(startRotation, startAngle, angle, { snap: ev.shiftKey })
      useStore.getState().patchFrameLocal(frame.id, { rotation })
      const f = useStore.getState().canvas?.frames.find((x) => x.id === frame.id)
      if (f) sendDrag(f.id, { id: f.id, x: f.x, y: f.y, width: f.width, height: f.height, rotation })
    }
    function onUp() {
      if (cancelled) return
      stop()
      const live = useStore.getState().canvas?.frames.find((x) => x.id === frame.id)
      /* a frame gone from the store (deleted by a peer) has nothing to save */
      if (!live) return
      const rotation = live.rotation ?? 0
      /* a click leaves the frame as it was: nothing to save */
      if (rotation === startRotation) return
      if (!ephemeralFrames.has(frame.id)) trackSave(api.updateFrame(frame.id, { rotation }).catch(console.error))
      recordUpdate(frame.id, { rotation: startRotation }, { rotation }, true)
      closePopovers()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', onKey, true)
    /* leaving the page or the canvas, or the frame going (deleted, or moved
       to another page by a peer), ends the turn unsaved: a release later
       must not write to a frame no longer in view */
    unsubscribe = useStore.subscribe((state) => {
      const live = state.canvas?.frames.find((f) => f.id === frame.id)
      if (
        state.activePageId !== pageId ||
        state.canvas?.id !== frame.canvasId ||
        !live ||
        framePageId(state.canvas, live) !== framePage
      )
        cancel()
    })
  }

  const html = useThrottledValue(frame.html, 150)
  /* the store holds the frame's source: the canvas's component stylesheets and token
     values are composed in here, so they follow the store with no frame update */
  const { html: composed, shared } = useComposedFrame(html, { partial: !!stream })
  const remoteEditor = editors[0]

  /* The iframe loads a bootstrap once; HTML is posted in and DOM-morphed in
     place, so updates never white-flash the frame with a full reload. */
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const localHtml = useRef<string | null>(null)
  /* what the canvas supplied to the document the runtime shows (`shared` of its last post) */
  const shownShared = useRef<string | null>(null)
  // A posted document is not ready for hit testing until the iframe has
  // acknowledged it. Inline edits already live there and set this on save.
  const htmlRequest = useRef(0)
  const [runtimeDocument, setRuntimeDocument] = useState<{ html: string; request: number } | null>(null)
  /* the markup the document last showed, superseded posts included */
  const [shownHtml, setShownHtml] = useState<string | null>(null)
  /* the dragged image's stand-in: while dragging, then until the document
     shows the markup the release wrote; markup no release wrote (a refused
     save, a peer's edit) ends it */
  const imageShown =
    imageDrag && (!imageDrag.until || (frame.html === imageDrag.until && shownHtml !== imageDrag.until))
      ? imageDrag
      : null
  /* where the last right-click landed, in screen coordinates: Paste drops the
     frame there, and the menu's own box is not that point once Radix has
     flipped or shifted it away from a viewport edge */
  const menuAt = useRef({ x: 0, y: 0 })
  const [runtimeReady, setRuntimeReady] = useState(false)
  /* the margin the iframe reaches past a standalone shape's box, so a stroke
     spills past it as in Figma (the runtime asks, see `bleed` there) */
  const [bleed, setBleed] = useState(0)
  /* Private to the bootstrap runtime, established before the first design renders. */
  const runtimePort = useRef<MessagePort | null>(null)
  /* saves a document the runtime serialized after an edit (set below) */
  const saveEditedRef = useRef<(html: string, discrete: boolean, edit: number | null) => void>(() => {})
  /* the saved source of the runtime's last edit when the save changed it (a
     hosted font's link added), and which edit it was built from: sent back
     in, the runtime takes it only if it has made no edit since */
  const savedEdit = useRef<{ html: string; edit: number } | null>(null)
  /* a frame that lost its iframe is not ready: the next one starts from the bootstrap */
  const [wasKept, setWasKept] = useState(keepIframe)
  if (keepIframe !== wasKept) {
    setWasKept(keepIframe)
    if (!keepIframe) {
      setRuntimeReady(false)
      setRuntimeDocument(null)
      setBleed(0)
    }
  }
  useEffect(() => {
    if (keepIframe) return
    localHtml.current = null
    savedEdit.current = null
    /* the runtime port belonged to the removed document; the next one is offered a fresh port */
    runtimePort.current?.close()
    runtimePort.current = null
  }, [keepIframe])
  /* the frame's box, which a relayed wheel's point is mapped through */
  const wheelFrame = {
    width: frame.width,
    height: frame.height,
    rotation: frame.rotation ?? 0,
    /* a document taking the world's zoom k as pixel density measures the
       wheel in its own px, k times smaller than the stage's */
    density: FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY ? layoutZoom : 1,
  }
  const wheelFrameRef = useRef(wheelFrame)
  // oxlint-disable-next-line react/refs -- the latest box, for the wheel listener attached once
  wheelFrameRef.current = wheelFrame
  useEffect(() => {
    /* a key pressed while the focus sits in this frame's document: replay
       it on the iframe, where it bubbles to the canvas shortcuts as if the
       page had the focus. Keys arrive over a private port handed to the
       runtime before any design script runs, so a script in the frame
       cannot forge one; a frame without the focus is not heard anyway, and
       the keys that remove things (⌫, Delete) never travel */
    function onRuntimeMessage(ev: MessageEvent) {
      const iframe = iframeRef.current
      if (!iframe?.contentWindow) return
      /* only the runtime holds the other end of the port */
      const relay = ev.data as RuntimePortMessage | undefined
      /* Inspector edits arrive while the panel holds focus. Only keys need
         the iframe to be focused. */
      if (relay?.event === 'edited') {
        if (typeof relay.html === 'string')
          saveEditedRef.current(relay.html, relay.discrete === true, typeof relay.edit === 'number' ? relay.edit : null)
        return
      }
      if (relay?.event === 'settled') {
        if (typeof relay.reqId === 'number') finishFrameSettle(iframe.contentWindow, relay.reqId)
        return
      }
      /* replayed on the iframe, the wheel bubbles to the stage, which zooms or pans
         as it does over the shield */
      if (relay?.event === 'wheel') {
        const { x, y, deltaY } = relay
        if (typeof x !== 'number' || typeof y !== 'number' || typeof deltaY !== 'number') return
        /* the iframe's box shares the frame's centre whatever its bleed or
           turn: the point is taken from the centre, turned with the frame */
        const box = iframe.getBoundingClientRect()
        const { width, height, rotation, density } = wheelFrameRef.current
        const zoom = useStore.getState().viewport.zoom
        const offset = rotateVector({ x: (x - width / 2) * zoom, y: (y - height / 2) * zoom }, rotation)
        iframe.dispatchEvent(
          new WheelEvent('wheel', {
            deltaX: (typeof relay.deltaX === 'number' ? relay.deltaX : 0) * density,
            deltaY: deltaY * density,
            ctrlKey: relay.ctrlKey === true,
            metaKey: relay.metaKey === true,
            shiftKey: relay.shiftKey === true,
            clientX: box.left + box.width / 2 + offset.x,
            clientY: box.top + box.height / 2 + offset.y,
            bubbles: true,
            cancelable: true,
          }),
        )
        return
      }
      if (document.activeElement !== iframe || !document.hasFocus()) return
      if (!relay || (relay.event !== 'keydown' && relay.event !== 'keyup')) return
      if (typeof relay.key !== 'string' || typeof relay.code !== 'string') return
      const { event, key, code } = relay
      if (key === 'Backspace' || key === 'Delete') return
      iframe.dispatchEvent(
        new KeyboardEvent(event, {
          key,
          code,
          ctrlKey: relay.ctrlKey === true,
          metaKey: relay.metaKey === true,
          shiftKey: relay.shiftKey === true,
          altKey: relay.altKey === true,
          repeat: relay.repeat === true,
          bubbles: true,
          cancelable: true,
        }),
      )
    }
    const frameWindow = () => iframeRef.current?.contentWindow
    const unsubscribe = onFrameMessage(frameWindow, (message) => {
      const win = frameWindow()
      if (message.type === 'doop:frame-ready' && win) {
        /* a fresh document wears no canvas cursor yet: forget what the last
           one was sent, and send it once the first render has settled (the
           effect below sends it too on the first boot; the second is a no-op) */
        sentCursor.current = null
        /* and counts its edits from zero again: a save built from the last
           document's edit is no longer behind anything here */
        savedEdit.current = null
        window.requestAnimationFrame(() => syncCursorRef.current())
        /* once per document: the ready signal arrives before the design's
           HTML, so only the runtime can be listening for the port */
        if (!runtimePort.current) {
          const channel = new MessageChannel()
          channel.port1.onmessage = onRuntimeMessage
          runtimePort.current = channel.port1
          postToFrame(win, { type: 'doop:runtime-port' }, [channel.port2])
        }
        setRuntimeReady(true)
      }
      if (message.type === 'doop:assets-request' && win) {
        /* the runtime cannot load this instance's assets itself behind an access proxy: this page fetches them (CHE-13222) */
        void serveAssetRequest(win, message.urls)
      }
      if (message.type === 'doop:bleed-want') {
        /* the document's own number, kept to what an iframe can grow by */
        const px = Number(message.px)
        setBleed(Number.isFinite(px) ? Math.min(1024, Math.max(0, px)) : 0)
      }
      /* the frame posts absolute time; convert with this document's origin (CHE-6942 C1) */
      if (message.type === 'doop:paint') {
        performance.mark('doop:paint', {
          startTime: message.time - performance.timeOrigin,
          detail: { frameId: frame.id, name: message.name },
        })
      }
    })
    return () => {
      unsubscribe()
      runtimePort.current?.close()
      runtimePort.current = null
    }
  }, [frame.id])
  /* the runtime insets its body by the margin once the iframe has grown by it */
  useLayoutEffect(() => {
    if (runtimeReady) postToFrame(iframeRef.current?.contentWindow, { type: 'doop:bleed', px: bleed })
  }, [runtimeReady, bleed])
  /* once the runtime answers, the element panel may talk to this document */
  useEffect(() => {
    const win = iframeRef.current?.contentWindow
    if (!runtimeReady || !win) return
    registerFrameWindow(frame.id, win)
    return () => unregisterFrameWindow(frame.id, win)
  }, [runtimeReady, frame.id])
  useEffect(() => {
    if (!runtimeReady || editing || suspendPost || html !== frame.html) return
    /* This render is behind the frame: effects run in a later task than their render, and
       the runtime's next edit can be saved in between. `localHtml` is that newer edit's by
       now, so the check below would take this document for someone else's and post it,
       putting the older document back over the edit in the runtime (and a later edit, made
       on that, would save without it). The render that follows has the frame as it is. */
    const live = useStore.getState().canvas?.frames.find((f) => f.id === frame.id)
    if (live && live.html !== frame.html) return
    /* the runtime made this document itself (an edit), and the canvas's styles in it are current */
    if (html === localHtml.current && shared === shownShared.current) return
    const basis = savedEdit.current?.html === html ? savedEdit.current.edit : undefined
    savedEdit.current = null
    localHtml.current = null
    shownShared.current = shared
    const request = ++htmlRequest.current
    noteFrameDocument(frame.id, null)
    let cancelled = false
    void requestFrame(frame.id, 'doop:html', { html: composed, basis }).then((reply) => {
      if (reply) performance.mark('doop:html-result', { detail: { frameId: frame.id } })
      /* outdated: the runtime has edited since; that edit's save comes back instead */
      if (!reply || reply.outdated) return
      /* the runtime shows documents in the order they were posted: a crop
         being dragged follows each one, even one a newer post overtakes */
      setShownHtml(html)
      if (request !== htmlRequest.current) return
      /* the runtime shows it whether or not this effect is still current */
      noteFrameDocument(frame.id, html)
      if (!cancelled) setRuntimeDocument({ html, request })
    })
    return () => {
      cancelled = true
    }
  }, [runtimeReady, html, composed, shared, frame.html, frame.id, editing, suspendPost])

  /* ---- element comments ---- */
  const frameComments = useStore((s) => s.comments).filter((c) => c.frameId === frame.id)
  /* only thread roots get a pin; replies live inside the root's popover */
  const comments = frameComments.filter((c) => !c.parentId && !c.resolvedAt)
  /* ⇧C hides the pins (an open thread stays); the Comment tool shows them */
  const commentsOn = useStore((s) => s.viewOptions.comments)
  const pinsShown = commentsOn || tool === 'comment' || tool === 'arrow'
  /* a pin being dragged stays mounted: its release listeners live on it */
  const draggedPin = useStore((s) => s.commentDrag?.id)
  const [probe, setProbeState] = useState<ProbeHit | null>(null)
  /* the last probe set and the store's pick at the time: a probe is only
     written back into the store (see below) while it is still the last one set
     and that pick still stands */
  const probedOver = useRef<{ probe: string | null; pick: { frameId: string; selector: string } | null }>({
    probe: null,
    pick: null,
  })
  /** Show `hit` as this frame's probe. Only from an event or a reply, never
   *  during render: it notes the store's pick it was set over. */
  function setProbe(hit: ProbeHit | null) {
    probedOver.current = { probe: hit?.selector ?? null, pick: useStore.getState().selectedElement }
    setProbeState(hit)
  }
  /* an annotation composer set aside while a thread is open: its text and its shape come back
     together when that thread closes, and go only on a post or an explicit discard */
  const [parkedDraft, setParkedDraft] = useState<{ probe: ProbeHit; text: string } | null>(null)
  /* the composer's text as typed, for parking it */
  const composeText = useRef('')
  const draftSeq = useRef(0)
  /* the anchor the composer is on now, for a post that lands after the user moved on */
  const liveAnchor = useRef<ProbeHit | null>(null)
  /* the thread whose pin the pointer is over: its drawn callout lights up */
  const [hoverCallout, setHoverCallout] = useState<string | null>(null)
  const canComment = useStore(canCommentOpenCanvas)
  useEffect(() => {
    // The request also distinguishes a return to previously rendered HTML
    // while a newer document is still being delivered.
    if (
      !menuProbe ||
      runtimeDocument?.html !== menuProbe.html ||
      runtimeDocument.request !== htmlRequest.current ||
      frame.html !== menuProbe.html
    )
      return
    let cancelled = false
    /* a multi-pick goes along: a right-click inside one of its layers is that
       layer's, so the pick is kept. A single pick is not: the menu targets the
       layer under the pointer, a cell inside a picked row included */
    const now = useStore.getState()
    const picks = now.selectedElement?.frameId === frame.id ? pickedSelectors(now) : []
    const selected = picks.length > 1 ? picks : []
    void requestFrame(frame.id, 'doop:context-hit', { x: menuProbe.x, y: menuProbe.y, selected }).then((reply) => {
      const store = useStore.getState()
      const live = store.canvas?.frames.find((f) => f.id === frame.id)
      if (cancelled || menuProbe.request !== menuRequest.current || store.ctxMenu?.frameId !== frame.id) return
      const hit = live?.html === menuProbe.html ? (reply?.hit ?? null) : null
      setMenuTarget({
        selector: hit?.selector ?? null,
        html: menuProbe.html,
        ...(hit ? { hit: { snippet: hit.snippet, ...(hit.elementId ? { elementId: hit.elementId } : {}) } } : {}),
      })
      setMenuProbe(null)
      /* a right-click inside a multi-pick keeps the pick, the clicked layer
         its primary, so the menu's commands act on all of it */
      const picked = store.selectedElement?.frameId === frame.id ? pickedSelectors(store) : []
      const standalone = live ? standaloneSelector(live) : null
      const wasSelected = store.selectedIds.includes(frame.id)
      const others = wasSelected && store.selectedIds.length > 1
      /* a shape among several selected keeps them all, as its Layers row does */
      if (hit && standalone === hit.selector && others) {
        setProbe(hit)
        return
      }
      /* a shape on the canvas is its frame: the right-click selects it, so a
         stale frame selection is not what Move to page or Group act on, and a
         layer inside one (a group's) narrows the selection to its frame, so
         the menu acts on that layer alone */
      if (hit && standalone && (!wasSelected || others)) store.select(frame.id)
      if (hit && picked.length > 1 && picked.includes(hit.selector)) {
        store.pickElements(frame.id, [...picked.filter((s) => s !== hit.selector), hit.selector])
      } else if (hit) store.setSelectedElement({ frameId: frame.id, selector: hit.selector })
      else {
        /* nothing under the pointer: the pick goes, and its panel with it */
        store.pickElement(null)
      }
      /* set over the pick just made, which it shows */
      setProbe(hit ?? null)
    })
    return () => {
      cancelled = true
    }
  }, [menuProbe, runtimeDocument, frame.html, frame.id])
  /* element selected for text editing inside the iframe (edit mode only) */
  const [activeHit, setActiveHit] = useState<ProbeHit | null>(null)
  const [textFormat, setTextFormat] = useState<TextFormatState>({})
  const [composing, setComposing] = useState(false)
  /* the Comment tool over the frame's name: the whole frame is outlined,
     as an element under the pointer is */
  const [nameHovered, setNameHovered] = useState(false)
  const frameCommentHover = nameHovered && tool === 'comment'
  const [openThread, setOpenThread] = useState<string | null>(null)
  /* a selected frame, or one with a comment thread open, takes its parts out
     of its own stacking context so its chrome (selection, an open thread) can
     paint above every frame on the page; a frame in front never covers it */
  const lifted = selected || openThread !== null || cropEdit !== null
  /* lifted, the frame's parts take its place in the stack one by one, so its
     chrome can rise above the whole page. A turned frame cannot do that: its
     wrapper's transform is a stacking context of its own whatever its
     z-index, so it keeps its place, and the whole frame rises while a thread
     or crop editor is open, since nothing in front may cover it */
  const wrapperZ = !lifted
    ? stack
    : !frame.rotation
      ? undefined
      : openThread !== null || cropEdit !== null
        ? SELECTION_CHROME_Z
        : stack
  const [linkedThread, setLinkedThread] = useState<string | null>(deepLinkedThread)
  const [pinPos, setPinPos] = useState<Record<string, { x: number; y: number } | null>>({})
  const probeReq = useRef(0)
  const probeTimer = useRef<number | null>(null)
  /* what the pending probe is for: picking the element, (Comment tool) a
     composer opened straight away on the hit, or (⇧-click) adding the hit
     to the picked set or dropping it */
  const probeIntent = useRef<ProbeIntent>('pick')
  /* the design-space point the pending probe asks about */
  const probePoint = useRef({ x: 0, y: 0 })
  const activeSelRef = useRef<string | null>(null)

  /* ---- hover inspection (paper.design-style element outlines) ---- */
  const [hover, setHover] = useState<HoverHit | null>(null)
  const hoverReq = useRef(0)
  const hoverKey = useRef<string | null>(null)

  const hoverLast = useRef(0)
  const mountHoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (mountHoverTimer.current) clearTimeout(mountHoverTimer.current)
    },
    [],
  )
  /* whether a text edit can open here (`canEdit` below), for the Text tool's hover */
  const canEditRef = useRef(false)
  /* where the pointer last was over this frame, in design px, while it is
     still over it: the document under it can change without it moving */
  const hoverAt = useRef<{ x: number; y: number } | null>(null)
  function resolveMountHit(at: { x: number; y: number }): {
    hit: ProbeHit
    nodeId: string
    node: NonNullable<ReturnType<typeof useStore.getState>['mountFrames'][string]>['nodes'][number]
  } | null {
    const nodes = useStore.getState().mountFrames[frame.id]?.nodes
    if (!nodes?.length) return null
    const mountPoint = { x: at.x / mountFit, y: at.y / mountFit }
    let best: { node: (typeof nodes)[number]; area: number; depth: number } | null = null
    const walk = (list: typeof nodes, depth: number) => {
      for (const n of list) {
        const b = n.bounds
        if (
          b &&
          b.width > 0 &&
          b.height > 0 &&
          mountPoint.x >= b.x &&
          mountPoint.x <= b.x + b.width &&
          mountPoint.y >= b.y &&
          mountPoint.y <= b.y + b.height
        ) {
          const area = b.width * b.height
          if (!best || depth > best.depth || (depth === best.depth && area < best.area)) {
            best = { node: n, area, depth }
          }
        }
        if (n.children?.length) walk(n.children, depth + 1)
      }
    }
    walk(nodes, 0)
    if (!best) return null
    const { node } = best as { node: (typeof nodes)[number]; area: number; depth: number }
    return {
      nodeId: node.id,
      node,
      hit: {
        selector: mountSelector(node.id),
        tag: node.name || node.kind || 'Layer',
        text: '',
        snippet: node.sourceRef || node.name,
        rect: scaleMountBounds(node.bounds, mountFit),
        point: at,
        sizable: false,
      },
    }
  }

  function resolveExternalRendererHit(at: { x: number; y: number }): ProbeHit | null {
    if (!externalFrame) return null
    const ref = resolveSourceAtDisplayPoint(
      at.x,
      at.y,
      frame.width,
      frame.height,
      externalFrame.sourceRefs,
      externalFrame.imageWidthPx,
      externalFrame.imageHeightPx,
    )
    if (!ref) return null
    return {
      selector: externalRendererSelectorForNode(ref.nodeId),
      tag: ref.composable,
      text: '',
      snippet: formatSourceRef(ref),
      rect: sourceRefDisplayRect(ref, frame.width, frame.height),
      point: at,
      sizable: false,
      sourceRef: ref,
    }
  }

  function sendHover(x: number, y: number, force = false) {
    hoverAt.current = { x, y }
    if (mountUrl) {
      /* the mount answers with `mount:hover`; the Interact mode hands the pointer to the page */
      const at = mountInteract ? null : frameHitPoint(x, y, frame.width, frame.height)
      // oxlint-disable-next-line react/purity -- sendHover runs from pointer handlers and effects, never during render
      const now = Date.now()
      if (!at) return
      if (!force && now - hoverLast.current < 30) {
        if (!mountHoverTimer.current)
          mountHoverTimer.current = setTimeout(
            () => {
              mountHoverTimer.current = null
              const point = hoverAt.current
              const latest = point && frameHitPoint(point.x, point.y, frame.width, frame.height)
              const st = useStore.getState()
              if (!latest || (st.tool === 'hand' && !st.panMode)) return
              hoverLast.current = Date.now()
              sendToMount(frame.id, {
                type: 'host:hitTest',
                x: latest.x / mountFit,
                y: latest.y / mountFit,
                mode: 'hover',
              })
            },
            30 - (now - hoverLast.current),
          )
        return
      }
      if (mountHoverTimer.current) clearTimeout(mountHoverTimer.current)
      mountHoverTimer.current = null
      hoverLast.current = now
      sendToMount(frame.id, { type: 'host:hitTest', x: at.x / mountFit, y: at.y / mountFit, mode: 'hover' })
      return
    }
    if (externalFrame) {
      const hit = resolveExternalRendererHit({ x, y })
      const key = hit?.selector ?? null
      if (key === hoverKey.current && !force) return
      hoverKey.current = key
      setHover(
        hit && hit.sourceRef ? { tag: formatSourceRef(hit.sourceRef), selector: hit.selector, rect: hit.rect } : null,
      )
      return
    }
    /* pointermove fires every frame — one probe per ~40ms is plenty */
    // oxlint-disable-next-line react/purity -- sendHover runs from pointer handlers and effects, never during render
    const now = Date.now()
    if (!force && now - hoverLast.current < 40) return
    hoverLast.current = now
    const request = ++hoverReq.current
    hoverAsked.current = { x, y }
    const win = iframeRef.current?.contentWindow
    if (!win) return
    /* the Text tool outlines only the text layers it would edit, and none
       where a text edit cannot open */
    const text = useStore.getState().tool === 'text'
    if (text && !canEditRef.current) return clearHover()
    void askFrameWindow(win, 'doop:hover', { x, y, selected: pickedHere(), text }).then((reply) => {
      /* a newer hover, or a clear, has asked since */
      if (!reply || request !== hoverReq.current) return
      const hit = reply.hit
      hoverAnswered.current = hoverAsked.current
      /* only re-render when the outlined element actually changes */
      const key = hit ? JSON.stringify([hit.selector, hit.rect, hit.href, hit.linkRect]) : null
      if (key !== hoverKey.current) {
        hoverKey.current = key
        setHover(hit)
      }
    })
  }

  function clearHover() {
    if (mountHoverTimer.current) clearTimeout(mountHoverTimer.current)
    mountHoverTimer.current = null
    hoverReq.current += 1 // drop any in-flight result
    hoverKey.current = null
    setHover(null)
    if (mountUrl && useStore.getState().mountFrames[frame.id]?.hoverId)
      useStore.getState().patchMountFrame(frame.id, { hoverId: null, hoverBounds: null })
  }

  /* the Text tool hovers text layers alone, every other tool any element:
     a tool switch under a still pointer asks again in the new tool's terms */
  const textTool = tool === 'text'
  /* the tools a text edit stays open under */
  const editsText = tool === 'select' || textTool
  useEffect(() => {
    const at = hoverAt.current
    clearHover()
    if (at && !editing && !frame.locked && runtimeReady && tool !== 'hand' && tool !== 'zoom')
      sendHover(at.x, at.y, true)
  }, [textTool]) // oxlint-disable-line react-hooks/exhaustive-deps

  function leaveHover() {
    hoverAt.current = null
    clearHover()
  }

  /* the document changed under a still pointer (⌫ took the hovered layer,
     a save landed): the outline drawn for the old document is stale, so ask
     again at the same point once the runtime shows the new one — the
     element now under the pointer is outlined, or nothing is */
  useEffect(() => {
    if (!runtimeDocument) return
    const at = hoverAt.current
    if (!at) return
    /* the old outline's key must match no answer, not even "nothing here",
       so the reply always redraws */
    hoverKey.current = 'stale'
    if (
      editing ||
      pathEdit ||
      cropEdit ||
      dragging ||
      elementMove.moving ||
      resizing ||
      frame.locked ||
      tool === 'hand' ||
      tool === 'zoom'
    ) {
      clearHover()
      return
    }
    sendHover(at.x, at.y, true)
  }, [runtimeDocument]) // oxlint-disable-line react-hooks/exhaustive-deps

  /* a Layers row under the pointer outlines its element here, the same as a
     hover over the frame: ask the runtime where the element is, and draw the
     answer (the `doop:locate` reply below) as the hover outline. A string
     selector keeps the selection identity-stable, so memo holds. */
  const layerHover = useStore((s) => (s.hoveredLayer?.frameId === frame.id ? s.hoveredLayer.selector : null))
  const [seenLayerHover, setSeenLayerHover] = useState(layerHover)
  if (seenLayerHover !== layerHover) {
    setSeenLayerHover(layerHover)
    if (externalFrame && layerHover) {
      const nodeId = parseExternalRendererNodeId(layerHover)
      const ref = nodeId ? externalFrame.sourceRefs.find((r) => r.nodeId === nodeId) : undefined
      setHover(
        ref
          ? {
              tag: formatSourceRef(ref),
              selector: externalRendererSelectorForNode(ref.nodeId),
              rect: sourceRefDisplayRect(ref, frame.width, frame.height),
            }
          : null,
      )
    } else if (!layerHover) {
      /* the row was left: its outline goes (the drawn layer outline already
         reset the canvas hover's dedup key, so the next pointer hover draws) */
      setHover(null)
    }
  }

  /* the composer's text when it opens: a draft brought back, or empty */
  const [composePrefill, setComposePrefill] = useState('')

  function cancelProbe() {
    probeReq.current += 1
    if (probeTimer.current) {
      window.clearTimeout(probeTimer.current)
      probeTimer.current = null
    }
  }

  /* the store learns whether this frame holds an unsent note, so a gesture on another frame
     brings it back instead of replacing it: typed text (a ref) is reported from onChange too */
  const publishHeld = useRef<() => void>(() => {})
  /* the draft set aside for an open thread, for a gesture that arrives while it is away */
  const parkedLive = useRef<typeof parkedDraft>(null)
  useEffect(() => {
    liveAnchor.current = composing ? (editing ? activeHit : probe) : null
    parkedLive.current = parkedDraft
    publishHeld.current()
  })
  useEffect(() => {
    publishHeld.current = () => {
      const held =
        (!!liveAnchor.current && composeText.current.trim() !== '') ||
        (!!parkedLive.current && parkedLive.current.text.trim() !== '')
      useStore.getState().setHeldDraft(frame.id, held)
    }
    return () => useStore.getState().setHeldDraft(frame.id, false)
  }, [frame.id])

  /* opening a thread sets an unsent annotation composer aside instead of dropping it */
  function parkDraft() {
    if (composing && probe?.annotation) setParkedDraft({ probe, text: composeText.current })
  }
  function resumeDraft() {
    if (!parkedDraft) return
    composeText.current = parkedDraft.text
    setProbe(parkedDraft.probe)
    setComposePrefill(parkedDraft.text)
    setComposing(true)
    setOpenThread(null)
    setParkedDraft(null)
  }

  /* everything hanging off the picked element except the pick itself */
  function closeElementPopovers() {
    cancelProbe()
    setParkedDraft(null)
    setComposing(false)
    setOpenThread(null)
  }

  function closePopovers() {
    closeElementPopovers()
    setProbe(null)
  }

  /* a layer click, a box or an arrow drawn on a mount frame: resolved
     against the layers the mount reports, then the composer opens anchored to
     it. The frame's HTML is never touched. */
  function beginMountAnnotation(gesture: AnnotationGesture) {
    if (!mountUrl || !canComment) return
    const nodes = scaleMountNodes(useStore.getState().mountFrames[frame.id]?.nodes ?? [], mountFit)
    const draft = resolveAnnotation(gesture, nodes, frame)
    const a = draft.annotation
    const sourceRef = draft.sourceRef
    closeElementPopovers()
    composeText.current = ''
    setProbe({
      selector: FRAME_COMMENT_SELECTOR,
      pinSelector: draft.selector,
      tag: draft.label || 'frame',
      text: '',
      snippet: draft.snippet,
      rect: { x: draft.point.x, y: draft.point.y, width: 0, height: 0 },
      point: draft.point,
      sizable: false,
      ...(sourceRef ? { sourceRef } : {}),
      ...(a ? { annotation: a } : {}),
      draftId: ++draftSeq.current,
    })
    setComposePrefill('')
    setComposing(true)
  }
  /* what asks this frame to open an annotation composer arrives through the store, not a render:
     a Rectangle drawn over it (CanvasDrawing), or C pressed with one of its layers selected */
  const beginAnnotation = useRef(beginMountAnnotation)
  /* an unsent note is the designer's until posted or discarded: a new gesture neither clears nor
     replaces it, including one set aside while a thread is open (it returns when that closes). */
  const beginGuarded = useRef<(gesture: AnnotationGesture) => void>(() => {})
  useEffect(() => {
    beginAnnotation.current = beginMountAnnotation
    beginGuarded.current = (gesture) => {
      if (useStore.getState().refocusHeldDraft(frame.id)) return
      if (liveAnchor.current && composeText.current.trim() !== '') return
      if (!liveAnchor.current && parkedLive.current && parkedLive.current.text.trim() !== '') return
      beginAnnotation.current(gesture)
    }
  })
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        const request = s.mountAnnotationRequest
        if (request && request !== prev.mountAnnotationRequest && request.frameId === frame.id) {
          s.requestMountAnnotation(null)
          beginGuarded.current(request.gesture)
          return
        }
        if (s.tool !== 'comment' || prev.tool === 'comment' || !s.selectedIds.includes(frame.id)) return
        const node = s.mountFrames[frame.id]?.selectedNode
        if (node)
          beginGuarded.current({
            kind: 'layer',
            at: { x: node.bounds.x * mountFit, y: node.bounds.y * mountFit },
            nodeId: node.id,
          })
      }),
    [frame.id, mountFit],
  )

  function commentOnFrame() {
    closeElementPopovers()
    /* a frame smaller than the inset keeps the pin on itself, at its middle */
    setProbe(
      frameCommentHit(
        Math.min(FRAME_NAME_COMMENT_AT, frame.width / 2),
        Math.min(FRAME_NAME_COMMENT_AT, frame.height / 2),
      ),
    )
    setComposing(true)
  }

  /* delayed slightly so the second click of a double-click (→ edit mode)
     cancels it instead of flashing the pick; a comment click has no
     double-click to wait out, so it probes at once */
  /* the layers picked in this frame, which tell the runtime how deep in its
     groups a click lands */
  function pickedHere(): string[] {
    const s = useStore.getState()
    return s.selectedElement?.frameId === frame.id ? pickedSelectors(s) : []
  }

  function probeAt(x: number, y: number, intent: ProbeIntent = 'pick') {
    if (mountUrl) {
      if (mountInteract) return
      closeElementPopovers()
      if (intent === 'comment') {
        /* pin to the deepest layer of the mount's tree under the click, with its Kotlin source location;
           a click on no layer comments on the frame at the point */
        const nodes = useStore.getState().mountFrames[frame.id]?.nodes ?? []
        setProbe(
          mountCommentHit(scaleMountNodes(nodes, mountFit), { x, y }, frame.width, frame.height) ??
            frameCommentHit(x, y),
        )
        setComposePrefill('')
        setComposing(true)
        return
      }
      const at = frameHitPoint(x, y, frame.width, frame.height)
      const resolved = at ? resolveMountHit({ x: at.x, y: at.y }) : null
      if (resolved) {
        useStore.getState().patchMountFrame(frame.id, {
          selectedId: resolved.nodeId,
          selectedNode: resolved.node,
        })
      }
      if (at) sendToMount(frame.id, { type: 'host:hitTest', x: at.x / mountFit, y: at.y / mountFit, mode: 'select' })
      if (resolved) {
        setProbe(resolved.hit)
      } else {
        setProbe(null)
      }
      return
    }
    if (externalFrame) {
      if (editing) return
      closeElementPopovers()
      const hit = resolveExternalRendererHit({ x, y })
      if (intent === 'comment') {
        setProbe(hit ?? frameCommentHit(x, y))
        setComposePrefill('')
        setComposing(true)
        return
      }
      if (intent === 'toggle') {
        if (hit) useStore.getState().toggleElement({ frameId: frame.id, selector: hit.selector })
        return
      }
      setProbe(hit)
      if (!hit) useStore.getState().pickElement(null)
      return
    }
    if (!frame.html || editing) return
    /* the current pick stays until the probe answers: clearing it here would
       close the element panel and reopen it a beat later on the next
       element. A probe that hits nothing clears it then. */
    closeElementPopovers()
    probeIntent.current = intent
    probePoint.current = { x, y }
    probeTimer.current = window.setTimeout(
      () => {
        probeTimer.current = null
        /* a click picks a group as a whole; the Comment tool pins to what is under it */
        askProbe({ x, y, grouped: intent !== 'comment', selected: pickedHere() })
      },
      intent === 'pick' ? 250 : 0,
    )
  }

  /** Hit-test the document for the probe; only the latest probe's answer
   *  lands (cancelProbe drops the one in flight). */
  function askProbe(at: FrameRequests['doop:probe']['send']) {
    const request = ++probeReq.current
    const win = iframeRef.current?.contentWindow
    if (!win) return
    void askFrameWindow(win, 'doop:probe', at).then((reply) => {
      if (!reply || request !== probeReq.current) return
      const probed = reply.hit
      /* the Comment tool on the frame's own background comments on the frame */
      const point = probePoint.current
      const hit = probed
        ? { ...probed, point }
        : probeIntent.current === 'comment'
          ? frameCommentHit(point.x, point.y)
          : null
      if (probeIntent.current === 'toggle') {
        /* the store moves the primary; the frame resolves it like a Layers pick */
        if (hit) useStore.getState().toggleElement({ frameId: frame.id, selector: hit.selector })
        return
      }
      /* a plain click on one of several picked elements leaves it alone picked */
      if (hit && probeIntent.current === 'pick')
        useStore.getState().pickElement({ frameId: frame.id, selector: hit.selector }, true)
      setProbe(hit)
      /* the Comment tool opens the composer on the hit */
      if (hit && probeIntent.current === 'comment') {
        setComposing(true)
      }
    })
  }

  /* keep comment pins glued to their elements: re-locate whenever the frame's
     html or the comment set changes, or a pin is moved onto another element */
  const commentKey = JSON.stringify(comments.map((c) => [c.id, c.elementId, c.x, c.y, c.elementOrigin]))
  useEffect(() => {
    if (!runtimeReady) return
    for (const c of comments) {
      if (!isElementComment(c)) continue
      locate(iframeRef.current, elementIdSelector(c.elementId), ({ rect }) =>
        setPinPos((m) => ({ ...m, [c.id]: rect ? { x: rect.x, y: rect.y } : null })),
      )
    }
  }, [runtimeReady, runtimeDocument, html, frame.width, frame.height, commentKey]) // oxlint-disable-line react-hooks/exhaustive-deps

  /* the selection outline follows its element across html updates (streams,
     agent edits) the same way pins do */
  const probeSel = probe?.selector ?? null
  useEffect(() => {
    if (!runtimeReady || !probeSel || probeSel === FRAME_COMMENT_SELECTOR) return
    /* Refresh both the outline and handle eligibility after style edits. */
    locate(iframeRef.current, probeSel, (found) =>
      setProbeState((p) => {
        if (!p || p.selector !== found.selector) return p
        if (!found.rect) return null
        return {
          ...p,
          rect: found.rect,
          sizable: found.sizable === true,
          rotation: typeof found.rotation === 'number' ? found.rotation : 0,
          ...(found.box ? { box: found.box } : {}),
        }
      }),
    )
  }, [runtimeReady, html, probeSel])
  useEffect(() => {
    if (externalFrame || !runtimeReady || !layerHover) return
    locate(iframeRef.current, layerHover, ({ rect }) => {
      /* the pointer may have left the row while the runtime looked: a late
         reply must not paint an outline nobody is hovering */
      const hovered = useStore.getState().hoveredLayer
      if (!hovered || hovered.frameId !== frame.id) return
      const selector = hovered.selector
      /* the tag of the selector's last step: "section:nth-of-type(2)" → "section" */
      const tag = (selector.split('>').at(-1) ?? '').trim().split(/[:.#[]/)[0] ?? ''
      hoverKey.current = null
      setHover(rect ? { tag, selector, rect } : null)
    })
  }, [externalFrame, runtimeReady, html, layerHover, frame.id])

  /* Resets of the probe are queued from layout effects, not made during
     render as other derived state is: the runtime's replies refresh the
     probe through updater functions, and when React has skipped a queued
     updater for a lower-priority lane it later replays it from the state
     before it. A reset made during render is not in that queue, so the
     replay brought the stale probe back and the effect below re-picked the
     element a link or a deselect had just cleared (pageCanvas.browser). An
     update queued from an effect is replayed in order, after the refresh. */
  /* deselecting the frame drops its element selection and mount rulers too, so a stale
     outline or ruler never remains stuck on canvas when focus is lost */
  useLayoutEffect(() => {
    if (!selected) {
      // oxlint-disable-next-line react/set-state-in-effect -- queued on purpose, see above
      setProbeState(null)
      if (mountUrl) {
        const cur = useStore.getState().mountFrames[frame.id]
        if (cur && (cur.selectedId || cur.selectedNode || cur.hoverId || cur.hoverBounds || cur.inlineEdit)) {
          useStore.getState().patchMountFrame(frame.id, {
            selectedId: null,
            selectedNode: null,
            hoverId: null,
            hoverBounds: null,
            inlineEdit: null,
          })
          sendToMount(frame.id, { type: 'host:select', nodeId: null })
        }
      }
    }
  }, [selected, mountUrl, frame.id])
  if (selected && linkedThread && comments.some((comment) => comment.id === linkedThread)) {
    /* Culling can remount a linked frame after Stage has already selected it. */
    setOpenThread(linkedThread)
    setLinkedThread(null)
  }

  /* the Comments panel asked for one of this frame's pins to open: the
     request is consumed once the thread is up, so a remount (a page switch
     back) never reopens it */
  const threadRequest = useStore((s) => s.threadRequest)
  const requestedThread = threadRequest && comments.some((c) => c.id === threadRequest.id) ? threadRequest : null
  const [seenThreadRequest, setSeenThreadRequest] = useState<typeof requestedThread>(null)
  if (requestedThread !== seenThreadRequest) {
    setSeenThreadRequest(requestedThread)
    if (requestedThread) {
      // oxlint-disable-next-line react/refs -- reads the composer's typed text once, as the thread takes its place
      parkDraft()
      setProbeState(null)
      setComposing(false)
      setOpenThread(requestedThread.id)
    }
  }
  useEffect(() => {
    if (requestedThread) useStore.getState().clearThreadRequest()
  }, [requestedThread])

  /* the outlined element is shared with the Layers panel through the store:
     what is probed here is picked (which also opens its properties panel,
     the same as a click on its Layers row), and a row picked there is
     resolved into a probe by asking the runtime for the element behind the
     selector */
  const previousProbe = useRef<string | null>(null)
  /* the probe a `doop:select-result` made, with the selector the frame was asked to find: the
     answer is acted on while that element is the live primary, but React renders the probe later */
  const probeFromSelect = useRef<{ probe: string; asked: string } | null>(null)
  useEffect(() => {
    const previous = previousProbe.current
    previousProbe.current = probeSel
    const cur = useStore.getState().selectedElement
    const fromSelect = probeFromSelect.current
    probeFromSelect.current = null
    /* the selection moved on between the answer and this render (a paste picked the pasted
       set): the answer is stale, and picking its element would collapse that set */
    const stale = fromSelect?.probe === probeSel && !(cur?.frameId === frame.id && cur.selector === fromSelect.asked)
    if (probeSel === FRAME_COMMENT_SELECTOR) {
      /* a comment on the whole frame is no element pick: `body` in the
         selection would hand Delete, Duplicate and the Design panel the
         frame's entire document */
      if (cur?.frameId === frame.id) useStore.getState().setSelectedElement(null)
    } else if (probeSel && stale) {
      /* leave the live selection as it is */
    } else if (probeSel) {
      /* the store picked again after this probe was set (⌘G picks the group
         it made, a Layers row its layer): that pick is the newer one, and the
         frame resolves it into a probe of its own. A reply that set the probe
         just before must not take it back. Neither may a probe a later one has
         replaced before this effect ran: a double-click entering a group
         would get the group picked again. */
      const { probe: latest, pick: over } = probedOver.current
      if (probeSel !== latest || cur?.frameId !== over?.frameId || cur?.selector !== over?.selector) return
      const el = { frameId: frame.id, selector: probeSel }
      /* the Comment tool outlines the element without sliding its properties panel in */
      if (useStore.getState().tool === 'comment') useStore.getState().setSelectedElement(el)
      else useStore.getState().pickElement(el)
    } else if (previous && cur?.frameId === frame.id && cur.selector === previous) {
      /* Only clear a probe we actually removed. A link or Layers pick can
         select an element before this frame has mounted its runtime. */
      useStore.getState().pickElement(null)
    }
  }, [probeSel, frame.id])
  const wantedSel = useStore((s) => (s.selectedElement?.frameId === frame.id ? s.selectedElement.selector : null))
  /* a standalone element is one thing on the canvas, its shape filling its
     shell: picking that shape (a click, its Layers row) keeps the shell's
     ring, grips and size badge, which size the shape with it, and never
     dresses the shape in a second outline and grips of its own, which would
     size it inside a shell that stays put */
  const shellSel = useMemo(() => standaloneSelector(frame), [frame])
  const shellPicked = !!wantedSel && wantedSel === shellSel
  /* the shape's own layer lock holds the shell's grips too: a resize of the
     shell is a resize of the locked shape */
  const shellLocked = useMemo(() => !!shellSel && isLayerLocked(frame, shellSel), [frame, shellSel])
  /* Returning to a frame-only link (or closing the element panel) also
     removes the previous element's outline. */
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- queued on purpose, see above
    if (!wantedSel) setProbeState((p) => (p?.selector === FRAME_COMMENT_SELECTOR ? p : null))
  }, [wantedSel])
  /* the rest of a multi-element pick: each is outlined like the primary,
     re-located whenever the document changes. A string key keeps the
     selection identity-stable, so memo holds. */
  const pickedKey = useStore((s) =>
    s.selectedElement?.frameId === frame.id ? JSON.stringify(pickedSelectors(s)) : '[]',
  )
  const picked = JSON.parse(pickedKey) as string[]
  const multiPick = picked.length > 1
  /* the picked element's grips and rotate zones: only where a drag can
     change the box, and never on a locked layer or frame, or under the
     Comment tool — nor on a multi-element pick, where a drag would size
     only one */
  const furnitureShown =
    !!probe &&
    probe.selector !== shellSel &&
    !multiPick &&
    selected &&
    !editing &&
    !pathEdit &&
    !cropEdit &&
    !dragging &&
    !elementMove.moving &&
    tool === 'select' &&
    !!probe.sizable &&
    !probe.locked &&
    !frame.locked &&
    !readOnly
  /* the hover outline is for what the pointer could pick: an element already
     picked wears its selection hairline, and the hover's blue wash on top of
     it would tint a picked root wrapper's whole frame. A standalone element's
     shape is its shell's selection, so a selected shell hides it too. */
  const hoverOnSelected =
    !!hover &&
    selected &&
    (picked.includes(hover.selector) || probe?.selector === hover.selector || hover.selector === shellSel)
  /* a standalone element's shape is hovered as its shell: a cropped image's
     picture reaches past the shell, and its own box would outline what is
     cut away instead of what shows */
  const hoverRect =
    hover && hover.selector === shellSel ? { x: 0, y: 0, width: frame.width, height: frame.height } : hover?.rect
  const [pickRects, setPickRects] = useState<Record<string, ProbeHit['rect'] | null>>({})
  useEffect(() => {
    if (!runtimeReady) return
    for (const selector of JSON.parse(pickedKey) as string[]) {
      locate(iframeRef.current, selector, ({ rect }) => setPickRects((m) => ({ ...m, [selector]: rect })))
    }
  }, [runtimeReady, html, pickedKey])
  const selectReq = useRef(0)
  const selectSel = useRef<string | null>(null)
  const [seenExternalSel, setSeenExternalSel] = useState<string | null>(null)
  if (externalFrame && wantedSel !== seenExternalSel) {
    setSeenExternalSel(wantedSel)
    if (wantedSel && wantedSel !== probeSel) {
      const nodeId = parseExternalRendererNodeId(wantedSel)
      const source = nodeId ? externalFrame.sourceRefs.find((r) => r.nodeId === nodeId) : undefined
      if (source) {
        // oxlint-disable-next-line react/refs -- the pick is already in the store: noting it here keeps the write-back
        setProbe({
          selector: externalRendererSelectorForNode(source.nodeId),
          tag: source.composable,
          text: '',
          snippet: formatSourceRef(source),
          rect: sourceRefDisplayRect(source, frame.width, frame.height),
          sizable: false,
          sourceRef: source,
        })
      }
    }
  }
  /* a frame that is gone (a page switch) takes no answer still on its way:
     a probe or a select landing now would pick on a page no longer shown */
  useEffect(() => {
    const probes = probeReq
    const selects = selectReq
    return () => {
      probes.current += 1
      selects.current += 1
    }
  }, [])
  useEffect(() => {
    // A new drawing can be selected before throttled HTML reaches the iframe.
    // Wait for that document before asking it to locate the new layer.
    if (externalFrame || !runtimeReady || !wantedSel || wantedSel === probeSel || html !== frame.html) return
    /* a surface click clears the probe, and the effect above has just cleared
       the store to match — but this render still carries the old selector.
       Re-selecting it here would resurrect the previous element and (via the
       select-result's closePopovers) cancel the pending click probe, so only
       a selection that is still live in the store (a Layers row pick) is
       resolved into a probe. A request already in flight for the old
       selector is dropped for the same reason. */
    const live = useStore.getState().selectedElement
    const request = ++selectReq.current
    if (live?.frameId !== frame.id || live.selector !== wantedSel) return
    /* a pick made elsewhere (a Layers row, ⌘G's new group, a drag) is newer
       than a click still waiting on its hit test: that reply must not land
       after it and take it back, so the click's probe is dropped now rather
       than when this select answers */
    cancelProbe()
    selectSel.current = wantedSel
    const win = iframeRef.current?.contentWindow
    if (!win) return
    void askFrameWindow(win, 'doop:select', { selector: wantedSel }).then((reply) => {
      if (!reply || request !== selectReq.current) return
      /* the answer is only acted on while the asked-for element is still
         the live selection — a surface click in the meantime has moved on */
      const now = useStore.getState().selectedElement
      if (now?.frameId !== frame.id || now.selector !== selectSel.current) return
      const hit = reply.hit
      closePopovers()
      if (hit) {
        probeFromSelect.current = { probe: hit.selector, asked: now.selector }
        setProbe(hit)
        /* an element link names the element by id; from here on the
           selection speaks the positional path the Layers panel knows */
        if (hit.selector !== now.selector)
          useStore.getState().pickElement({ frameId: frame.id, selector: hit.selector })
      } else {
        /* The live document is authoritative for linked elements and
           Layers picks, including nodes created or removed by scripts. */
        const s = useStore.getState()
        s.pickElement(null)
        s.setInspectorOpen(true)
        s.pushNotice(translate('stage.elementGone'))
      }
    })
  }, [externalFrame, runtimeReady, wantedSel, probeSel, frame.id, html, frame.html])

  useEffect(() => {
    return onFrameMessage(
      () => iframeRef.current?.contentWindow,
      (message) => {
        if (message.type === 'doop:text-state') setTextFormat(message.state ?? {})
        if (message.type !== 'doop:active') return
        const hit = message.hit ?? null
        /* rect refreshes for the same element keep the composer open;
           switching elements (or deselecting) closes it */
        const moved = (hit?.selector ?? null) !== activeSelRef.current
        if (moved) {
          setComposing(false)
          setTextFormat({})
        }
        activeSelRef.current = hit?.selector ?? null
        setActiveHit(hit)
        /* Editing retains an element selection for its Design/HTML panel.
           Moving the caret to another text element updates that selection;
           leaving edit mode keeps the last element selected. A refresh for
           the same element (a save while editing) only updates its outline,
           so it can't take back a pick made in Layers meanwhile. */
        if (hit && moved) setProbe(hit)
        else if (hit) setProbeState((p) => (p?.selector === hit.selector ? hit : p))
      },
    )
  }, [])

  /* Switching to Hand (Interact) clears hover state and inline text editing immediately while keeping selection intact. */
  useEffect(() => {
    if (!mountInteract) return
    clearHover()
    const cur = useStore.getState().mountFrames[frame.id]
    if (cur?.inlineEdit) useStore.getState().patchMountFrame(frame.id, { inlineEdit: null })
  }, [mountInteract, frame.id]) // oxlint-disable-line react/exhaustive-deps

  /* Esc dismisses popovers (edit mode has its own Esc path inside the iframe; typing fields keep Esc for their own draft discard) */
  useEffect(() => {
    if (!probe && !openThread) return
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape' || isTypingTarget(e.target)) return
      /* Esc on a thread opened over an unsent annotation closes the thread and brings the draft back */
      if (openThread && parkedDraft) resumeDraft()
      else closePopovers()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [probe, openThread, parkedDraft]) // oxlint-disable-line react/exhaustive-deps

  const previouslySelected = useRef(selected)
  useEffect(() => {
    const deselected = previouslySelected.current && !selected
    previouslySelected.current = selected
    if (deselected) {
      /* an unsent annotation note is set aside, not dropped, when another frame is picked: it
         comes back with this frame's selection */
      if (composing && probe?.annotation && composeText.current.trim() !== '') {
        const draft = { probe, text: composeText.current }
        closePopovers()
        setParkedDraft(draft)
      } else if (!(parkedDraft && parkedDraft.text.trim() !== '')) closePopovers()
      else {
        cancelProbe()
        setOpenThread(null)
      }
      const s = useStore.getState()
      if (s.ctxMenu?.frameId === frame.id) s.closeCtxMenu()
    } else if (selected && parkedDraft && parkedDraft.text.trim() !== '') resumeDraft()
  }, [selected]) // oxlint-disable-line react-hooks/exhaustive-deps

  /* ---- inline text editing ---- */
  /* a script in the document it shows, a component's framework script included */
  const canEdit =
    !externalFrame && !mountUrl && !!frame.html && !stream && !frame.locked && !readOnly && !/<script/i.test(composed)

  /* a Text tool press on a text layer here edits it (textToolTarget.ts) */
  const enterEditRef = useRef(enterEdit)
  useEffect(() => {
    enterEditRef.current = enterEdit
    canEditRef.current = canEdit
  })
  useEffect(() => {
    if (!textTool || !canEdit) return
    setTextEditor(frame.id, (at) => {
      if (canEditRef.current) enterEditRef.current(at, true)
    })
    return () => setTextEditor(frame.id, null)
  }, [textTool, canEdit, frame.id])

  /* `selected`: the picked layers to go in from, the ones picked now unless given */
  async function enterGroup(at: { x: number; y: number }, selected = pickedHere()): Promise<boolean> {
    if (!selected.length) return false
    /* the double-click's own second press; a press started while the frame answers is another */
    const press = elementMove.press()
    const reply = await requestFrame(frame.id, 'doop:enter-group', { ...at, selected })
    const hit = reply?.hit
    if (!hit || typeof hit.selector !== 'string') return false
    /* the pending single-click probe would put the group back */
    if (probeTimer.current !== null) window.clearTimeout(probeTimer.current)
    probeTimer.current = null
    probeReq.current += 1
    /* so would the double-click's own second press, when its hit test (asked
       with the group still picked) answers after this */
    elementMove.cancel(press)
    useStore.getState().pickElement({ frameId: frame.id, selector: hit.selector })
    setProbe({ ...hit, point: at })
    return true
  }

  async function openImageCrop(where: { x: number; y: number } | { selector: string }) {
    if (!frame.html || stream || frame.locked || readOnly || pathEdit || cropEdit) return false
    if (editing) exitEdit()
    const request = ++editRequest.current
    const canvasId = useStore.getState().canvas?.id
    const pageId = useStore.getState().activePageId
    const crop = await loadImageCrop(frame, where)
    const state = useStore.getState()
    const live = state.canvas?.frames.find((f) => f.id === frame.id)
    if (
      !crop ||
      request !== editRequest.current ||
      state.canvas?.id !== canvasId ||
      state.activePageId !== pageId ||
      state.tool !== 'select' ||
      live?.html !== frame.html ||
      live.locked ||
      live.hidden
    ) {
      return false
    }
    select(frame.id)
    closePopovers()
    clearHover()
    setCropEdit(crop)
    return true
  }

  const cropRequest = useStore((s) => (s.cropRequest?.frameId === frame.id ? s.cropRequest : null))
  const openImageCropRef = useRef(openImageCrop)
  useEffect(() => {
    openImageCropRef.current = openImageCrop
  })
  useEffect(() => {
    if (!cropRequest) return
    useStore.getState().clearCropRequest()
    if (useStore.getState().tool !== 'select') useStore.getState().setTool('select')
    void openImageCropRef.current({ selector: cropRequest.selector })
  }, [cropRequest])

  async function enterElementEdit(where: { x: number; y: number } | { selector: string }) {
    if (
      mountUrl ||
      !frame.html ||
      stream ||
      frame.locked ||
      readOnly ||
      editing ||
      pathEdit ||
      cropEdit ||
      useStore.getState().tool !== 'select'
    )
      return
    const request = ++editRequest.current
    /* a double-click on a picked group goes into it, as in a design tool */
    if ('x' in where && (await enterGroup(where))) return
    const canvasId = useStore.getState().canvas?.id
    const pageId = useStore.getState().activePageId
    const path = await loadPathEdit(frame, where)
    const state = useStore.getState()
    const live = state.canvas?.frames.find((f) => f.id === frame.id)
    if (
      request !== editRequest.current ||
      state.canvas?.id !== canvasId ||
      state.activePageId !== pageId ||
      state.tool !== 'select' ||
      !state.selectedIds.includes(frame.id) ||
      live?.html !== frame.html ||
      live.locked ||
      live.hidden
    )
      return
    if (path) {
      select(frame.id)
      closePopovers()
      clearHover()
      setPathEdit(path)
      return
    }
    const crop = await loadImageCrop(frame, where)
    const afterCropState = useStore.getState()
    const afterCropLive = afterCropState.canvas?.frames.find((f) => f.id === frame.id)
    if (
      request !== editRequest.current ||
      afterCropState.canvas?.id !== canvasId ||
      afterCropState.activePageId !== pageId ||
      afterCropState.tool !== 'select' ||
      !afterCropState.selectedIds.includes(frame.id) ||
      afterCropLive?.html !== frame.html ||
      afterCropLive.locked ||
      afterCropLive.hidden
    )
      return
    if (crop) {
      select(frame.id)
      closePopovers()
      clearHover()
      setCropEdit(crop)
    } else if (canEdit) enterEdit('x' in where ? where : undefined)
  }

  /** `caret`: the caret goes to the point (the Text tool's click), else the whole text is selected */
  function enterEdit(at?: { x: number; y: number }, caret = false) {
    select(frame.id)
    closeElementPopovers()
    clearHover()
    /* A fast double-click can precede the delayed single-click probe.
       Resolve its element now so the properties panel opens in that case too. */
    if (at) {
      probeIntent.current = 'pick'
      askProbe({ x: at.x, y: at.y, grouped: true, selected: pickedHere() })
    }
    setEditing(true)
    setEverEdited(true)
    /* the keyboard goes to the frame's document, so the next keys type into
       the text rather than reach the canvas's shortcuts (T, R, …). The
       double-click landed on the shield, out here: the sandboxed document
       had no click of its own, and without one the browser does not
       reliably let its own focus() on the text take the page's keyboard.
       The page can hand it over. */
    iframeRef.current?.focus({ preventScroll: true })
    /* the point goes along so the runtime edits the text under it straight
       away, all of it selected, as a double-click does in Figma */
    postToFrame(iframeRef.current?.contentWindow, { type: 'doop:edit', on: true, x: at?.x, y: at?.y, caret })
  }
  /* focus held by the frame's document (a text edit) comes back to the page,
     so the canvas's keyboard shortcuts hear the next key */
  function reclaimFocus() {
    const iframe = iframeRef.current
    if (iframe && document.activeElement === iframe) iframe.blur()
  }
  function exitEdit() {
    postToFrame(iframeRef.current?.contentWindow, { type: 'doop:edit', on: false })
    reclaimFocus()
    setEditing(false)
    leaveTextTool()
    setActiveHit(null)
    setComposing(false)
    activeSelRef.current = null
    setSuspendPost(true)
    window.setTimeout(() => setSuspendPost(false), 500)
  }

  /* switching to Hand or Comment ends a text-edit session: both put the
     shield back over the document, and a comment click has to probe the
     frame, which an open edit blocks. The iframe is told to leave edit mode
     too, so this is a sync with it rather than a state reset. */
  useEffect(() => {
    if (editing && !editsText) exitEdit()
  }, [tool]) // oxlint-disable-line react-hooks/exhaustive-deps

  /* the Text tool stays Text while its text is edited, and the edit's end
     is Select's again */
  function leaveTextTool() {
    if (useStore.getState().tool === 'text') useStore.getState().setTool('select')
  }
  const exitEditRef = useRef(exitEdit)
  useEffect(() => {
    exitEditRef.current = exitEdit
  })
  useEffect(() => {
    if (!editing) return
    setOpenTextEdit(frame.id, () => exitEditRef.current())
    return () => setOpenTextEdit(frame.id, null)
  }, [editing, frame.id])

  /* serialized edits stream out of the iframe; save through the human path */
  useEffect(() => {
    function saveEdited(serialized: string, discrete: boolean, edit: number | null) {
      if (ephemeralFrames.has(frame.id)) return
      /* the runtime's document carries what was composed into it (component stylesheets,
         token values): the store, the undo history and the server get its source */
      const edited = frameSource(serialized)
      // The runtime already has this document. Echoing it through the HTML
      // throttle can overwrite a newer style edit still waiting to save.
      localHtml.current = edited
      setRuntimeDocument({ html: edited, request: ++htmlRequest.current })
      setShownHtml(edited)
      noteFrameDocument(frame.id, edited)
      /* a newly used library font brings its @font-face along, a hosted one
         its stylesheet link; the saved
         document then differs from the runtime's, so the post effect sends
         it back in and the face loads at once */
      const library = canvasFonts()
      /* the font scan reads the composed document, so a family named through a font
         token or a component's rules is seen; only the faces stay in the source */
      const html = frameSource(withWebFontLinks(withFontFaces(composeFrame(edited), library), library))
      savedEdit.current = html !== edited && edit !== null ? { html, edit } : null
      const before = useStore.getState().canvas?.frames.find((f) => f.id === frame.id)?.html
      useStore.getState().patchFrameLocal(frame.id, { html })
      trackSave(api.updateFrame(frame.id, { html }).catch(console.error))
      if (before !== undefined) recordUpdate(frame.id, { html: before }, { html }, discrete)
    }
    saveEditedRef.current = saveEdited
    return onFrameMessage(
      () => iframeRef.current?.contentWindow,
      (message) => {
        if (message.type === 'doop:edit-esc') {
          /* The iframe can ask to open its context menu next. Commit the edit
             exit first, so the canvas does not reject the forwarded right-click. */
          flushSync(() => {
            setEditing(false)
            leaveTextTool()
            setSuspendPost(true)
          })
          /* the keyboard was in the frame's document while the text was being
           edited; it stays there after Escape unless the frame lets go, and
           the canvas's own shortcuts (⌫ on the still-selected element, a
           tool letter) listen on this window */
          reclaimFocus()
          window.setTimeout(() => setSuspendPost(false), 500)
        }
        if (message.type === 'doop:context-menu') {
          const { x, y } = message
          // Let the final text save and edit-mode exit render before opening.
          window.requestAnimationFrame(() => {
            const surface = surfaceRef.current
            if (!surface) return
            const rect = documentRect(iframeRef.current) ?? surface.getBoundingClientRect()
            const zoom = useStore.getState().viewport.zoom
            surface.dispatchEvent(
              new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                button: 2,
                clientX: rect.left + x * zoom,
                clientY: rect.top + y * zoom,
              }),
            )
          })
        }
      },
    )
  }, [frame.id])

  /* deselecting the frame ends the edit session. Selection lives in the
     store and the iframe has to be told, so this is a sync with an external
     system rather than derived state. */
  useEffect(() => {
    if (!selected && editing) exitEdit()
  }, [selected]) // oxlint-disable-line react-hooks/exhaustive-deps
  /* so does a lock arriving from a collaborator (or an agent) mid-session:
     what was typed so far is flushed by the exit, nothing more lands */
  useEffect(() => {
    if ((frame.locked || readOnly) && editing) exitEdit()
  }, [frame.locked, readOnly]) // oxlint-disable-line react-hooks/exhaustive-deps

  /* only while the chord is held: without it a click selects, so the link
     must look like any other layer */
  const linkCanvas = onFollowLink && linkKeyHeld && hover?.href ? useStore.getState().canvas : null
  const linkHovered =
    linkCanvas &&
    hover?.href &&
    tool === 'select' &&
    !editing &&
    !panMode &&
    !pathEdit &&
    !cropEdit &&
    !dragging &&
    !elementMove.moving &&
    !resizing &&
    resolveFrameLink(linkCanvas, hover.href)

  /* a link to a spot in this frame's own document scrolls it there; the
     canvas takes everything else */
  function followLink(href: string) {
    const canvas = useStore.getState().canvas
    const target = canvas ? resolveFrameLink(canvas, href) : null
    if (target?.kind === 'anchor') {
      postToFrame(iframeRef.current?.contentWindow, { type: 'doop:anchor', id: target.id })
      return
    }
    onFollowLink?.(frame, href)
  }

  const surfaceCursor = duping || (dupKeyHeld && !editing) ? DUP_CURSOR : linkHovered ? 'pointer' : undefined
  /* The browser may show the frame document's cursor rather than the
     surface's (a link's hand under the shield), so the document wears the
     cursor the surface shows: its own (the hand over a followable link, the
     duplicate arrow) or the Stage's for the tool (grab, comment, zoom). Sent
     again whenever the document boots, which starts with no cursor. */
  useEffect(() => {
    if (!runtimeReady) return
    syncCursorRef.current()
  }, [runtimeReady, surfaceCursor, tool, panMode, editing])
  /* the Stage changes its cursor without this frame re-rendering (⌥ turning
     the Zoom tool's magnifier to zoom-out, the Path tool's pen badges, a pan
     grabbing), always through its own classes: follow those too */
  useEffect(() => {
    const stage = surfaceRef.current?.closest('.stage')
    if (!runtimeReady || !stage) return
    const watch = new MutationObserver(() => syncCursorRef.current())
    watch.observe(stage, { attributes: true, attributeFilter: ['class'] })
    return () => watch.disconnect()
  }, [runtimeReady])

  return (
    <ContextMenu
      onOpenChange={(open) => {
        const store = useStore.getState()
        if (!open) {
          menuRequest.current++
          setMenuProbe(null)
          return store.closeCtxMenu()
        }
        /* deferPanel: when this right-click is what selects the frame, the
           Inspector waits until the menu closes — it must not slide in
           underneath the menu the user just opened */
        const alreadySelected = store.selectedIds.includes(frame.id)
        const elementMenu = menuKind.current === 'element'
        /* a right-click inside a group keeps the group, so Delete takes all;
           a shape on the canvas is a frame of the group, whichever menu */
        if (!alreadySelected || (elementMenu && !standaloneSelector(frame))) select(frame.id)
        /* the element menu keeps the pick and its outline until its hit
           answers: a right-click inside a multi-pick keeps it (the hit's
           effect above decides) */
        if (elementMenu) closeElementPopovers()
        else {
          closePopovers()
          store.pickElement(null)
        }
        store.openCtxMenu({ frameId: frame.id, deferPanel: !alreadySelected })
      }}
    >
      <ContextMenuTrigger asChild>
        <div
          /* the Stage reads this: a press on a locked frame is a press on the canvas */
          data-frame-locked={frame.locked ? '' : undefined}
          aria-hidden={hidden || undefined}
          data-frame-key={frame.id}
          data-find-dimmed={findMatch === false || undefined}
          className={cn(
            'group absolute',
            findMatch === false && 'opacity-30',
            findMatch && 'outline-solid outline-brand [outline-width:calc(2px/var(--zoom,1))]',
            hidden && 'pointer-events-none invisible opacity-0',
            stream &&
              "before:pointer-events-none before:absolute before:-inset-[3px] before:border-2 before:border-dashed before:border-[var(--editing-color,var(--brand))] before:content-[''] before:animate-[stream-pulse_1.1s_ease-in-out_infinite]",
          )}
          style={
            {
              left: frame.x,
              top: frame.y,
              width: frame.width,
              height: frame.height,
              /* the whole frame turns about its centre: surface, name, grips */
              transform: frame.rotation ? `rotate(${frame.rotation}deg)` : undefined,
              zIndex: wrapperZ,
              '--editing-color': stream?.color ?? remoteEditor?.color ?? flash?.color,
            } as React.CSSProperties
          }
          /* stop the event here so the Stage's background menu — whose trigger
         wraps this one — does not open a second menu behind ours */
          onContextMenu={(e) => {
            /* stop here so the Stage's background trigger, which wraps this
               one, does not open a second menu behind ours */
            e.stopPropagation()
            menuAt.current = { x: e.clientX, y: e.clientY }
            const target = e.target as HTMLElement
            const request = ++menuRequest.current
            /* the element menu only edits layers; a reader gets the frame
               menu's read-only half (copy, links, export, history) anywhere */
            if (target.closest('[data-frame-title]') || readOnly) {
              if (editing) exitEdit()
              menuKind.current = 'frame'
              setMenuTarget('frame')
              setMenuElement(readOnly && probe && probe.selector !== FRAME_COMMENT_SELECTOR ? probe : null)
              setMenuProbe(null)
              return
            }
            const surface = target.closest('[data-frame-surface]')
            if (!surface || editing || pathEdit || cropEdit) {
              e.preventDefault()
              return
            }
            menuKind.current = 'element'
            setMenuTarget('loading')
            const rect = documentRect(iframeRef.current) ?? surface.getBoundingClientRect()
            const zoom = useStore.getState().viewport.zoom
            setMenuProbe({
              request,
              html: frame.html,
              x: (e.clientX - rect.left) / zoom,
              y: (e.clientY - rect.top) / zoom,
            })
          }}
        >
          {labelLayer &&
            !hidden &&
            findMatch !== false &&
            soleSelected &&
            !shapeMoving &&
            !editing &&
            !pathEdit &&
            !cropEdit &&
            /* the badge's layer paints above the whole world, so it would sit
               on top of this frame's composer (an open thread is in a layer
               above the badges) */
            !composing &&
            (!wantedSel || shellPicked) &&
            createPortal(
              <div
                data-frame-size=""
                /* screen px, under the frame's bottom edge and centred on it,
                   the way an element's size badge sits */
                className="pointer-events-none absolute whitespace-nowrap rounded-tag bg-[rgb(60,130,246)] px-2 py-1 text-label font-medium text-white tabular-nums"
                style={{
                  left: `calc(var(--vx, 0px) + ${frame.x + frame.width / 2}px * var(--zoom, 1))`,
                  /* under the box the turned frame covers, so a turn never
                     leaves the badge across the frame */
                  top: `calc(var(--vy, 0px) + ${badgeBottom(frame)}px * var(--zoom, 1))`,
                  transform: `translate(-50%, ${LABEL_GAP + 4}px)`,
                }}
              >
                {sizeLabel(frame)}
              </div>,
              labelLayer,
            )}
          {/* a standalone element wears no name on the canvas, as a shape in
              Figma does not; the Layers rail names it */}
          {!isCanvasElement(frame.html) && (
            <div
              /* the Stage reads this off the press target */
              data-frame-locked={frame.locked ? '' : undefined}
              data-frame-title=""
              /* inside the frame's box, so the name stacks with its own frame:
               a frame added later covers it, an earlier one never does. It is
               counter-scaled from its bottom-left corner to screen px, so it
               sits a fixed gap above the frame's top-left corner and, its box
               pre-widened by the zoom, never runs past the frame's right edge.
               Below 180px on screen (a container query on that width) the
               editor chips drop their words and move to the front, so on a
               zoomed-out canvas it is the name and badges that get cut off */
              className="@container/title pointer-events-auto absolute bottom-full left-0 flex origin-bottom-left cursor-default select-none items-center gap-2 overflow-hidden whitespace-nowrap text-label/4.5 font-semibold text-ink-soft"
              style={{
                width: 'calc(100% * var(--zoom, 1))',
                transform: `scale(calc(1 / var(--zoom, 1))) translateY(-${LABEL_GAP}px)`,
                cursor: duping || dupKeyHeld ? DUP_CURSOR : undefined,
                /* the frame's place in the stack, while its wrapper gives it up */
                zIndex: lifted ? stack : undefined,
              }}
              onPointerDown={(e) => startDrag(e, 'move', false, true)}
              /* Option A: a double-click on the header focuses the frame; a single click on the canvas never moves the camera */
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest('button,input,[role="toolbar"]')) return
                useStore.getState().requestFocusFrame(frame.id)
              }}
              onPointerEnter={() => setNameHovered(true)}
              onPointerLeave={() => setNameHovered(false)}
            >
              <FrameKindIcon kind={frameKind} />
              {frame.locked && (
                <Tooltip label={t('stage.lockedTip')} side="top" align="start">
                  <span className="flex shrink-0 items-center text-ink-faint">
                    <LockIcon width={11} height={11} />
                  </span>
                </Tooltip>
              )}
              {isSyncedFrame(frame.html) && (
                <Tooltip label={t('stage.syncedTip')} side="top" align="start">
                  <span className="flex shrink-0 items-center text-brand">
                    <SyncIcon width={11} height={11} />
                  </span>
                </Tooltip>
              )}
              {isGithubFrame(frame.html) && (
                <Tooltip
                  label={
                    isGithubPlaceholder(frame.html) ? t('stage.githubPlaceholderTip') : t('stage.githubImportedTip')
                  }
                  side="top"
                  align="start"
                >
                  <span
                    className={cn(
                      'flex shrink-0 items-center',
                      isGithubPlaceholder(frame.html) ? 'text-ink-faint' : 'text-brand',
                    )}
                  >
                    <GithubIcon width={11} height={11} />
                  </span>
                </Tooltip>
              )}
              <span className="min-w-0 overflow-hidden text-ellipsis">{frame.name}</span>
              {isExternalStale && (
                <Badge
                  tone="banned"
                  data-testid="external-renderer-stale-badge"
                  title={externalRendererMessage ?? t('canvas.externalRendererStaleTitle')}
                >
                  {t('canvas.externalRendererStale')}
                </Badge>
              )}
              <FrameApprovalBadge frame={frame} />
              <span className="flex shrink-0 gap-1 @max-[180px]/title:order-first">
                {stream && (
                  <span
                    className={EDITOR_CHIP}
                    style={{ background: stream.color }}
                    title={t('stage.isDesigning', { name: stream.name })}
                  >
                    <AgentIcon name={stream.name} size={9} color="#fff" />
                    <span className={EDITOR_CHIP_TEXT}>
                      {t('stage.isDesigning', { name: stream.name })}
                      <span className="after:content-['…'] after:[animation:ellipsis_1.2s_steps(4)_infinite]" />
                    </span>
                  </span>
                )}
                {editors
                  .filter((p) => p.name !== stream?.name)
                  .map((p) => (
                    <span key={p.clientId} className={EDITOR_CHIP} style={{ background: p.color }} title={p.name}>
                      {p.kind === 'agent' ? (
                        <AgentIcon name={p.name} brand={p.brand} size={9} color="#fff" />
                      ) : (
                        <EditIcon size={9} />
                      )}
                      <span className={EDITOR_CHIP_TEXT}>{p.name}</span>
                    </span>
                  ))}
              </span>
            </div>
          )}

          {dropTarget &&
            createPortal(
              <div className="pointer-events-none absolute inset-0 z-40">
                <div
                  data-drawing-drop-target={dropTarget.frame.id}
                  className="absolute bg-brand/10 [box-shadow:0_0_0_calc(2px/var(--zoom,1))_var(--brand)]"
                  style={{
                    left: dropTarget.frame.x,
                    top: dropTarget.frame.y,
                    width: dropTarget.frame.width,
                    height: dropTarget.frame.height,
                  }}
                />
              </div>,
              dropTarget.world,
            )}
          <div
            data-frame-surface=""
            ref={surfaceRef}
            className={cn(
              /* a standalone shape's stroke spills past its box */
              'absolute inset-0',
              (!isCanvasElement(frame.html) || imageShown) && 'overflow-hidden',
              /* the white a design without a background sits on, one screen
                 pixel in from the edge: painted to the edge, it showed past the
                 scaled iframe's antialiased edge as a light seam */
              !isCanvasElement(frame.html) &&
                !mountUrl &&
                "before:absolute before:inset-[calc(1px/var(--zoom,1))] before:bg-white before:content-['']",
              /* Select keeps the arrow, like Figma: the frame is a thing to
                 point at, not a handle. The Hand tool's grab and the Comment
                 tool's bubble come from the Stage, which overrides every
                 cursor under it. */
              elementMove.moving ? 'cursor-move' : 'cursor-default',
              /* no edge at rest, as in Figma: the artwork meets the canvas
                 directly. A hovered frame wears a soft one-screen-pixel brand ring
                 (the selected one has its own); a dragged one wears nothing more
                 than its selection ring, as in Figma */
              !isCanvasElement(frame.html) &&
                !dragging &&
                !selected &&
                'hover:shadow-[0_0_0_calc(1px/var(--zoom,1))_color-mix(in_srgb,var(--brand)_55%,transparent)]',
              editing && 'cursor-text',
              !stream &&
                remoteEditor &&
                'outline-2 outline-offset-1 outline-solid outline-[var(--editing-color,var(--brand))]',
              stream && 'outline-none',
            )}
            /* a remote editor's ring has the selection ring's geometry: two
               screen pixels straddling the frame's edge at every zoom */
            style={{
              outlineWidth: 'calc(2px / var(--zoom, 1))',
              outlineOffset: 'calc(-1px / var(--zoom, 1))',
              cursor: surfaceCursor,
              /* only while selected, when the wrapper gives up its place: inside
                 an unselected frame's own stacking context a z-index here would
                 cover the frame's pins and hover outlines */
              zIndex: lifted ? stack : undefined,
            }}
            onPointerDown={(e) => {
              linkPress.current = null
              cancelHoverRest()
              if (
                onFollowLink &&
                !editing &&
                !panMode &&
                !pathEdit &&
                !cropEdit &&
                tool === 'select' &&
                e.button === 0 &&
                e.isPrimary &&
                linkModifier(e)
              ) {
                e.preventDefault()
                e.stopPropagation()
                linkPress.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY }
                return
              }
              startDrag(e, 'move', true)
            }}
            onPointerCancel={() => {
              linkPress.current = null
            }}
            onPointerUp={(e) => {
              const press = linkPress.current
              if (!press || e.pointerId !== press.pointerId) return
              if (!linkModifier(e) || Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) > 4) {
                linkPress.current = null
                return
              }
              const at = designPoint(e, e.currentTarget, frame.rotation)
              /* a web link opens now, inside the click, where a popup blocker
                 is surest to allow the tab: but only when the hover drawn was
                 answered for this very spot. Otherwise the frame is asked
                 what is under the press, as for every other link */
              const answered = hoverAnswered.current
              if (
                linkHovered &&
                linkHovered.kind === 'web' &&
                hover?.href &&
                answered &&
                Math.hypot(at.x - answered.x, at.y - answered.y) <= 2
              ) {
                linkPress.current = null
                followLink(hover.href)
                return
              }
              void requestFrame(frame.id, 'doop:link-hit', at).then((reply) => {
                if (linkPress.current !== press) return
                linkPress.current = null
                if (typeof reply?.href === 'string') followLink(reply.href)
              })
            }}
            onDoubleClick={(e) => {
              if (mountUrl) {
                if (!readOnly) startMountInlineTextEdit(frame.id)
                return
              }
              if (onFollowLink && linkModifier(e)) return
              void enterElementEdit(designPoint(e, e.currentTarget, frame.rotation))
            }}
            onPointerMove={(e) => {
              /* where the pointer is stays current through a drag or a resize
                 too: once the gesture's save lands, the hover is probed again
                 at the pointer's spot, which the gesture has moved */
              const at = designPoint(e, e.currentTarget, frame.rotation)
              hoverAt.current = at
              cancelHoverRest()
              /* the Hand only pans, the Zoom only zooms, and a locked frame has nothing to pick: no
                 element outlines in either case */
              if (
                editing ||
                pathEdit ||
                cropEdit ||
                dragging ||
                elementMove.moving ||
                resizing ||
                frame.locked ||
                (!externalFrame && !mountUrl && (!frame.html || !runtimeReady)) ||
                tool === 'hand' ||
                tool === 'zoom'
              )
                return
              restForLayers(e.pointerType, e.buttons)
              sendHover(at.x, at.y)
            }}
            onPointerLeave={() => {
              linkPress.current = null
              cancelHoverRest()
              leaveHover()
            }}
          >
            {/* Compose PNG preview surface + normalized bounds hit-test overlay (keeps HTML iframe untouched) */}
            {unavailableView ? (
              <div
                data-mount-view-missing={pageView.loading ? undefined : pageView.requested}
                className="grid size-full place-items-center bg-sub p-4 text-center text-caption text-ink-soft"
              >
                {pageView.loading
                  ? 'Checking preview variants…'
                  : pageView.failed
                    ? 'Could not check the requested preview variant'
                    : `Preview variant ${pageView.requested} is missing`}
              </div>
            ) : mountUrl ? (
              <div
                data-testid="mount-surface"
                data-mount-surface={frame.id}
                className={cn('relative size-full', variant && 'overflow-hidden')}
              >
                {keepMount && mountSlot && (
                  <NeutralMountFrame
                    key={mountUrl}
                    frameId={frame.id}
                    url={mountUrl}
                    title={frame.name}
                    x={frame.x}
                    y={frame.y}
                    width={frame.width}
                    height={frame.height}
                    viewWidth={variant?.width}
                    layoutZoom={layoutZoom}
                    selected={selected}
                    hidden={hidden}
                    cropEnabled={!variant && !frame.rotation}
                    compactStatus={compactPreview}
                  />
                )}
                {/* the last picture of the page, never a shimmer: in place of a culled frame or one waiting for a boot
                    slot, and over a booting page until it has painted. One element, kept (hidden) under a live page,
                    so a frame that boots or is culled shows a picture already decoded, never a flash (RC-290). */}
                {snapshotUrl && (
                  <img
                    data-testid="mount-snapshot"
                    src={snapshotUrl}
                    alt=""
                    draggable={false}
                    className={cn(
                      'pointer-events-none absolute inset-0 z-[4] size-full select-none object-fill',
                      livePicture && 'invisible',
                    )}
                  />
                )}
                {snapshotUrl && fullSnapshotUrl && needsFullSnapshot && (
                  <img
                    src={fullSnapshotUrl}
                    alt=""
                    draggable={false}
                    loading="lazy"
                    className={cn(
                      'pointer-events-none absolute inset-0 z-[4] size-full select-none object-fill',
                      livePicture && 'invisible',
                    )}
                  />
                )}
                {!(keepMount && mountSlot) &&
                  !snapshotUrl &&
                  !historical &&
                  (missing && !compactPreview ? (
                    /* RC-290: no build, or a page that never said ready: say so, never a grey box that looks like loading */
                    <div
                      data-mount-missing={missing}
                      className="grid size-full place-items-center bg-sub p-4 text-center text-caption text-ink-soft"
                    >
                      {missing === 'signin' ? (
                        <div className="flex flex-col items-center">
                          {t('preview.signInToSee')}
                          <MountSignIn />
                        </div>
                      ) : (
                        `${missing === 'unpublished' ? 'Build missing' : 'Preview did not load'} · ${frame.name}`
                      )}
                    </div>
                  ) : (
                    <>
                      <div
                        data-testid={missing ? undefined : 'mount-loading'}
                        data-mount-missing={missing ?? undefined}
                        className="size-full bg-sub"
                      />
                      {getMountBackdropUrl(frame.id, mountUrl) && (
                        <img
                          data-testid="mount-backdrop"
                          src={getMountBackdropUrl(frame.id, mountUrl)!}
                          alt=""
                          draggable={false}
                          className="pointer-events-none absolute inset-0 z-[1] size-full select-none object-fill"
                        />
                      )}
                    </>
                  ))}
                {(historical || unknownLinkedPreview) && (
                  <div
                    className="pointer-events-none absolute inset-x-0 bottom-0 z-[6] bg-surface p-2 text-label text-ink"
                    role="status"
                  >
                    {unknownLinkedPreview && <div>Earlier preview · branch unknown</div>}
                    {historical && (
                      <div>
                        {historicalBranchLabel[historical]} ·{' '}
                        {snapshotUrl ? 'Last stored preview' : 'No stored preview available'}
                      </div>
                    )}
                  </div>
                )}
                <PixelGrid layoutZoom={layoutZoom} />
                {previewSize !== 'tiny' && stalePicture && !historical && (
                  <Badge
                    data-mount-preview-word
                    className="pointer-events-none absolute bottom-0 left-0 z-[6] origin-bottom-left bg-surface text-label text-warning-ink [transform:scale(calc(1/var(--zoom,1)))]"
                  >
                    Stale
                  </Badge>
                )}
                {previewSize !== 'tiny' &&
                  !snapshotUrl &&
                  !historical &&
                  !livePicture &&
                  (compactPreview || (!missing && !(keepMount && mountSlot))) && (
                    <div className="pointer-events-none absolute inset-0 z-[2] grid place-items-center overflow-hidden text-label text-ink">
                      <span
                        data-mount-preview-word
                        className="whitespace-nowrap [transform:scale(calc(1/var(--zoom,1)))]"
                      >
                        {missing
                          ? missingPreviewWord[missing]
                          : readOnly
                            ? 'Waiting'
                            : keepMount && mountSlot
                              ? 'Drawing'
                              : 'Queued'}
                      </span>
                    </div>
                  )}
                {loadingLayers && !compactPreview && (
                  <Badge
                    shape="pill"
                    role="status"
                    className={cn('pointer-events-none absolute left-2 top-2 z-[6] origin-top-left', COUNTER_SCALE)}
                  >
                    {t('preview.loadingLayers')}
                  </Badge>
                )}
              </div>
            ) : externalFrame ? (
              <div data-testid="external-renderer-surface" className="relative size-full">
                <img
                  data-testid="external-renderer-image"
                  src={renderComposeDataUrl(externalFrame.renderPngBase64)}
                  alt={frame.name}
                  draggable={false}
                  className="block size-full select-none object-contain"
                />
                <div data-testid="external-renderer-hit-overlay" className="pointer-events-none absolute inset-0" />
              </div>
            ) : (
              <>
                {imageShown && (
                  /* a resized image drawn here while its own document waits: the same
                     picture in the same box, laid out by the surface at once */
                  <img
                    src={imageShown.src}
                    alt=""
                    draggable={false}
                    className="pointer-events-none absolute block max-w-none"
                    style={{
                      ...imageShown.style,
                      ...imageBoxStyle(imageShown.box),
                      ...(imageShown.box.fit
                        ? { objectFit: imageShown.box.fit as React.CSSProperties['objectFit'] }
                        : null),
                    }}
                  />
                )}
                {/* always there, so the iframe never moves in the DOM (that reloads
                    it): it carries the iframe out by the bleed margin */}
                <div
                  className="relative"
                  /* the margin is drawn, never pointed at: presses outside the box
                     belong to the canvas, so neither this box nor the iframe takes them */
                  style={{ left: -bleed, top: -bleed, ...(bleed ? { pointerEvents: 'none' } : null) }}
                >
                  {keepIframe && (
                    <iframe
                      ref={iframeRef}
                      className="relative block border-none bg-transparent"
                      data-bleed={bleed || undefined}
                      title={frame.name}
                      {...{ [DOOP_ATTR.frame]: '' }}
                      sandbox="allow-scripts"
                      srcDoc={FRAME_BOOTSTRAP}
                      /* The world is laid out at CSS zoom k (Stage), which an iframe
                       passes into its document. Chromium takes it as pixel density:
                       the document keeps its design-px viewport and rasterizes at
                       k×, even out of process, where a transform on this element
                       would only stretch a 1× raster. WebKit instead lays the
                       document out at the zoomed width, so there the zoom is undone
                       here (keeping viewport, vh/vw, media queries and runtime rects
                       in design px) and the scale restores the box. */
                      style={{
                        width: frame.width + 2 * bleed,
                        height: frame.height + 2 * bleed,
                        ...(imageShown ? { opacity: 0 } : null),
                        /* while editing, the document takes the pointer back */
                        ...(bleed ? { pointerEvents: editing ? 'auto' : 'none' } : null),
                        ...(FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY
                          ? null
                          : { zoom: counterZoom(layoutZoom), transform: `scale(${layoutZoom})` }),
                        transformOrigin: '0 0',
                        /* Chromium paints an opaque backdrop behind an iframe whose
                         colour scheme differs from its document's; the page's dark
                         scheme reaches this element by inheritance while a
                         standalone element's document is light, so a shape on the
                         dark canvas sat on a white square */
                        ...(isCanvasElement(frame.html) ? { colorScheme: 'light' } : null),
                      }}
                    />
                  )}
                </div>
                {/* a standalone element is see-through: the paper's grid shows */}
                {!isCanvasElement(frame.html) && <PixelGrid layoutZoom={layoutZoom} />}
                {/* The stored preview stands in while the frame is culled (far, small or over the live cap),
                    and covers a live frame until its runtime is ready, so zooming in swaps in place with no
                    jump or blank. Same box as the iframe: the surface is absolute inset-0. */}
                {/* a drag's stand-in copy (ephemeral) has no stored preview: asking for one is a request for a frame the server never saw */}
                {frame.html && (!keepIframe || !runtimeReady) && !ephemeralFrames.has(frame.id) && (
                  <div
                    className={cn('pointer-events-none absolute inset-0', !isCanvasElement(frame.html) && 'bg-white')}
                  >
                    <FramePreview frameId={frame.id} empty={null} quietFail={keepIframe} />
                  </div>
                )}
                {!frame.html && (
                  <div className="absolute inset-0 grid place-items-center bg-[repeating-linear-gradient(45deg,transparent_0_10px,rgba(28,26,21,0.025)_10px_20px)] text-body text-ink-faint">
                    empty frame — add HTML
                  </div>
                )}
              </>
            )}
            {/* shield keeps pointer events on the canvas, not the iframe;
            lifted while editing so clicks land in the editable document,
            but not under a file drag, whose drop belongs to the canvas */}
            {(mountUrl
              ? !mountInteract || panMode || fileDragging
              : !editing || panMode || fileDragging || !editsText) && (
              <div data-testid={mountUrl ? 'mount-pointer-shield' : undefined} className="absolute inset-0" />
            )}
            {/* Comment and Arrow on a mount frame: a click picks the layer, a drag boxes a region
                or points an arrow — nothing is written into the mount's document */}
            {mountUrl && (tool === 'comment' || tool === 'arrow') && canComment && !panMode && !fileDragging && (
              <MountAnnotationSurface
                frame={frame}
                tool={tool}
                toDesign={(clientX, clientY, el) =>
                  designPoint({ clientX, clientY } as React.MouseEvent, el, frame.rotation)
                }
                onGesture={(gesture) => beginGuarded.current(gesture)}
              />
            )}
          </div>
          {/* everything drawn over the frame rather than in it: selection ring,
              element outlines, grips, comments and the text formatting bar. While
              the frame is selected the layer stacks above every frame, so a
              layer in front of this one never hides what is being worked on */}
          <div
            data-frame-chrome=""
            className="pointer-events-none absolute inset-0"
            style={{ zIndex: lifted ? SELECTION_CHROME_Z : undefined }}
          >
            {comparing && <MountCompareOverlay frameId={frame.id} onClose={() => setCompareUrl(null)} />}
            {mountUrl && soleSelected && !stream && (
              <MountControlBar frameId={frame.id} comparing={comparing} onCompare={toggleCompare} />
            )}
            {mountUrl && !hidden && <SameScreenOutline frameId={frame.id} />}
            {mountUrl && !hidden && !stream && <SameScreenChip frameId={frame.id} />}
            {/* the frame's selection ring (not over an agent's stream, which has
              its own): two screen pixels straddling its edge, so on the pixel
              grid it runs down the middle of the edge's line */}
            {/* a picked element inside the frame is the selection: the frame
              keeps no ring of its own then, as its grips go too */}
            {selected &&
              !hideSelectInspection &&
              (!wantedSel || shellPicked) &&
              !pathEdit &&
              !cropEdit &&
              !stream &&
              !shapeMoving && (
                <div
                  data-frame-selection=""
                  className="pointer-events-none absolute inset-0 outline-solid outline-brand"
                  style={{ outlineWidth: 'calc(2px / var(--zoom, 1))', outlineOffset: 'calc(-1px / var(--zoom, 1))' }}
                />
              )}
            {/* the element's hover and selection furniture: outlines, grips and
              the size badge sit outside the surface, whose overflow clips the
              document to the frame, so a layer wider or taller than its frame
              is outlined in full while its content stays clipped. The layer
              covers the surface, where the document starts, so a rect in
              design px lands on the element it measures */}
            <div data-element-furniture="" className="pointer-events-none absolute inset-0">
              {mountUrl && !comparing && (
                <div className="absolute inset-0" style={{ zoom: mountFit === 1 ? undefined : mountFit }}>
                  <MountOverlay frameId={frame.id} />
                </div>
              )}
              {frameCommentHover && (
                <div
                  data-frame-comment-hover=""
                  className="pointer-events-none absolute inset-0 z-[4] bg-[rgba(60,130,246,0.06)] shadow-[inset_0_0_0_calc(1px/var(--zoom,1))_#3c82f6]"
                />
              )}
              {/* above the selection outline (z-[3]), or that outline covers the
              hovered element's tag */}
              {/* a followable link under the held chord: the link's own box in
                brand, in place of the layer hover, so it reads as a link */}
              {linkHovered && hover?.linkRect && (
                <div
                  data-link-outline=""
                  className="pointer-events-none absolute z-[4] rounded-mark bg-[color-mix(in_srgb,var(--brand)_8%,transparent)] shadow-[0_0_0_calc(1.5px/var(--zoom,1))_var(--brand)]"
                  style={{
                    left: hover.linkRect.x,
                    top: hover.linkRect.y,
                    width: hover.linkRect.width,
                    height: hover.linkRect.height,
                  }}
                />
              )}
              {hover &&
                hoverRect &&
                !linkHovered &&
                !hoverOnSelected &&
                !editing &&
                !pathEdit &&
                !cropEdit &&
                !dragging &&
                !elementMove.moving &&
                !resizing && (
                  <>
                    {/* the wash stays inside the frame: a root element taller or
                    wider than its frame (a page whose content runs past the
                    artboard) would otherwise tint the canvas around it, which
                    reads as the whole canvas being selected. The hairline and
                    tag below stay unclipped like the selection outline */}
                    <div className="pointer-events-none absolute inset-0 z-[4] overflow-hidden">
                      <div
                        data-hover-wash=""
                        className="absolute bg-[rgba(60,130,246,0.06)]"
                        style={{
                          left: hoverRect.x,
                          top: hoverRect.y,
                          width: hoverRect.width,
                          height: hoverRect.height,
                        }}
                      />
                    </div>
                    <div
                      data-hover-outline=""
                      className="pointer-events-none absolute z-[4] shadow-[inset_0_0_0_calc(1px/var(--zoom,1))_#3c82f6]"
                      style={{
                        left: hoverRect.x,
                        top: hoverRect.y,
                        width: hoverRect.width,
                        height: hoverRect.height,
                      }}
                    >
                      <span
                        className={cn(
                          'absolute top-0 left-0 whitespace-nowrap px-1.5 py-[3px] text-micro/none font-semibold text-white [font-family:ui-monospace,monospace]',
                          hoverRect.y < 18
                            ? 'origin-top-left rounded-br-tag [transform:translateY(0)_scale(min(calc(1/var(--zoom,1)),2.4))]'
                            : 'origin-bottom-left rounded-tag rounded-bl-none [transform:translateY(-100%)_scale(min(calc(1/var(--zoom,1)),2.4))]',
                        )}
                        /* the element selection's blue, which no token carries */
                        style={{ backgroundColor: '#3c82f6' }}
                      >
                        {hover.tag}
                      </span>
                    </div>
                  </>
                )}
              {probe &&
                !mountUrl &&
                !hideSelectInspection &&
                probe.selector !== FRAME_COMMENT_SELECTOR &&
                probe.selector !== shellSel &&
                selected &&
                !editing &&
                !pathEdit &&
                !cropEdit &&
                !dragging &&
                !elementMove.moving && (
                  <div
                    data-element-outline=""
                    /* a one-pixel hairline, the way Paper outlines a selection */
                    className="pointer-events-none absolute z-[3] shadow-[inset_0_0_0_calc(1px/var(--zoom,1))_#3c82f6]"
                    /* on the element's own box, turned with it */
                    style={selectionBox(probe.rect, probe.rotation, probe.box)}
                  />
                )}
              {/* the text being edited wears the same hairline, grips aside: one
              look for a selected element, in or out of a text edit */}
              {editing && activeHit && (
                <div
                  data-editing-outline=""
                  className="pointer-events-none absolute z-[3] shadow-[inset_0_0_0_calc(1px/var(--zoom,1))_#3c82f6]"
                  style={{
                    left: activeHit.rect.x,
                    top: activeHit.rect.y,
                    width: activeHit.rect.width,
                    height: activeHit.rect.height,
                  }}
                />
              )}
              {selected &&
                !hideSelectInspection &&
                !editing &&
                !pathEdit &&
                !cropEdit &&
                !dragging &&
                !elementMove.moving &&
                picked
                  .filter((selector) => selector !== probe?.selector)
                  .map((selector) => {
                    const rect = pickRects[selector]
                    return (
                      rect && (
                        <div
                          key={selector}
                          data-picked-element=""
                          className="pointer-events-none absolute z-[3] shadow-[inset_0_0_0_calc(1px/var(--zoom,1))_#3c82f6]"
                          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
                        />
                      )
                    )
                  })}
              {/* the grips: only where a drag can change the box, and never on
              a locked layer or frame, or under the Comment tool — nor on a
              multi-element pick, where a drag would size only one */}
              {furnitureShown && probe && (
                <ElementResizeHandles
                  frame={frame}
                  selector={probe.selector}
                  geometry={{ rect: probe.rect, rotation: probe.rotation ?? 0, box: probe.box ?? probe.rect }}
                  onGeometry={(g: ElementGeometry) =>
                    setProbeState((p) => (p && p.selector === probe.selector ? { ...p, ...g } : p))
                  }
                  onResizing={(on) => {
                    if (on) clearHover()
                    setResizing(on)
                  }}
                />
              )}
            </div>
            {/* someone else just changed this frame: their highlight, the remote
              editor's outline in their colour, fading out. Outside the body,
              whose overflow would clip an outline. */}
            {flash && (
              <div
                /* the selection ring's own geometry, in the editor's colour */
                className="pointer-events-none absolute inset-0 outline-solid outline-[var(--editing-color)] animate-[fade-out_1.2s_ease-out_forwards]"
                style={
                  {
                    '--editing-color': flash.color,
                    outlineWidth: 'calc(2px / var(--zoom, 1))',
                    outlineOffset: 'calc(-1px / var(--zoom, 1))',
                  } as React.CSSProperties
                }
              />
            )}

            {/* element comments: pins + composer, and the text formatting bar
          while editing, all in frame coords. They anchor to the probed
          element normally, and to the actively edited element in edit mode. `data-comment-ui`: the
          Comment tool's cursor is forced over the whole stage except inside
          the comment UI, which keeps its own cursors. */}
            {mountUrl && (
              <MountAnnotationOverlays
                frame={frame}
                comments={comments}
                shown={commentsOn}
                openId={openThread}
                hoverId={hoverCallout}
              />
            )}
            {mountUrl && composing && probe?.annotation && probe.annotation.kind !== 'layer' && (
              <AnnotationShape frame={frame} annotation={probe.annotation} draft />
            )}
            {(() => {
              const anchor = editing ? activeHit : probe
              return (
                <div data-comment-ui className="pointer-events-none absolute inset-0">
                  {comments.map((c) => {
                    const pos = isFrameComment(c)
                      ? { x: c.x, y: c.y }
                      : c.sourceRef && externalFrame
                        ? c.x !== undefined && c.y !== undefined
                          ? { x: c.x, y: c.y }
                          : (() => {
                              const r = sourceRefDisplayRect(c.sourceRef, frame.width, frame.height)
                              return { x: r.x, y: r.y }
                            })()
                        : elementCommentPosition(c, pinPos[c.id])
                    const open = openThread === c.id
                    if (!pos || (!pinsShown && !open && draggedPin !== c.id)) return null
                    const replies = frameComments.filter((r) => r.parentId === c.id).reverse() // store is newest-first
                    const thread: [ElementComment, ...ElementComment[]] = [c, ...replies.sort((a, b) => a.at - b.at)]
                    return (
                      <CommentPin
                        key={c.id}
                        thread={thread}
                        open={open}
                        left={pos.x}
                        top={pos.y}
                        onHover={(over) => setHoverCallout(over ? c.id : null)}
                        onToggle={() => {
                          if (open && parkedDraft) return resumeDraft()
                          if (!open) parkDraft()
                          setProbe(null)
                          setComposing(false)
                          setOpenThread(open ? null : c.id)
                        }}
                      >
                        <CommentThread
                          thread={thread}
                          onReply={(text, mentions) =>
                            api
                              .replyComment(c.id, text, mentions)
                              .then(() => posthog.capture('element_comment_replied'))
                              .catch((err) => {
                                /* the wall explains a hit limit; anything else
                                 surfaces in the thread so the draft survives */
                                if (isResidentLimit(err)) useStore.getState().setLimitWall(true)
                                throw err
                              })
                          }
                          onResolve={() => {
                            api
                              .resolveComment(c.id)
                              .then(() => posthog.capture('element_comment_resolved'))
                              .catch(console.error)
                            /* the thread is done with: an annotation draft set aside for it comes back */
                            if (parkedDraft) resumeDraft()
                            else setOpenThread(null)
                          }}
                          onRetry={(id) =>
                            api.retryComment(id).catch((err) => {
                              if (isResidentLimit(err)) useStore.getState().setLimitWall(true)
                              else console.error(err)
                            })
                          }
                        />
                      </CommentPin>
                    )
                  })}

                  {anchor &&
                    !hideSelectInspection &&
                    (composing ? editing || !multiPick : editing) &&
                    selected &&
                    !contextMenuOpen &&
                    !elementMove.moving &&
                    (() => {
                      /* a mount frame's live selection moves with the mount; the box the probe saw may be stale */
                      const activeRect = liveMountSelectedBounds
                        ? scaleMountBounds(liveMountSelectedBounds, mountFit)
                        : anchor.rect
                      return (
                        <div
                          data-testid="element-action-popup"
                          className={cn('pointer-events-auto absolute z-[7] origin-top-left', POPOVER_SCALE)}
                          style={{
                            left: Math.min(
                              Math.max(composing ? (anchor.point?.x ?? activeRect.x) : activeRect.x, 4),
                              Math.max(4, frame.width - 60),
                            ),
                            top: Math.max(composing ? (anchor.point?.y ?? activeRect.y) : activeRect.y, 2),
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                        >
                          {!composing ? (
                            <div className="flex w-fit rounded-control bg-ink p-1 shadow-pop">
                              <TextFormatToolbar
                                state={textFormat}
                                onFormat={(command) => {
                                  posthog.capture('text_formatted', { command })
                                  postToFrame(iframeRef.current?.contentWindow, { type: 'doop:text-format', command })
                                }}
                              />
                            </div>
                          ) : (
                            <CommentComposer
                              key={anchor.draftId ?? 'anchor'}
                              initialText={composePrefill}
                              onChange={(text) => {
                                composeText.current = text
                                publishHeld.current()
                              }}
                              sourceRef={anchor.sourceRef}
                              placeholder={
                                anchor.selector === FRAME_COMMENT_SELECTOR ? t('stage.commentOnFrame') : undefined
                              }
                              onSubmit={(text, _mentions, latest) => {
                                /* Keep the clicked point until the element moves. If the
                                   element cannot be found in saved HTML, use a frame pin. */
                                return api
                                  .addComment(frame.id, commentPayload(anchor, text))
                                  .then(() => {
                                    posthog.capture('element_comment_created')
                                    /* the composer (and an annotation's shape) closes only once the
                                       comment landed, and only if it still holds what was sent: a
                                       rejected post keeps the text for a retry, and text typed or a
                                       new annotation begun meanwhile is a draft of its own */
                                    if (anchor.draftId !== undefined) {
                                      /* the draft's own text lives here, not in the composer that sent it:
                                         that one may be long gone (a thread was opened and closed) */
                                      setParkedDraft((p) =>
                                        p && p.probe.draftId === anchor.draftId && p.text === text ? null : p,
                                      )
                                      if (liveAnchor.current?.draftId !== anchor.draftId) return
                                      if (composeText.current !== text) return
                                    } else if (latest() !== text) return
                                    if (editing) setComposing(false)
                                    else closePopovers()
                                  })
                                  .catch((err) => {
                                    /* an @mention past the free tier raises the wall */
                                    if (isResidentLimit(err)) useStore.getState().setLimitWall(true)
                                    else console.error(err)
                                    throw err
                                  })
                              }}
                              onCancel={() => (editing ? setComposing(false) : closePopovers())}
                            />
                          )}
                        </div>
                      )
                    })()}
                </div>
              )
            })()}

            {/* the frame's grips: only with Select, and never over a picked
              element's own grips, which sit under this layer */}
            {soleSelected &&
              tool === 'select' &&
              (!wantedSel || shellPicked) &&
              !elementMove.moving &&
              !shapeMoving &&
              !frame.locked &&
              !shellLocked &&
              !readOnly &&
              !pathEdit &&
              !cropEdit &&
              !editing && (
                <FrameResizeHandles
                  rotation={frame.rotation ?? 0}
                  onStart={(e, handle) => startDrag(e, 'resize', false, false, false, handle)}
                  onRotateStart={startRotate}
                />
              )}
            {elementMove.preview}
            {pathEdit && <PathEditor frame={frame} initial={pathEdit} onClose={closePathEdit} />}
            {cropEdit && <ImageCropEditor frame={frame} initial={cropEdit} onClose={closeCropEdit} />}
          </div>
        </div>
      </ContextMenuTrigger>
      {menuTarget === 'frame' ? (
        <FrameContextMenu
          frame={frame}
          at={menuAt}
          element={menuElement ?? undefined}
          onCompare={mountUrl ? toggleCompare : undefined}
        />
      ) : (menuProbe && menuProbe.html !== frame.html) ||
        (typeof menuTarget === 'object' && menuTarget.html !== frame.html) ? (
        <ContextMenuContent>
          <ContextMenuItem disabled>{t('stage.frameChanged')}</ContextMenuItem>
        </ContextMenuContent>
      ) : menuTarget === 'loading' ? (
        <ContextMenuContent>
          <ContextMenuItem disabled>{t('stage.findingElement')}</ContextMenuItem>
        </ContextMenuContent>
      ) : (
        <ElementContextMenu frame={frame} selector={menuTarget.selector} hit={menuTarget.hit} />
      )}
    </ContextMenu>
  )
})
