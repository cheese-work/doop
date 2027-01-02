import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from 'react'
import { MountPreview, type MountLiveState, type PreviewMode } from './MountPreview'
import { detectMountUrl } from '../lib/neutralMountBridge'
import { useComposedFrame } from '../lib/frameCompose'
import type { ElementComment, Frame } from '../../shared/types'
import { formFactorSize, PIN_SIZE } from '../lib/mountPreview'
import { DOOP_ATTR } from '../../shared/doopAttrs'
import {
  defaultOverlay,
  opensOverlay,
  overlaySettings,
  type Interaction,
  type OverlaySettings,
  type SideButtonStep,
  type ProtoTransition,
} from '../../shared/prototype'
import { canCommentOpenCanvas, useStore } from '../lib/store'
import { isDesktopShell } from '../lib/shell'
import { takeSideButtons } from '../lib/sideButtons'
import { pressedKey } from '../lib/keys'
import { frameHtmlReady } from '../lib/pages'
import { showFrames } from '../lib/ws'
import { api } from '../lib/api'
import { commentPayload, frameCommentAnchor, type CommentAnchorHit } from '../lib/commentPayload'
import { CommentComposer } from './CommentPopovers'
import { Button } from './ui/button'
import { posthog } from '../lib/posthog'
import { FRAME_BOOTSTRAP } from '../lib/frameRuntime'
import { serveAssetRequest } from '../lib/frameAssets'
import { askFrameWindow, onFrameMessage, postToFrame } from '../lib/frameBridge'
import type { FrameMessage, RuntimePortMessage } from '../frame-runtime/protocol'
import {
  fitScale,
  historyStep,
  isProtoScaling,
  jumpTargets,
  overlayPlacement,
  pagerPlace,
  protoHistoryState,
  readProtoHistory,
  readProtoScaling,
  sanitizeInteraction,
  sanitizeRect,
  saveProtoScaling,
  sideButtonMove,
  screenLayout,
  transitionFrames,
  type PagerPlace,
  type ProtoScaling,
  type ScreenLayout,
  type StageBox,
} from '../lib/prototypePlayer'
import { prototypePath } from '../lib/prototype'
import { ScreenNavTaps } from './ScreenNavTaps'
import { IconButton } from './ui/icon-button'
import { cn } from '@/lib/utils'
import { Pressable } from './ui/pressable'
import { PrototypeComments } from './PrototypeComments'
import { CommentThreadLayer } from './FrameLabelLayer'
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CommentIcon,
  ExportIcon,
  HistoryIcon,
  HotspotIcon,
  ScalingIcon,
  XIcon,
} from './ui/icons'
import {
  DropdownMenu,
  DropdownMenuCaption,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { t as translate, useT } from '@/lib/i18n'

/* One screen on the player's history stack: the frame it shows and how it
   arrived, so Back can play that transition in reverse. The key is unique per
   visit — going back mounts a fresh document, as a reload of that page would.
   The depth is the screen's position in the flow (0 for the start), which the
   browser history entries carry too, so a popstate knows where it landed even
   when a screen repeats. */
interface Entry {
  key: number
  frameId: string
  transition: ProtoTransition
  duration: number
  depth: number
  /** an overlay: where it opens and how it closes */
  overlay?: OverlaySettings
  /** an anchored overlay: its top-left in the base screen's design px */
  anchor?: { x: number; y: number }
}

/* a navigation in flight: both screens are mounted until it settles */
interface Move {
  from: Entry
  to: Entry
  transition: ProtoTransition
  duration: number
  back: boolean
  ready: boolean
}

const MAX_HISTORY = 50
const EASING = 'cubic-bezier(0.2, 0.7, 0.2, 1)'
/* a hair of the frame's own canvas around an overlay, so its edge reads */
const OVERLAY_FIT = 0.94

/**
 * The prototype player: the frame fills the viewport (letterboxed, scaled to
 * fit) and its interactions run. Each frame's runtime reports triggers as
 * `doop:proto-action`; the player keeps the history stack, the overlays and
 * the transitions, which animate two stacked iframes. Frames stay live: an
 * edit streaming into one re-renders here as it does on the canvas.
 *
 * `onClose` set: presenting over the editor — Esc (with nothing else to
 * close) exits. `syncUrl`: the full-page route — each navigation is a browser
 * history entry, so the browser's Back and Forward walk the flow.
 */
export function PrototypePlayer({
  startFrameId,
  onClose,
  syncUrl = false,
  screenFlow = false,
}: {
  startFrameId: string
  onClose?: () => void
  syncUrl?: boolean
  screenFlow?: boolean
}) {
  const frames = useStore((s) => s.canvas?.frames)
  const canvasId = useStore((s) => s.canvas?.id)
  const frameById = useCallback((id: string) => frames?.find((f) => f.id === id), [frames])
  const t = useT()

  /* one play of the prototype: Present on the canvas, or its own page */
  useEffect(() => {
    posthog.capture('prototype_played', { via: syncUrl ? 'prototype_page' : 'present' })
  }, [syncUrl])

  const seq = useRef(0)
  const nextKey = () => ++seq.current
  const [stack, setStackState] = useState<Entry[]>(() => {
    /* a reload of the full page opens on an entry the player wrote: it keeps
       its depth, which says how many screens the history holds behind it */
    const opened = syncUrl ? readProtoHistory(history.state) : null
    const depth = opened?.frameId === startFrameId ? opened.depth : 0
    return [entryFor(startFrameId, 0, 'instant', 0, depth)]
  })
  const [overlays, setOverlaysState] = useState<Entry[]>([])
  const [move, setMoveState] = useState<Move | null>(null)
  const [readyOverlays, setReadyOverlays] = useState<ReadonlySet<number>>(() => new Set())
  const [mountStatus, setMountStatus] = useState<Record<number, { src: string; state: MountLiveState }>>({})
  const [notice, setNotice] = useState<string | null>(null)
  /* the handlers below run from message listeners: they read the latest
     state through these refs, written together with the state */
  const stackRef = useRef(stack)
  const overlaysRef = useRef(overlays)
  const moveRef = useRef(move)
  const setStack = (next: Entry[]) => {
    stackRef.current = next
    setStackState(next)
  }
  /* closing an overlay that holds the focus drops it on the page: the
     screen it uncovers takes it back (see ProtoScreen) */
  const focusHandoff = useRef(false)
  const setOverlays = (next: Entry[]) => {
    if (next.length < overlaysRef.current.length && screenHasFocus()) focusHandoff.current = true
    overlaysRef.current = next
    setOverlaysState(next)
  }
  const setMove = (next: Move | null) => {
    moveRef.current = next
    setMoveState(next)
  }
  const running = useRef<Animation[]>([])
  const wrappers = useRef(new Map<number, HTMLDivElement>())
  const windows = useRef(new Map<number, Window>())
  /* what letting go of a press undoes: the overlay or the navigation it
     opened, by the key of the entry it made — once the flow has moved past
     that entry there is nothing left to undo */
  const pressRevert = useRef<{ action: 'overlay' | 'navigate'; key: number } | null>(null)
  const noticeTimer = useRef<number | null>(null)

  /* the screens' box, not the window: the desktop shell's tab strip (and the
     impersonation banner) take the top of the window, and the player's bar
     sits above the screens. Null until measured: no screen is laid out on a
     guess (the layout effect measures before the first paint) */
  const stageRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState<{ w: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = () => setViewport({ w: stage.clientWidth, h: stage.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  /* Present shows the screen and one control bar; Comments open and close from the same button */
  const [commentsOpen, setCommentsOpen] = useState(false)
  const commentsButton = useRef<HTMLButtonElement>(null)
  const comments = useStore((s) => s.comments)
  /* a mounted screen's preview: Interact or Inspect, and the size it is laid out at (this player only) */
  const [mountMode, setMountMode] = useState<PreviewMode>('interact')
  const [formFactor, setFormFactor] = useState<string | null>(null)
  const [controlsEl, setControlsEl] = useState<HTMLDivElement | null>(null)
  const [controlsHeight, setControlsHeight] = useState(0)
  const [sideEl, setSideEl] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (!controlsEl) return
    const measure = () => setControlsHeight(controlsEl.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(controlsEl)
    return () => observer.disconnect()
  }, [controlsEl])
  /* comment mode (C, or the toolbar's bubble): clicks on the screen pin
     comments instead of playing the prototype */
  const canComment = useStore(canCommentOpenCanvas)
  /* RC-196: a comment added from the Comments panel (behind PRESENT_COMMENTS) */
  const [newComment, setNewComment] = useState<NewComment>(null)
  const [commenting, setCommentingState] = useState(false)
  const commentingRef = useRef(false)
  const setCommenting = (next: boolean) => {
    commentingRef.current = next
    setCommentingState(next)
  }
  /* a viewer who loses comment access mid-way leaves comment mode with it */
  const commentsOn = commenting && canComment
  const [threadLayer, setThreadLayer] = useState<HTMLDivElement | null>(null)
  /* a click on the player around the screens hides its bar and pager, as
     Figma's does, and the next one brings them back; they keep their room,
     so the screens neither move nor rescale */
  const [chromeHidden, setChromeHidden] = useState(false)

  const [scaling, setScalingState] = useState(readProtoScaling)
  const setScaling = (next: ProtoScaling) => {
    saveProtoScaling(next)
    setScalingState(next)
  }
  useLayoutEffect(() => {
    for (const el of wrappers.current.values()) el.scrollTo(0, 0)
  }, [scaling])

  function entryFor(
    frameId: string,
    key: number,
    transition: ProtoTransition = 'instant',
    duration = 0,
    depth = 0,
  ): Entry {
    return { key, frameId, transition, duration, depth }
  }

  function flash(message: string) {
    setNotice(message)
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2400)
  }

  /* a navigation that starts while another animates snaps that one to its end */
  function settle() {
    const anims = running.current
    running.current = []
    for (const a of anims) a.cancel()
    if (moveRef.current) setMove(null)
  }

  function navigate(frameId: string, transition: ProtoTransition, duration: number) {
    if (!frameById(frameId)) return flash(translate('panels.protoScreenGone'))
    settle()
    const current = stackRef.current
    const from = current.at(-1)!
    const to = entryFor(frameId, nextKey(), transition, duration, from.depth + 1)
    setOverlays([])
    setStack([...current, to].slice(-MAX_HISTORY))
    setMove({ from, to, transition, duration, back: false, ready: false })
    if (syncUrl) history.pushState(protoHistoryState(frameId, to.depth), '', prototypeUrl(frameId))
  }

  /* the browser's history moved somewhere other than one screen back: show
     that screen at that depth, keeping the screens before it */
  function jumpTo(frameId: string, depth: number) {
    if (!frameById(frameId)) return flash(translate('panels.protoScreenGone'))
    settle()
    const kept = stackRef.current.filter((e) => e.depth < depth)
    setOverlays([])
    setStack([...kept, entryFor(frameId, nextKey(), 'instant', 0, depth)].slice(-MAX_HISTORY))
  }

  function prototypeUrl(frameId: string) {
    return canvasId ? `${prototypePath(canvasId, frameId)}${screenFlow ? '&flow=1' : ''}` : location.pathname
  }

  /* Back pops one screen; with the browser's history in play the popstate
     handler does it, so both stay in step */
  function back(fromHistory = false) {
    /* overlays are not history entries: the browser's Back leaves the screen */
    if (!fromHistory && overlaysRef.current.length) return closeOverlay()
    const current = stackRef.current
    if (current.length < 2) return
    if (syncUrl && !fromHistory) return history.back()
    settle()
    const from = current.at(-1)!
    const prev = current.at(-2)!
    if (!frameById(prev.frameId)) return flash(translate('panels.protoScreenGone'))
    const to = { ...prev, key: nextKey() }
    setOverlays([])
    setStack([...current.slice(0, -2), to])
    setMove({ from, to, transition: from.transition, duration: from.duration, back: true, ready: false })
  }

  /* A mouse's Back and Forward buttons step the prototype, never the app
     around it: presenting over the editor, the browser's history is the
     pages opened before (in the desktop app, the last tab). Back closes an
     overlay, else goes one screen back; Forward only has somewhere to go on
     the full page, whose screens are history entries. Only there, in a
     browser, does Back on the first screen leave, as its Back button does
     (sideButtonMove has the rule). */
  function sideStep(direction: SideButtonStep) {
    const step = sideButtonMove(direction, {
      depth: stackRef.current.at(-1)?.depth ?? 0,
      overlay: overlaysRef.current.length > 0,
      history: syncUrl,
      shell: isDesktopShell(),
    })
    if (step === 'back') back()
    else if (step === 'history-back') history.back()
    else if (step === 'history-forward') history.forward()
  }

  /* swap: the new overlay takes the top one's place (or opens, with none
     up), and the focus the replaced one held moves into it */
  function openOverlay(i: Interaction, anchor: { x: number; y: number } | undefined, swap = false) {
    if (!frameById(i.target!)) return flash(translate('panels.protoOverlayGone'))
    /* a comment is placed on the screen under the overlay, never on it */
    setNewComment((pending) => (pending === 'place' ? null : pending))
    const entry: Entry = {
      ...entryFor(i.target!, nextKey(), i.transition, i.duration),
      overlay: overlaySettings(i),
      ...(anchor ? { anchor } : {}),
    }
    const below = swap ? overlaysRef.current.slice(0, -1) : overlaysRef.current
    if (swap && overlaysRef.current.length && screenHasFocus()) focusHandoff.current = true
    setOverlays([...below, entry])
  }

  /* The base screen's box on the stage, as its wrapper lays it out: centred,
     or from the top-left when it is larger than the stage and scrolls (a
     scroll is not followed: nothing scrolls it while an overlay covers it) */
  function baseGeometry(): { box: StageBox; scale: number } | null {
    const frame = frameById(stackRef.current.at(-1)!.frameId)
    if (!frame || !viewport) return null
    const layout = screenLayout(sized(frame), screenViewport, scaling)
    const width = Math.round(layout.width * layout.scale)
    const height = Math.round(layout.height * layout.scale)
    const centred = scaling === 'fill' || scaling === 'fit'
    /* the screen is centred in the room the bars and the side column leave it */
    const roomW = viewport.w - insets.right
    const roomH = viewport.h - insets.top - insets.bottom
    const left = centred ? (roomW - width) / 2 : Math.max(0, (roomW - width) / 2)
    const top = insets.top + (centred ? (roomH - height) / 2 : Math.max(0, (roomH - height) / 2))
    return { box: { left, top, width, height }, scale: layout.scale }
  }

  /* An anchored overlay's top-left in the base screen's design px: the
     trigger's top-left in the screen that sent it (the base screen, or an
     overlay), plus the offset. Undefined when it cannot be placed, and the
     overlay opens centred */
  function anchorFor(i: Interaction, rawRect: unknown, senderKey: number) {
    if (!opensOverlay(i.action) || overlaySettings(i).position !== 'anchor') return undefined
    const rect = sanitizeRect(rawRect)
    const iframe = wrappers.current.get(senderKey)?.querySelector('iframe')
    const stageEl = stageRef.current
    const base = baseGeometry()
    if (!rect || !iframe || !stageEl || !base || !base.scale) return undefined
    const r = iframe.getBoundingClientRect()
    const s = stageEl.getBoundingClientRect()
    const scale = iframe.offsetWidth ? r.width / iframe.offsetWidth : 1
    const { offset } = overlaySettings(i)
    return {
      x: (r.left - s.left + (rect.x + offset.x) * scale - base.box.left) / base.scale,
      y: (r.top - s.top + (rect.y + offset.y) * scale - base.box.top) / base.scale,
    }
  }

  function closeOverlay() {
    setOverlays(overlaysRef.current.slice(0, -1))
  }

  /* the start again, in place of the current browser entry (at its depth, so
     the entries behind it still read as earlier screens) */
  function restart() {
    settle()
    const depth = syncUrl ? (stackRef.current.at(-1)?.depth ?? 0) : 0
    setOverlays([])
    setStack([entryFor(startFrameId, nextKey(), 'instant', 0, depth)])
    if (syncUrl) history.replaceState(protoHistoryState(startFrameId, depth), '', prototypeUrl(startFrameId))
  }

  function run(raw: unknown, press: boolean, rect: unknown, senderKey: number) {
    const interaction = sanitizeInteraction(raw)
    if (!interaction) return
    /* any other interaction leaves a held press pending: release checks the
       entry it opened is still on top, so it cannot undo a different screen */
    perform(interaction, anchorFor(interaction, rect, senderKey))
    const overlay = opensOverlay(interaction.action)
    if (!press || (!overlay && interaction.action !== 'navigate')) return
    const opened = overlay ? overlaysRef.current.at(-1) : stackRef.current.at(-1)
    if (opened) pressRevert.current = { action: overlay ? 'overlay' : 'navigate', key: opened.key }
  }

  function perform(i: Interaction, anchor?: { x: number; y: number }) {
    switch (i.action) {
      case 'navigate':
        return navigate(i.target!, i.transition, i.duration)
      case 'overlay':
        return openOverlay(i, anchor)
      case 'swap-overlay':
        return openOverlay(i, anchor, true)
      case 'back':
        return back()
      case 'close-overlay':
        return closeOverlay()
      case 'url':
        window.open(i.target, '_blank', 'noopener,noreferrer')
        return
      case 'scroll-to':
        return // the frame scrolls itself
    }
  }

  function release() {
    const revert = pressRevert.current
    pressRevert.current = null
    if (revert?.action === 'overlay' && overlaysRef.current.at(-1)?.key === revert.key) closeOverlay()
    else if (
      revert?.action === 'navigate' &&
      !overlaysRef.current.length &&
      stackRef.current.at(-1)?.key === revert.key
    )
      back()
  }

  /* Escape: an open overlay closes first; then the screen's own key:Escape
     interaction; then, over the editor, the player itself. Comment mode
     goes before all of them: Esc leaves it as it does on the canvas */
  function escape() {
    if (newComment) return setNewComment(null)
    if (commentingRef.current && canComment) return setCommenting(false)
    if (overlaysRef.current.length) return closeOverlay()
    const win = topWindow()
    if (!win) return onClose?.()
    askKey(win, 'Escape')
      .then((handled) => !handled && onClose?.())
      .catch(console.error)
  }

  /* the one screen that takes input: the top overlay, else the screen shown */
  function topEntry(): Entry | undefined {
    return overlaysRef.current.at(-1) ?? moveRef.current?.to ?? stackRef.current.at(-1)
  }

  function topWindow(): Window | undefined {
    const top = topEntry()
    return top ? windows.current.get(top.key) : undefined
  }

  function onScreenReady(key: number) {
    const m = moveRef.current
    if (!m || m.to.key !== key) return
    if (m.transition === 'instant' || m.duration === 0) return setMove(null)
    const next = { ...m, ready: true }
    setMove(next)
    const { incoming, outgoing } = transitionFrames(m.transition, m.back)
    const options: KeyframeAnimationOptions = { duration: m.duration, easing: EASING, fill: 'both' }
    const anims = [
      incoming.length ? wrappers.current.get(m.to.key)?.animate(incoming, options) : undefined,
      outgoing.length ? wrappers.current.get(m.from.key)?.animate(outgoing, options) : undefined,
    ].filter((a): a is Animation => !!a)
    running.current = anims
    Promise.all(anims.map((a) => a.finished))
      .then(() => {
        if (moveRef.current !== next) return
        running.current = []
        setMove(null)
      })
      .catch(() => {
        /* cancelled by a newer navigation, which owns the screens now */
      })
  }

  function onOverlayReady(entry: Entry) {
    setReadyOverlays((ready) => new Set(ready).add(entry.key))
    const { incoming } = transitionFrames(entry.transition, false)
    if (incoming.length)
      wrappers.current.get(entry.key)?.animate(incoming, { duration: entry.duration, easing: EASING, fill: 'both' })
  }

  /* the latest handlers for the listeners below, which subscribe once */
  const handlers = useRef({ escape, back, jumpTo, release, topWindow, commentKey, sideStep })
  useLayoutEffect(() => {
    handlers.current = { escape, back, jumpTo, release, topWindow, commentKey, sideStep }
  })

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      /* the scaling menu and its button take their own keys (arrows, Enter,
         Escape in the menu) and stop them short of the editor themselves;
         Escape on the button still leaves the player */
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('[data-proto-menu]')) return
      /* a comment being written or answered types into its own field */
      if (target?.closest('[data-proto-comment]')) return
      if (target?.closest('[data-proto-menu-trigger]') && e.key !== 'Escape') return
      /* capture phase, and modal: no key reaches the editor underneath (an
         arrow would nudge the selected frame, Delete would remove it) */
      e.stopPropagation()
      if (e.key === 'Escape') return handlers.current.escape()
      if (e.repeat || e.metaKey || e.ctrlKey) return
      const win = handlers.current.topWindow()
      if (pressedKey(e) === 'c' && !e.altKey && !e.shiftKey && handlers.current.commentKey(win)) return
      postToFrame(win, { type: 'doop:proto-key', key: e.key })
    }
    const onUp = () => handlers.current.release()
    /* the side buttons over the player's own bar and letterbox; over a screen
       its runtime hears them and sends doop:proto-step */
    const releaseSideButtons = takeSideButtons((direction) => handlers.current.sideStep(direction))
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerup', onUp)
      releaseSideButtons()
    }
  }, [])
  useEffect(() => {
    if (!syncUrl) return
    /* the entry the player opened on records its start screen, so Back to it
       restores the start even when its URL names no frame (?page=, or none) */
    const start = stackRef.current[0]!
    history.replaceState({ ...readState(), ...protoHistoryState(start.frameId, start.depth) }, '', location.href)
    function onPop(e: PopStateEvent) {
      const target = readProtoHistory(e.state)
      if (!target) return
      const step = historyStep(stackRef.current, target)
      if (step === 'back') handlers.current.back(true)
      else if (step === 'jump') handlers.current.jumpTo(target.frameId, target.depth)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [syncUrl])

  useEffect(
    () => () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    },
    [],
  )

  /** Switch comment mode; false when this viewer may not comment. */
  function toggleComments(): boolean {
    if (!canComment) return false
    setCommenting(!commentingRef.current)
    return true
  }

  /** C: the screen's own key:c interaction goes first, as Escape's does;
   *  only a C nothing on the screen takes switches comment mode. */
  function commentKey(win: Window | undefined): boolean {
    if (!canComment) return false
    if (!win) return toggleComments()
    askKey(win, 'c')
      .then((handled) => !handled && toggleComments())
      .catch(console.error)
    return true
  }

  const flashMountHotspots = useRef<(() => void) | null>(null)
  function flashHotspots() {
    flashMountHotspots.current?.()
    for (const win of windows.current.values()) postToFrame(win, { type: 'doop:proto-hotspots' })
  }

  const current = stack.at(-1)!
  const base: { entry: Entry; role: 'from' | 'to' | 'still' }[] = move
    ? [
        { entry: move.from, role: 'from' },
        { entry: move.to, role: 'to' },
      ]
    : [{ entry: current, role: 'still' }]
  const outgoingOnTop = move ? transitionFrames(move.transition, move.back).outgoingOnTop : false
  const shownFrame = frameById((move?.to ?? current).frameId)
  const activeEntry = overlays.at(-1) ?? move?.to ?? current
  const activeFrame = frameById(activeEntry.frameId)
  const activeMountSrc = detectMountUrl(activeFrame?.html)
  const activeMount = activeMountSrc ? mountStatus[activeEntry.key] : undefined
  const baseFrame = frameById(current.frameId)
  const shownMount = !!detectMountUrl(shownFrame?.html)
  /* a new screen starts in Interact at its own size */
  const [seenFrame, setSeenFrame] = useState(current.frameId)
  if (seenFrame !== current.frameId) {
    setSeenFrame(current.frameId)
    setFormFactor(null)
    setMountMode('interact')
    setNewComment(null)
  }
  const stage = viewport ?? { w: 0, h: 0 }
  const sideOpen = commentsOpen || (shownMount && mountMode === 'inspect')
  /* a phone-width player: the side column floats over the screen, and is a bar under it while a comment is placed */
  const sideFloats = PRESENT_COMMENTS && stage.w < SIDE_WIDTH * 2
  const placeBar = commentsOpen && sideFloats && newComment === 'place'
  const mountBottomInset = Math.max(
    CHROME_BOTTOM,
    controlsEl && controlsHeight > 0 ? Math.ceil(controlsHeight) + 20 : 0,
  )
  const bottomInset = shownMount ? mountBottomInset : 0
  /* the screen fits the room the bars and the side column leave it */
  const insets = {
    top: shownMount ? 16 : 0,
    bottom: bottomInset + (placeBar ? PLACE_BAR : 0),
    right: sideOpen && !sideFloats ? SIDE_WIDTH + 24 : 0,
  }
  const screenViewport = {
    w: Math.max(1, stage.w - insets.right - (shownMount ? 32 : 0)),
    h: Math.max(1, stage.h - insets.top - insets.bottom),
  }
  const sized = (frame: Frame) =>
    detectMountUrl(frame.html) ? { ...frame, ...formFactorSize(frame, formFactor) } : frame
  const baseScale = baseFrame ? screenLayout(sized(baseFrame), screenViewport, scaling).scale : 1
  // oxlint-disable-next-line react/refs -- baseGeometry reads stackRef, which setStack writes together with the state
  const baseBox = baseGeometry()?.box ?? { left: 0, top: 0, width: stage.w, height: stage.h }
  /* an overlay against an edge sits on the part of the screen in view */
  const visibleBase: StageBox = {
    left: Math.max(0, baseBox.left),
    top: Math.max(0, baseBox.top),
    width: Math.min(stage.w, baseBox.left + baseBox.width) - Math.max(0, baseBox.left),
    height: Math.min(stage.h, baseBox.top + baseBox.height) - Math.max(0, baseBox.top),
  }
  /* a screen larger than the player scrolls from its top-left corner, except
     under Fill, which crops it around its centre (clipped, so nothing
     can scroll it, not even focus) */
  const screenPlacement =
    scaling === 'fill' || scaling === 'fit'
      ? 'place-content-center overflow-clip'
      : 'place-items-center-safe overflow-auto'
  const hasFlowTaps = screenFlow && !overlays.length && !newComment && mountMode === 'interact' && !formFactor

  const screenProps = (entry: Entry) => ({
    entry,
    frame: frameById(entry.frameId),
    /* only the screen that takes input now: a screen's switch can run a turn
       after the render that asked for it, and a step taken in between
       (the pager, pressed as the last screen appeared) left its hand-off to
       the screen it was leaving, which is switched off before it can focus */
    takeFocus: () => {
      if (!focusHandoff.current || topEntry()?.key !== entry.key) return false
      focusHandoff.current = false
      return true
    },
    register: (key: number, win: Window | null) => {
      if (win) windows.current.set(key, win)
      else windows.current.delete(key)
    },
    onMountState: (key: number, src: string, state: MountLiveState) =>
      setMountStatus((prev) =>
        prev[key]?.src === src && prev[key]?.state === state ? prev : { ...prev, [key]: { src, state } },
      ),
    /* a side button let go over a screen, the covered ones included: a press
       that began before a step can come up on the screen it left */
    onSideButton: sideStep,
    onMessage: (data: FrameMessage) => {
      /* a covered screen is switched off, but an action it sent before the
         switch reached it must not act over the screen on top */
      if (data.type === 'doop:proto-action') {
        /* while a comment is placed the screen is switched off; a tap it took before it heard so is dropped */
        if (topEntry()?.key === entry.key && newComment !== 'place')
          run(data.interaction, !!data.press, data.rect, entry.key)
      } else if (data.type === 'doop:proto-release') release()
      /* a wheel the screen had no use for scrolls the screen itself, where it
         is larger than the player: a gesture that began on the screen's own
         document never reaches this scroller by itself */
      else if (data.type === 'doop:proto-wheel') {
        const { deltaX, deltaY } = data
        if (Number.isFinite(deltaX) && Number.isFinite(deltaY))
          wrappers.current.get(entry.key)?.scrollBy(deltaX, deltaY)
      }
      /* Escape with the focus in a screen: the same overlay-first path as a
         key pressed on the player itself */
      else if (data.type === 'doop:esc') escape()
    },
  })

  return (
    <div
      /* below the shell's tab strip, by the --app-inset contract (App.tsx) */
      className="fixed inset-x-0 bottom-0 top-[var(--app-inset,0px)] z-[80] flex flex-col overflow-hidden bg-code"
      role="dialog"
      aria-label={t('panels.protoAria', { name: shownFrame?.name ?? t('panels.protoMissingLower') })}
      /* hidden, the bar and the pager keep their room, and a click there
         (where they were) brings them back: under Fill, or on a screen larger
         than the stage, there is no empty space around the screens to click */
      onClick={(e) => {
        if (chromeHidden && e.target === e.currentTarget) setChromeHidden(false)
      }}
      data-prototype-player=""
    >
      <CommentThreadLayer.Provider value={threadLayer}>
        <div
          className={cn(
            'relative z-10 flex h-10 shrink-0 items-center justify-between gap-2 border-b border-white/10 px-2 text-code-ink',
            chromeHidden && chromeOff,
          )}
          data-proto-bar=""
        >
          <div className="flex min-w-0 items-center gap-1">
            <FrameMenu
              currentId={shownFrame?.id}
              label={shownFrame?.name ?? t('panels.protoMissing')}
              /* the screen already shown: picking it again only closes an overlay over it */
              onPick={(id) => {
                if (id !== current.frameId) navigate(id, 'instant', 0)
                else if (overlays.length) setOverlays([])
              }}
            />
            <IconButton
              size="sm"
              className={playerBtn}
              aria-label={t('common.back')}
              disabled={stack.length < 2 && !overlays.length}
              onClick={() => back()}
            >
              <ArrowLeftIcon size="rail" />
            </IconButton>
            <IconButton size="sm" className={playerBtn} aria-label={t('panels.protoRestart')} onClick={restart}>
              <HistoryIcon size="rail" />
            </IconButton>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <IconButton size="sm" className={playerBtn} aria-label={t('panels.protoHotspots')} onClick={flashHotspots}>
              <HotspotIcon size="rail" />
            </IconButton>
            {canComment && (
              <IconButton
                size="sm"
                className={cn(playerBtn, commentsOn && 'bg-white/15 text-code-ink')}
                aria-label={t('panels.protoComments')}
                aria-pressed={commentsOn}
                title={t('panels.protoCommentsTitle')}
                data-proto-comments=""
                onClick={() => toggleComments()}
              >
                <CommentIcon size="rail" />
              </IconButton>
            )}
            {/* the open threads of the screen on show, listed beside it */}
            <IconButton
              ref={commentsButton}
              size="sm"
              className={playerBtn}
              aria-label={commentsOpen ? t('preview.commentsHide') : t('preview.commentsShow')}
              aria-pressed={commentsOpen}
              aria-controls="proto-comments"
              data-proto-comments-toggle=""
              on={commentsOpen}
              onClick={() => {
                setCommentsOpen((open) => !open)
                setNewComment(null)
              }}
            >
              <CommentIcon size="rail" />
            </IconButton>
            <ScalingMenu scaling={scaling} onChange={setScaling} />
            {onClose && canvasId && (
              <IconButton
                size="sm"
                className={playerBtn}
                aria-label={t('panels.protoNewTab')}
                onClick={() => window.open(prototypePath(canvasId, current.frameId), '_blank', 'noopener')}
              >
                <ExportIcon size="rail" />
              </IconButton>
            )}
            {onClose && (
              <IconButton
                size="sm"
                className={playerBtn}
                aria-label={t('panels.protoExit')}
                title={t('panels.protoExitTitle')}
                onClick={onClose}
              >
                <XIcon size="rail" />
              </IconButton>
            )}
          </div>
        </div>
        {/* the screens: everything between the bar and the pager, which never cover them */}
        <div
          ref={stageRef}
          className="relative min-h-0 flex-1 overflow-hidden"
          data-proto-stage=""
          onClick={(e) => {
            /* only the empty space around the screens: a click in a screen
               stays in its iframe, and comment threads sit in their own layer */
            const target = e.target as HTMLElement
            if (target !== e.currentTarget && !target.hasAttribute('data-proto-screen')) return
            /* a scrollable screen's wrapper: its scrollbars are not empty space */
            const { offsetX, offsetY } = e.nativeEvent
            if (offsetX >= target.clientWidth || offsetY >= target.clientHeight) return
            setChromeHidden((h) => !h)
          }}
        >
          {(viewport ? base : []).map(({ entry, role }) => {
            const frame = frameById(entry.frameId)
            const flowTaps =
              hasFlowTaps && role === 'still' && frames && frame ? (
                <ScreenNavTaps frame={frame} frames={frames} onBranch={(id) => navigate(id, 'instant', 0)} />
              ) : null
            return (
              <div
                key={entry.key}
                ref={(el) => {
                  if (el) wrappers.current.set(entry.key, el)
                  else wrappers.current.delete(entry.key)
                }}
                className={`absolute inset-0 grid ${screenPlacement}`}
                data-proto-screen={entry.frameId}
                data-proto-role={role}
                style={{
                  paddingTop: insets.top,
                  paddingBottom: insets.bottom,
                  paddingRight: insets.right,
                  zIndex: role === 'from' ? (outgoingOnTop ? 2 : 1) : role === 'to' ? (outgoingOnTop ? 1 : 2) : 1,
                  /* the incoming screen stays hidden until its document has rendered */
                  visibility: role === 'to' && !move?.ready ? 'hidden' : undefined,
                }}
              >
                <ProtoScreen
                  {...screenProps(entry)}
                  layout={frame ? screenLayout(sized(frame), screenViewport, scaling) : undefined}
                  interactive={role !== 'from' && !overlays.length && newComment !== 'place'}
                  commenting={commentsOn && role === 'still' && !overlays.length}
                  flashHotspotsRef={
                    role === 'still' && !overlays.length && newComment !== 'place' ? flashMountHotspots : undefined
                  }
                  onReady={onScreenReady}
                  onCommentPick={
                    newComment === 'place' && role === 'still' && !overlays.length
                      ? (hit) =>
                          setNewComment((pending) => (pending === 'place' ? { frameId: entry.frameId, hit } : pending))
                      : undefined
                  }
                  mount={{
                    mode: mountMode,
                    onModeChange: setMountMode,
                    formFactor,
                    onFormFactorChange: setFormFactor,
                    comments,
                    /* only the screen on show draws the controls */
                    controlsEl: role === 'from' ? null : controlsEl,
                    sideEl: role === 'from' ? null : sideEl,
                  }}
                  flowTaps={flowTaps}
                />
              </div>
            )
          })}

          {(viewport ? overlays : []).map((entry, index) => {
            const frame = frameById(entry.frameId)
            const settings = entry.overlay ?? defaultOverlay()
            /* a centred overlay fits the player; one placed against the
               screen or its trigger is drawn at the screen's own scale */
            const scale = !frame
              ? 1
              : settings.position === 'center'
                ? Math.min(baseScale, fitScale(frame, { w: stage.w * OVERLAY_FIT, h: stage.h * OVERLAY_FIT }))
                : baseScale
            const size = frame
              ? { width: Math.round(frame.width * scale), height: Math.round(frame.height * scale) }
              : { width: 0, height: 0 }
            const place = frame
              ? overlayPlacement(
                  settings.position,
                  settings.position === 'anchor' ? baseBox : visibleBase,
                  baseScale,
                  size,
                  entry.anchor,
                )
              : null
            return (
              <div
                key={entry.key}
                className={cn('absolute inset-0 z-[5]', !place && 'grid place-items-center')}
                data-proto-layer=""
              >
                {/* behind the overlay, over the rest of the stage: the scrim
                    when it has a backdrop, else a clear layer, so a click
                    outside closes it (when it says so) and never reaches the
                    covered screen */}
                <div
                  className={cn('absolute inset-0', settings.backdrop && 'bg-black/45')}
                  data-proto-scrim=""
                  data-proto-backdrop={settings.backdrop ? '' : undefined}
                  onClick={settings.closeOutside ? closeOverlay : undefined}
                />
                <div
                  ref={(el) => {
                    if (el) wrappers.current.set(entry.key, el)
                    else wrappers.current.delete(entry.key)
                  }}
                  className={cn(place ? 'absolute' : 'relative', 'shadow-pop')}
                  data-proto-overlay={entry.frameId}
                  data-proto-position={settings.position}
                  style={{
                    opacity: readyOverlays.has(entry.key) ? 1 : 0,
                    ...(place ? { left: place.left, top: place.top } : {}),
                  }}
                >
                  <ProtoScreen
                    {...screenProps(entry)}
                    layout={frame ? { width: frame.width, height: frame.height, scale } : undefined}
                    interactive={index === overlays.length - 1}
                    commenting={commentsOn && index === overlays.length - 1}
                    flashHotspotsRef={
                      index === overlays.length - 1 && readyOverlays.has(entry.key) ? flashMountHotspots : undefined
                    }
                    onReady={() => onOverlayReady(entry)}
                  />
                </div>
              </div>
            )
          })}

          {activeMountSrc && !(activeMount?.src === activeMountSrc && activeMount.state === 'ready') && (
            <ProtoMountLoading
              key={`${activeEntry.key}:${activeMountSrc}`}
              failed={activeMount?.src === activeMountSrc && activeMount.state === 'error'}
            />
          )}

          {/* the mounted screen's controls (MountPreview draws into it) */}
          <div
            ref={setControlsEl}
            className="pointer-events-none absolute inset-x-3 bottom-3 z-10 flex justify-center *:pointer-events-auto"
            data-proto-controls=""
          />
          <div
            className="pointer-events-none absolute right-3 z-10 flex flex-col gap-2 *:pointer-events-auto"
            style={
              placeBar
                ? { bottom: bottomInset + 12, width: SIDE_WIDTH }
                : { top: 12, bottom: shownMount ? CHROME_BOTTOM : 12, width: SIDE_WIDTH }
            }
          >
            <div ref={setSideEl} className="flex min-h-0 flex-col gap-2 *:max-h-full" data-proto-side="" />
            {commentsOpen && (
              <ProtoComments
                frameId={shownFrame?.id ?? null}
                comments={comments}
                canAdd={PRESENT_COMMENTS && canComment && !overlays.length}
                compact={placeBar}
                newComment={newComment}
                onNewComment={setNewComment}
                onClose={() => {
                  setCommentsOpen(false)
                  setNewComment(null)
                  commentsButton.current?.focus()
                }}
              />
            )}
          </div>

          {/* the composer and open threads: above the screens, unclipped by them */}
          <div
            ref={setThreadLayer}
            className="pointer-events-none absolute inset-0 z-[20]"
            data-proto-comment=""
            onKeyDown={(e) => e.stopPropagation()}
          />
          {notice && (
            <div className="absolute bottom-5 left-1/2 z-10 -translate-x-1/2 rounded-pill bg-black/70 px-3 py-1.5 text-body text-code-ink">
              {notice}
            </div>
          )}
        </div>
        <Pager
          frameId={(move?.to ?? current).frameId}
          hidden={chromeHidden}
          onStep={(id) => {
            /* the screen stepped to takes the keys, as one picked from the menu
               does: Enter or Space for the design never press the pager again */
            focusHandoff.current = true
            navigate(id, 'instant', 0)
          }}
        />
      </CommentThreadLayer.Provider>
    </div>
  )
}

/** Figma's ‹ n / N › under the screens: steps through the frames of the
 *  shown screen's page in reading order, as a navigation with no transition,
 *  so Back returns from a step. Not shown when there is nowhere to step. */
function Pager({ frameId, hidden, onStep }: { frameId: string; hidden: boolean; onStep: (frameId: string) => void }) {
  /* the canvas's own fields, not the canvas: presence, cursors and agent
     status change it all the time under a playing prototype */
  const id = useStore((s) => s.canvas?.id)
  const pages = useStore((s) => s.canvas?.pages)
  const frames = useStore((s) => s.canvas?.frames)
  const place = useMemo(
    () => (id && frames ? pagerPlace({ id, pages, frames }, frameId) : null),
    [id, pages, frames, frameId],
  )
  /* the strip is there whether or not there is anywhere to step, so going to
     a page of one frame, or a frame added to this one, never moves the screens */
  return (
    <div className={cn('flex h-14 shrink-0 items-center justify-center', hidden && chromeOff)} data-proto-pager="">
      {place && <PagerControls place={place} onStep={onStep} />}
    </div>
  )
}

function PagerControls({ place, onStep }: { place: PagerPlace; onStep: (frameId: string) => void }) {
  const t = useT()
  const { prev, next } = place
  return (
    <div className="flex h-10 items-center rounded-panel bg-white/10 px-1 text-code-ink">
      <IconButton
        size="md"
        className={playerBtn}
        aria-label={t('panels.protoPrevFrame')}
        disabled={!prev}
        onClick={() => prev && onStep(prev)}
      >
        <ChevronLeftIcon />
      </IconButton>
      <span className="h-5 w-px bg-white/15" />
      <span className="min-w-16 px-3 text-center text-body tabular-nums" data-proto-count="">
        {t('panels.protoCount', { index: place.index, total: place.total })}
      </span>
      <span className="h-5 w-px bg-white/15" />
      <IconButton
        size="md"
        className={playerBtn}
        aria-label={t('panels.protoNextFrame')}
        disabled={!next}
        onClick={() => next && onStep(next)}
      >
        <ChevronRightIcon />
      </IconButton>
    </div>
  )
}

const playerBtn = 'text-code-ink/80 hover:bg-white/10 hover:text-code-ink'
/* hidden UI keeps its room, so the screens stay put at the same scale */
const chromeOff = 'invisible'

/** The current screen's name, and a menu of every frame to jump to: a jump
 *  is a navigation with no transition, so Back returns from it. */
function FrameMenu({
  currentId,
  label,
  onPick,
}: {
  currentId: string | undefined
  label: string
  onPick: (frameId: string) => void
}) {
  const t = useT()
  const canvas = useStore((s) => s.canvas)
  /* worked out only while the menu shows: the canvas changes under a
     playing prototype all the time (streams, peers' edits) */
  const [open, setOpen] = useState(false)
  const groups = open && canvas ? jumpTargets(canvas) : []
  const titled = groups.length > 1
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild data-proto-menu-trigger="" onKeyDown={(e) => e.stopPropagation()}>
        <Pressable
          className="flex max-w-[220px] min-w-0 items-center gap-1 rounded-pill px-2 py-1 text-caption text-code-ink/80 hover:bg-white/10 hover:text-code-ink"
          aria-label={t('panels.protoJumpTo')}
          data-proto-frame-menu=""
        >
          <span className="truncate" data-proto-current="">
            {label}
          </span>
          <ChevronDownIcon size={12} className="shrink-0" />
        </Pressable>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        width="lg"
        align="start"
        className="z-[90] max-h-[min(70vh,480px)] overflow-y-auto"
        data-proto-menu=""
        onKeyDown={(e) => e.stopPropagation()}
        onCloseAutoFocus={(e) => {
          const screen = interactiveScreen()
          if (!screen) return
          e.preventDefault()
          screen.focus()
        }}
      >
        <DropdownMenuRadioGroup value={currentId ?? ''}>
          {groups.map(({ page, frames }, index) => (
            <Fragment key={page.id}>
              {index > 0 && <DropdownMenuSeparator />}
              {titled && <DropdownMenuCaption>{page.name}</DropdownMenuCaption>}
              {frames.map((frame) => (
                <DropdownMenuRadioItem
                  key={frame.id}
                  value={frame.id}
                  data-proto-jump={frame.id}
                  onSelect={() => onPick(frame.id)}
                >
                  <span className="truncate">{frame.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </Fragment>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/* a text action on the player's dark panels, in both themes */
const protoTextBtn = 'self-start text-code-ink hover:bg-white/10'

/* room the player's chrome takes around a screen that shows controls */
const CHROME_BOTTOM = 64
const SIDE_WIDTH = 340
/* RC-196 comments in Present, off until a browser opts in (localStorage `doop:present-comments` = `on`): off, no Add,
   no pins, no pick on the switch and no replay, and the switch is posted when it was before */
const PRESENT_COMMENTS = globalThis.localStorage?.getItem('doop:present-comments') === 'on'
const useSwitchEffect = PRESENT_COMMENTS ? useLayoutEffect : useEffect
/* the room the placing bar takes under the screen on a phone-width player */
const PLACE_BAR = 64

/** a new comment: 'place' while the next click on the screen picks its anchor, then the anchor it is written at */
type NewComment = 'place' | { frameId: string; hit: CommentAnchorHit } | null

/** The open threads on the screen on show, beside it: opened and closed from the player's Comments button. */
function ProtoComments({
  frameId,
  comments,
  canAdd,
  compact,
  newComment,
  onNewComment,
  onClose,
}: {
  frameId: string | null
  comments: readonly ElementComment[]
  /** false for a visitor who may not comment, and over an overlay */
  canAdd: boolean
  /** only the placing hint and its Cancel */
  compact: boolean
  newComment: NewComment
  onNewComment: (next: NewComment | ((pending: NewComment) => NewComment)) => void
  onClose: () => void
}) {
  const t = useT()
  const roots = comments.filter((c) => c.frameId === frameId && !c.parentId && !c.resolvedAt)
  return (
    <section
      id="proto-comments"
      className="flex min-h-0 flex-col gap-2 rounded-card bg-black/65 p-3 text-code-ink backdrop-blur-[6px]"
      aria-label={t('preview.comments')}
      data-proto-menu-trigger=""
      data-proto-comments-panel=""
    >
      {!compact && (
        <div className="flex items-center justify-between">
          <h2 className="text-label font-medium">{t('preview.comments')}</h2>
          <IconButton size="sm" className={playerBtn} aria-label={t('preview.close')} onClick={onClose}>
            <XIcon size="rail" />
          </IconButton>
        </div>
      )}
      {newComment === null && canAdd && frameId && (
        <Button
          variant="inverse"
          size="sm"
          className={protoTextBtn}
          onClick={() => onNewComment('place')}
          data-proto-comment-add=""
        >
          <CommentIcon size="rail" /> {t('preview.commentsAdd')}
        </Button>
      )}
      {newComment === 'place' && (
        <div className="flex items-center justify-between gap-2" data-proto-comment-placing="">
          <p className="text-caption text-code-ink/80">{t('preview.commentsPlace')}</p>
          <Button variant="inverse" size="sm" className={protoTextBtn} onClick={() => onNewComment(null)}>
            {t('preview.commentsCancel')}
          </Button>
        </div>
      )}
      {newComment && newComment !== 'place' && (
        <CommentComposer
          sourceRef={newComment.hit.sourceRef}
          onSubmit={(text) => {
            const sent = newComment
            return api.addComment(sent.frameId, commentPayload(sent.hit, text)).then(() => {
              posthog.capture('element_comment_created', { via: 'prototype' })
              /* only the draft sent: one started while it was on its way stays */
              onNewComment((pending) => (pending === sent ? null : pending))
            })
          }}
          onCancel={() => onNewComment(null)}
        />
      )}
      {compact ? null : roots.length === 0 ? (
        <p className="text-caption text-code-ink/70">{t('preview.commentsEmpty')}</p>
      ) : (
        <ul className="flex min-h-0 flex-col gap-2 overflow-auto">
          {roots.map((c) => {
            const replies = comments.filter((r) => r.parentId === c.id).length
            return (
              <li key={c.id} className="rounded-row bg-white/5 p-2" data-proto-comment={c.id}>
                <p className="text-caption text-code-ink/60">{c.from}</p>
                <p className="text-body whitespace-pre-wrap">{c.text}</p>
                {c.sourceRef && (
                  <p className="font-mono text-micro text-code-ink/60">
                    {c.sourceRef.file}:{c.sourceRef.line}
                  </p>
                )}
                {replies > 0 && (
                  <p className="text-caption text-code-ink/60">{t('preview.commentsReplies', { count: replies })}</p>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/* the mount's scale lives with the mounted preview; kept importable from here */
export { mountScaleStyle } from './MountPreview'

/** Viewport-anchored loading indicator for mounted screens across all scaling modes. */
function ProtoMountLoading({ failed }: { failed: boolean }) {
  const [timedOut, setTimedOut] = useState(false)
  useEffect(() => {
    if (failed) return
    const timer = window.setTimeout(() => setTimedOut(true), 15_000)
    return () => window.clearTimeout(timer)
  }, [failed])
  const isError = failed || timedOut
  return (
    <div
      data-testid="proto-mount-loading"
      role={isError ? 'alert' : 'status'}
      aria-live="polite"
      className="pointer-events-none absolute inset-0 z-[6] flex items-center justify-center"
    >
      <div className="flex items-center gap-2 rounded-pill bg-black/75 px-3.5 py-2 text-body text-code-ink shadow-pop backdrop-blur-[6px]">
        {!isError && <span aria-hidden="true" className="h-2.5 w-2.5 animate-pulse rounded-full bg-code-ink/80" />}
        <span>{isError ? 'Preview failed to load' : 'Loading preview…'}</span>
      </div>
    </div>
  )
}

/** How the player scales its screens: the two recommended choices, then
 *  the scaled ones. */
function ScalingMenu({ scaling, onChange }: { scaling: ProtoScaling; onChange: (next: ProtoScaling) => void }) {
  const t = useT()
  const pick = (value: string) => isProtoScaling(value) && onChange(value)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild data-proto-menu-trigger="" onKeyDown={(e) => e.stopPropagation()}>
        <IconButton size="sm" className={playerBtn} aria-label={t('panels.protoScaling')}>
          <ScalingIcon size="rail" />
        </IconButton>
      </DropdownMenuTrigger>
      {/* above the player, which sits over every other layer of the editor */}
      <DropdownMenuContent
        width="md"
        className="z-[90]"
        data-proto-menu=""
        onKeyDown={(e) => e.stopPropagation()}
        /* a closed menu hands the keys back to the prototype: the screen that
           takes them gets the focus; with none up, the button keeps it */
        onCloseAutoFocus={(e) => {
          const screen = interactiveScreen()
          if (!screen) return
          e.preventDefault()
          screen.focus()
        }}
      >
        <DropdownMenuRadioGroup value={scaling} onValueChange={pick}>
          <DropdownMenuCaption>{t('panels.protoScalingRecommended')}</DropdownMenuCaption>
          <DropdownMenuRadioItem value="actual">{t('panels.protoScaleActual')}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="responsive">{t('panels.protoScaleResponsive')}</DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          <DropdownMenuCaption>{t('panels.protoScalingOther')}</DropdownMenuCaption>
          <DropdownMenuRadioItem value="fit-width">{t('panels.protoScaleFitWidth')}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="fit">{t('panels.protoScaleFit')}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="fill">{t('panels.protoScaleFill')}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function readState(): Record<string, unknown> {
  const state: unknown = history.state
  return state && typeof state === 'object' ? (state as Record<string, unknown>) : {}
}
/** The screen whose turn it is to take the keys: the topmost overlay, else
 *  the base screen that is not on its way out. */
function interactiveScreen(): HTMLIFrameElement | null {
  const overlays = document.querySelectorAll<HTMLIFrameElement>('[data-prototype-player] [data-proto-overlay] iframe')
  return (
    overlays[overlays.length - 1] ??
    document.querySelector<HTMLIFrameElement>(
      '[data-prototype-player] [data-proto-screen]:not([data-proto-role="from"]) iframe',
    )
  )
}

/** Whether one of the player's screens holds the keyboard focus. */
function screenHasFocus(): boolean {
  const focused = document.activeElement
  return focused instanceof HTMLIFrameElement && !!focused.closest('[data-prototype-player]')
}

const KEY_REPLY_MS = 400

let switchRequests = 0
let probeRequests = 0

/* `doop:locate` request ids for an HTML screen's comment pins, and how often they are looked up again */
const PIN_REQ = 'proto-pin:'
const PIN_RELOCATE_MS = 1000
const NO_COMMENTS: readonly ElementComment[] = []
type Rect = { x: number; y: number; width: number; height: number }
const sameRect = (a: Rect | null | undefined, b: Rect | null) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height)

/** Offer a key to the screen's own key interactions; true when one took it. */
async function askKey(win: Window, key: string): Promise<boolean> {
  const reply = await askFrameWindow(win, 'doop:proto-key', { key }, KEY_REPLY_MS)
  return reply?.handled === true
}

/** One frame's document inside the player: boots the runtime, renders the
 *  frame's live HTML, then switches its prototype triggers on. */
function ProtoScreen({
  entry,
  frame,
  layout,
  interactive,
  takeFocus,
  register,
  onMountState,
  onReady,
  onMessage,
  mount,
  onSideButton,
  flowTaps,
  commenting,
  flashHotspotsRef,
  onCommentPick,
}: {
  entry: Entry
  frame: Frame | undefined
  /** the document's size and draw scale; undefined while the frame is gone */
  layout: ScreenLayout | undefined
  interactive: boolean
  /** true once when the overlay closed over this screen held the focus */
  takeFocus: () => boolean
  register: (key: number, win: Window | null) => void
  onMountState: (key: number, src: string, state: MountLiveState) => void
  onReady: (key: number) => void
  onMessage: (data: FrameMessage) => void
  flowTaps?: React.ReactNode
  /** a mounted screen's preview controls; an overlay has none */
  mount?: {
    mode: PreviewMode
    onModeChange: (mode: PreviewMode) => void
    formFactor: string | null
    onFormFactorChange: (id: string | null) => void
    comments: readonly ElementComment[]
    controlsEl: HTMLElement | null
    sideEl: HTMLElement | null
  }
  /** a mouse's Back or Forward button let go over this screen */
  onSideButton: (direction: SideButtonStep) => void
  /** the top screen while the viewer comments: clicks pin comments */
  commenting: boolean
  flashHotspotsRef?: Ref<() => void>
  /** set while a comment is being placed: the next click picks the element under it, not the prototype */
  onCommentPick?: (hit: CommentAnchorHit) => void
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const mountUrl = detectMountUrl(frame?.html)
  const [booted, setBooted] = useState(false)
  /* each document the runtime has shown: comment pins are located again */
  const [rendered, setRendered] = useState(0)
  const [shown, setShown] = useState(false)
  const latest = useRef({ onReady, onMessage, onSideButton, register, takeFocus, onMountState, onCommentPick })
  const t = useT()
  useLayoutEffect(() => {
    latest.current = { onReady, onMessage, onSideButton, register, takeFocus, onMountState, onCommentPick }
  })
  /* the click a comment is being placed at, while the runtime is asked what lies under it */
  const commentProbe = useRef<{ reqId: string; point: { x: number; y: number } } | null>(null)
  const picking = !!onCommentPick
  /* an HTML screen's pins: elements looked up by id again while shown (a scroll moves them); frame threads keep x, y */
  const allComments = (PRESENT_COMMENTS && mount?.comments) || NO_COMMENTS
  const pinned = allComments.filter((c) => c.frameId === frame?.id && !c.parentId && !c.resolvedAt)
  const [pinRects, setPinRects] = useState<Record<string, Rect | null>>({})
  const pinTargets = pinned.flatMap((c) => (c.elementId ? [`${c.id} ${c.elementId}`] : [])).join(',')

  /* the `doop:proto` switch this screen is waiting on, when its reply is
     also the moment the screen should take the focus */
  const focusOnSwitch = useRef<string | null>(null)
  useLayoutEffect(() => {
    const key = entry.key
    let first = true
    /* The runtime's private line (frame-runtime/channel.ts), for what the
       player acts on beyond the prototype: a side button can move the page's
       history. Handed over once, on the first ready signal, which arrives
       before the design's HTML: a later one could be a design script's,
       asking for a port of its own. */
    let port: MessagePort | null = null
    function onPortMessage(ev: MessageEvent) {
      const relay = ev.data as RuntimePortMessage | undefined
      if (relay?.event !== 'side-button') return
      if (relay.direction === 'back' || relay.direction === 'forward') latest.current.onSideButton(relay.direction)
    }
    const screenWindow = () => iframeRef.current?.contentWindow
    const unsubscribe = onFrameMessage(screenWindow, (data) => {
      const win = screenWindow()
      if (!win) return
      if (data.type === 'doop:frame-ready') {
        if (!port) {
          const channel = new MessageChannel()
          channel.port1.onmessage = onPortMessage
          port = channel.port1
          postToFrame(win, { type: 'doop:runtime-port' }, [channel.port2])
        }
        latest.current.register(key, win)
        setBooted(true)
      } else if (data.type === 'doop:assets-request') {
        void serveAssetRequest(win, (data as { urls?: unknown }).urls)
      } else if (data.type === 'doop:html-result') {
        setRendered((n) => n + 1)
        if (!first) return
        first = false
        setShown(true)
        latest.current.onReady(key)
      } else if (
        data.type === 'doop:locate-result' &&
        typeof data.reqId === 'string' &&
        data.reqId.startsWith(PIN_REQ)
      ) {
        const id = data.reqId.slice(PIN_REQ.length)
        const rect = data.rect ?? null
        setPinRects((prev) => (sameRect(prev[id], rect) && id in prev ? prev : { ...prev, [id]: rect }))
      } else if (data.type === 'doop:probe-result') {
        const picked = data as { hit?: Omit<CommentAnchorHit, 'point'> | null }
        const asked = commentProbe.current
        if (!asked || data.reqId !== asked.reqId) return
        commentProbe.current = null
        latest.current.onCommentPick?.(
          picked.hit ? { ...picked.hit, point: asked.point } : frameCommentAnchor(asked.point),
        )
      } else if (data.type === 'doop:proto-pick' && PRESENT_COMMENTS) {
        /* a click the screen got itself: placed while a comment is, else handed back to the screen */
        const { x = 0, y = 0, hit } = data as { x?: number; y?: number; hit?: Omit<CommentAnchorHit, 'point'> | null }
        const pick = latest.current.onCommentPick
        if (!pick) win.postMessage({ type: 'doop:proto-replay', x, y }, '*')
        else pick(hit ? { ...hit, point: { x, y } } : frameCommentAnchor({ x, y }))
      } else if (data.type === 'doop:proto-result') {
        if (data.reqId === focusOnSwitch.current) {
          focusOnSwitch.current = null
          iframeRef.current?.focus()
        }
      } else latest.current.onMessage(data)
    })
    return () => {
      unsubscribe()
      port?.close()
      latest.current.register(key, null)
    }
  }, [entry.key])

  /* a screen on a page this browser has not read waits for that page, so it
     never shows a blank or old copy of the frame; the page is kept here and in
     the room's memory for as long as the screen is up */
  const frameId = frame?.id
  const ready = useStore((s) => !frameId || frameHtmlReady(s, frameId))
  useEffect(() => (frameId ? showFrames([frameId]) : undefined), [frameId])
  /* the store holds the frame's source: the canvas's styles are composed in here */
  const { html } = useComposedFrame(frame?.html ?? '')
  useEffect(() => {
    /* every answer counts (see `rendered`), so this one is heard as a message, not awaited */
    if (booted && ready) postToFrame(iframeRef.current?.contentWindow, { type: 'doop:html', html, reqId: 'proto' })
  }, [booted, ready, html])

  useEffect(() => {
    const win = iframeRef.current?.contentWindow
    if (!shown || !win || !pinTargets) return
    const locate = () => {
      for (const target of pinTargets.split(',')) {
        const [id, elementId] = target.split(' ')
        const selector = `[data-doop-id="${CSS.escape(elementId!)}"]`
        postToFrame(win, { type: 'doop:locate', selector, reqId: `${PIN_REQ}${id}` })
      }
    }
    locate()
    const timer = window.setInterval(locate, PIN_RELOCATE_MS)
    return () => window.clearInterval(timer)
  }, [shown, pinTargets, html])

  useSwitchEffect(() => {
    const iframe = iframeRef.current
    if (!shown || !iframe) return
    const reqId = `proto-switch-${++switchRequests}`
    /* keys go to the focused document: take the focus over from the screen
       this one now covers, or back from the overlay that closed over it, so
       its key interactions and controls answer instead of that screen's.
       The focus moves on the runtime's reply, not now: the switch travels
       as a message, and a key pressed into a focused screen whose runtime
       had not yet heard it was dropped. */
    const focused = document.activeElement
    const handed = interactive && latest.current.takeFocus()
    const takesFocus = interactive && (handed || (screenHasFocus() && focused !== iframe))
    focusOnSwitch.current = takesFocus ? reqId : null
    postToFrame(iframe.contentWindow, {
      type: 'doop:proto',
      on: interactive,
      ...(PRESENT_COMMENTS && { pick: picking }),
      reqId,
    })
  }, [shown, interactive, picking])

  /* While a comment is placed the screen takes no keys (Space on a checkbox it kept the focus of would toggle it): it
     goes inert and the focus moves to the shield, in the commit that shows the shield, and both end with it. */
  const shieldRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const iframe = iframeRef.current
    if (!iframe || !picking) return
    iframe.inert = true
    shieldRef.current?.focus({ preventScroll: true })
    return () => {
      iframe.inert = false
    }
  }, [picking, shown])

  if (!frame || !layout) return <div className="text-body text-code-ink/70">{t('panels.protoDeleted')}</div>

  const { width, height, scale } = layout
  const box: CSSProperties = { width: Math.round(width * scale), height: Math.round(height * scale) }
  if (mountUrl) {
    return (
      <MountPreview
        frameId={frame.id}
        frameName={frame.name}
        url={mountUrl}
        frameSize={{ width: frame.width, height: frame.height }}
        layoutSize={{ width, height }}
        scale={scale}
        mode={mount?.mode ?? 'interact'}
        onModeChange={mount?.onModeChange ?? (() => {})}
        formFactor={mount?.formFactor ?? null}
        onFormFactorChange={mount?.onFormFactorChange ?? (() => {})}
        comments={mount?.comments ?? []}
        controlsEl={mount?.controlsEl ?? null}
        sideEl={mount?.sideEl ?? null}
        onReady={() => latest.current.onReady(entry.key)}
        onLiveState={(state) => latest.current.onMountState(entry.key, mountUrl, state)}
        onCommentPick={onCommentPick}
        flashHotspotsRef={flashHotspotsRef}
        onScreenMessage={(data) => {
          /* the live screen's own prototype actions, once it is ready */
          if (data.type === 'doop:proto-action' || data.type === 'doop:proto-release' || data.type === 'doop:esc')
            latest.current.onMessage(data as FrameMessage)
        }}
      >
        {flowTaps}
      </MountPreview>
    )
  }
  return (
    <div
      className="relative overflow-hidden bg-white"
      style={box}
      /* the shield's click, or one a browser gave the box of an inert screen: probed while placing, else replayed */
      onClick={(e) => {
        if (!PRESENT_COMMENTS) return
        const r = e.currentTarget.getBoundingClientRect()
        const point = { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale }
        const win = iframeRef.current?.contentWindow
        if (!latest.current.onCommentPick) return win?.postMessage({ type: 'doop:proto-replay', ...point }, '*')
        const reqId = `proto-comment-${++probeRequests}`
        commentProbe.current = { reqId, point }
        win?.postMessage({ type: 'doop:probe', ...point, reqId }, '*')
      }}
    >
      {shown && flowTaps}
      <iframe
        ref={iframeRef}
        className="block border-none bg-white"
        title={frame.name}
        {...{ [DOOP_ATTR.protoFrame]: frame.id }}
        sandbox="allow-scripts"
        srcDoc={FRAME_BOOTSTRAP}
        style={{ width, height, transform: `scale(${scale})`, transformOrigin: '0 0' }}
      />
      <PrototypeComments
        frame={frame}
        iframeRef={iframeRef}
        scale={scale}
        width={width}
        height={height}
        rendered={rendered}
        commenting={commenting}
      />
      {shown &&
        pinned.map((c) => {
          const r = c.elementId
            ? pinRects[c.id]
            : c.x !== undefined && c.y !== undefined
              ? { x: c.x, y: c.y, width: 0 }
              : null
          if (!r) return null
          const left = Math.min(Math.max(0, (r.x + r.width) * scale + 2), Math.round(width * scale) - PIN_SIZE)
          const top = Math.min(Math.max(0, r.y * scale - PIN_SIZE - 2), Math.round(height * scale) - PIN_SIZE)
          return (
            <span
              key={c.id}
              className="pointer-events-none absolute grid place-items-center rounded-full rounded-bl-none bg-brand text-micro text-white opacity-80 shadow-pop"
              style={{ left, top, width: PIN_SIZE, height: PIN_SIZE }}
              data-proto-pin={c.id}
              aria-hidden
            >
              {allComments.filter((x) => x.parentId === c.id).length + 1}
            </span>
          )
        })}
      {onCommentPick && shown && (
        <div
          ref={shieldRef}
          tabIndex={-1}
          className="absolute inset-0 cursor-crosshair outline-none"
          data-proto-comment-shield=""
        />
      )}
    </div>
  )
}
