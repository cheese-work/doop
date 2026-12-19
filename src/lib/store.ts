import { create } from 'zustand'
import { readPanelPrefs, writePanelPref } from './panelPrefs'
import { readMountInspectorTab, writeMountInspectorTab, type MountInspectorTab } from './mountInspectorView'
import { trimComments } from '../../shared/comments'
import { canvasPages, framePageId } from '../../shared/pages'
import { openingPageId } from './pageLink'
import { sortByStack } from '../../shared/frameStack'
import type { DesignToken } from '../../shared/designTokens'
import type { AgentRole } from '../../shared/agents'
import type {
  ActivityItem,
  AgentTask,
  Canvas,
  CanvasGuide,
  CanvasPageInfo,
  DesignDecision,
  ElementComment,
  Frame,
  GuidelineDoc,
  MemoryProposal,
  MemoryReference,
  PeerViewport,
  Presence,
  TaskFeedback,
} from '../../shared/types'
import { roleAllows, type CanvasRole } from '../../shared/canvasRole'
import type { SnapGuide } from './snap'
import { isDrawingTool, type Tool } from './tools'
import { setOutlines } from './frameBridge'
import { readViewOptions, writeViewOptions, type ViewOption, type ViewOptions } from './viewOptions'
import type { ThemeMode, TokenPayload } from './externalRendererContract'
import type { ExternalRendererFrameState } from './externalRendererUi'
import type { MountFrameState } from './neutralMountBridge'
import type { AnnotationGesture } from './mountAnnotations'
import { withMountSession } from '../../shared/mountSession'

export type ExternalRendererStatus =
  'idle' | 'loading_catalog' | 'connecting' | 'connected' | 'stale' | 'error' | 'unavailable'

export interface Viewport {
  x: number
  y: number
  zoom: number
}

export type PanelTab = 'tasks' | 'comments' | 'activity' | 'memory'

/** A send from the Agents tab composer: in flight, or how the last one
 *  ended. Lives in the store because the composer unmounts with its tab and
 *  a failure must still be there when the tab comes back. */
export type ComposerSend =
  | { canvasId: string; status: 'busy' }
  | { canvasId: string; status: 'sent'; at: number }
  | { canvasId: string; status: 'error'; message: string; at: number }

export interface State {
  canvas: Canvas | null
  presences: Record<string, Presence>
  cursors: Record<string, { x: number; y: number }>
  /** peers' cameras, keyed by clientId. Kept out of `presences` on purpose:
   *  a camera moves many times a second, and a new presences map re-renders
   *  everything that reads the roster (every FrameView among them). */
  peerViewports: Record<string, PeerViewport>
  activity: ActivityItem[]
  /** agent task history (newest first) — every set_status becomes a task */
  tasks: AgentTask[]
  /** human feedback on tasks (newest first) */
  feedback: TaskFeedback[]
  /** element-anchored comments (newest first) */
  comments: ElementComment[]
  /** design decisions captured into Memory (newest first) */
  decisions: DesignDecision[]
  /** distiller rule proposals (newest first) */
  proposals: MemoryProposal[]
  /** which tab the side panel shows — in the store so a Memory-suggestion
   *  toast anywhere in the app can jump straight to the Memory tab */
  panelTab: PanelTab
  /** every selected frame, in selection order — marquee and ⇧-click build
   *  this up; a plain click collapses it to one */
  selectedIds: string[]
  /** the primary selection (the last frame added) — what the Inspector,
   *  presence, and the flow overlay follow */
  selectedId: string | null
  /** the active canvas tool in the bottom toolbar */
  tool: Tool
  /** space bar held: the stage pans on drag instead of drawing a marquee */
  panMode: boolean
  /** a file is being dragged over the page: every frame keeps its shield up,
   *  so a drop over a frame being edited still reaches the canvas */
  fileDragging: boolean
  /** the Inspector panel is showing — opened by clicking a frame's name, not
   *  by mere selection, so clicking around a frame doesn't slide the panel in */
  inspectorOpen: boolean
  /** the Page panel (the page's own settings) has the properties slot while
   *  nothing is selected; opened from the rail, it stays until closed */
  pagePanelOpen: boolean
  /** open frame context menu; deferPanel hides the Inspector until it closes
   *  (right-click selecting a frame must not slide a panel in under the menu) */
  ctxMenu: { frameId: string; deferPanel: boolean } | null
  /** the element outlined inside the selected frame — a click on the frame
   *  surface and a click on a Layers row both land here, so the outline in
   *  the frame and the highlighted row stay in step */
  selectedElement: { frameId: string; selector: string } | null
  /** every element picked in `selectedElement`'s frame, the primary last:
   *  ⇧-click on the surface or ⇧/⌘-click in the Layers rail adds to it.
   *  Read it through `pickedSelectors`, which ignores a list that no longer
   *  holds the primary */
  selectedElements: string[]
  /** the element under the pointer in the Layers panel — its frame outlines
   *  it on the canvas, the same as a hover over the frame itself */
  hoveredLayer: { frameId: string; selector: string } | null
  /** a comment pin being dragged: its thread root and where the pointer
   *  holds it, in world px — CanvasComments draws the ghost there, above
   *  every frame, while the pin itself hides */
  commentDrag: { id: string; x: number; y: number } | null
  /** a rectangle drawn over a mount frame (CanvasDrawing) asking that frame to open its annotation composer */
  mountAnnotationRequest: { frameId: string; gesture: AnnotationGesture } | null
  /** the mount frame holding an unsent annotation note (active, or set aside behind a thread or a
   *  deselect). One note at a time: a gesture on any other frame brings this one back instead. */
  heldDraftFrameId: string | null
  /** the element properties panel is showing — opened by a pick (a click on
   *  the frame surface or a Layers row), it then follows whatever element is
   *  selected until it is closed */
  elementPanelOpen: boolean
  /** the Layers rail is showing (desktop); the choice sticks across visits */
  layersOpen: boolean
  inspectorHidden: boolean
  /** active Design | Code tab for mounted frame & node inspectors, persisted across reopen */
  mountInspectorTab: MountInspectorTab
  /** which face the Layers panel shows: the layer tree, or the design tokens */
  layersTab: 'layers' | 'components' | 'tokens'
  /** ⌘. — every panel and toolbar is off screen, leaving only the canvas.
   *  A plain overlay flag: the panels' own open/closed state is untouched
   *  underneath, so toggling back shows exactly what was open before */
  uiHidden: boolean
  /** Prototype mode: the element panel shows its Interactions tab and the
   *  stage draws each interaction's connector to its target frame */
  prototypeMode: boolean
  viewport: Viewport
  /** live alignment guide lines while a frame drag is snapped to a neighbour */
  snapGuides: SnapGuide[]
  /** ⇧R — the rulers along the stage's top and left edges; the choice sticks */
  rulers: boolean
  /** the pixel grid, other people's cursors and the comment pins; the choice sticks */
  viewOptions: ViewOptions
  /** the ruler guide clicked last, which Delete removes */
  selectedGuideId: string | null
  /** ⌘Y — frames drawn as outlines, fills off; nothing is saved */
  outlines: boolean
  /** the Insert Mounted Screen picker (CHE-12926) is open */
  mountPickerOpen: boolean
  /** the External Renderer dialog is open: asked for from the bar, the phone's actions sheet or a mounted frame's
   *  render source */
  externalRendererOpen: boolean
  /** ⌥L asks the Layers panel to fold every row; it watches the stamp */
  layersCollapseAt: number
  connected: boolean
  /** which room join this page's socket is in: 0 until the server's `init` for it, a new number on every join after.
   *  The server drops what a socket sends before its join is done, so room state that must reach it (a mount's
   *  session) waits for this, not for `connected` */
  roomJoin: number
  /** the join for the current canvasId was refused: no such canvas (deleted,
   *  or the id in the URL was never one) — CanvasPage shows a not-found
   *  screen instead of an unusable, unresponsive canvas UI */
  canvasNotFound: boolean
  /** a signed-out guest's join was refused (a private canvas, or the owner
   *  turned the link off mid-visit) — App shows the sign-in form instead */
  signInRequired: boolean
  /** a reconnect revealed a newer client bundle on the server — offer a reload */
  updateReady: boolean
  /** frameId -> color, set briefly when a remote actor updates a frame */
  flashes: Record<string, { color: string; at: number }>
  /** frameId -> actor currently streaming a design into it */
  streams: Record<string, { name: string; color: string }>
  /** Active external renderer preview states keyed by frameId; absent for standard HTML frames. */
  externalRendererFramesById: Record<string, ExternalRendererFrameState>
  /** Loaded external renderer design tokens from the worker, separate from Doop app theme. */
  externalRendererTokens: TokenPayload | null
  /** Active Android UI night mode for external renderer previews and tokens. */
  externalRendererThemeModeValue: ThemeMode
  /** per-frame state of a neutral extension mount, keyed by frame id */
  mountFrames: Record<string, MountFrameState>
  externalRendererStatus: ExternalRendererStatus
  externalRendererMessage: string | null
  externalRendererFrameId: string | null
  externalRendererFrameIds: string[]
  externalRendererGeneration: number
  /** a transient toast — in the store so long actions fired from surfaces
   *  that close at once (a context menu) can still report back. A `busy`
   *  notice (an export in flight) stays up until the next notice replaces it. */
  notice: { text: string; at: number; busy?: boolean } | null
  /** the free-tier wall is showing — in the store so any surface that hits
   *  the resident-task limit (board, prompt bar, element comment) can raise it */
  limitWall: boolean
  /** bumped whenever the allowance could have changed (a model account was
   *  connected or dropped) so every meter on screen re-reads it */
  allowanceVersion: number
  /** a request for the Stage to glide the camera to a frame — the prompt bar
   *  raises it so a first deliverable streams in on-screen, never off-canvas */
  flyTo:
    | { frameId: string; at: number; focus?: boolean }
    | { point: { x: number; y: number }; at: number }
    | { view: Viewport; at: number }
    | null
  /** a Focus onto the frame showing the same screen (src/lib/mountScreens.ts) left the camera somewhere else:
   *  where it was, for the Back chip */
  screenBack: { view: Viewport; fromFrameId: string; toFrameId: string } | null
  /** a request for the frame holding this comment thread to open its pin —
   *  the Comments panel raises it; the FrameView that owns the root consumes it */
  threadRequest: { id: string; at: number } | null
  /** when the "Design it" composer in the Agents tab was last asked to take
   *  focus (⌘/) — a timestamp, so a composer that mounts long after an old
   *  request does not grab the keyboard */
  composerFocusAt: number
  /** the composer's unsent text per canvas — collapsing the panel or
   *  switching tabs unmounts the field and must not eat the draft */
  composerDrafts: Record<string, string>
  composerSend: ComposerSend | null
  /** clientId of the peer whose camera this one is tracking (Figma-style
   *  follow); any camera move of our own lets go */
  following: string | null

  activePageId: string | null
  setActivePage(id: string): void
  setPages(pages: import('../../shared/types').CanvasPageInfo[], canvasId?: string): void
  /** paint one page locally (this client's own edit, before or after its save) */
  setPageBackgroundLocal(pageId: string, background: string | null): void
  setCanvas(c: Canvas | null): void
  setConnected(v: boolean): void
  setRoomJoin(v: number): void
  setCanvasNotFound(v: boolean): void
  setSignInRequired(v: boolean): void
  setUpdateReady(v: boolean): void
  setPresences(list: Presence[]): void
  upsertPresence(p: Presence): void
  removePresence(clientId: string): void
  setCursor(clientId: string, x: number, y: number): void
  setEditing(clientId: string, frameId: string | null): void
  setPeerViewport(clientId: string, viewport: PeerViewport): void
  /** a peer's mount frame reported a new interaction session (shared/mountSession.ts); `null` drops it */
  setPeerMountSession(clientId: string, frameId: string, session: string | null): void
  /** start (clientId) or stop (null) following a peer's camera */
  setFollowing(clientId: string | null): void
  /** camera write that keeps the follow alive — only the follow loop uses it */
  setViewportFollowing(v: Viewport): void
  setStatus(clientId: string, status: string | null): void
  setActivity(items: ActivityItem[]): void
  pushActivity(item: ActivityItem): void
  setTasks(tasks: AgentTask[]): void
  upsertTask(task: AgentTask): void
  setFeedback(feedback: TaskFeedback[]): void
  upsertFeedback(fb: TaskFeedback): void
  setComments(comments: ElementComment[]): void
  upsertComment(c: ElementComment): void
  upsertFrame(f: Frame): void
  patchFrameLocal(frameId: string, patch: Partial<Frame>): void
  removeFrame(frameId: string): void
  renameCanvasLocal(name: string): void
  /** upsert (doc set) or remove (doc null) a style guide on the open canvas */
  setGuidelineLocal(name: string, doc: GuidelineDoc | null): void
  /** a component changed in the room, or was deleted (null) */
  setComponentLocal(id: string, component: import('../../shared/components').ComponentDef | null): void
  /** counts what the workspace's libraries have published or withdrawn since this
   *  page loaded: the Components panel reads its library again when it moves */
  libraryTick: number
  bumpLibrary(): void
  /** replace the open canvas's design tokens and themes (the room sends the whole list) */
  setTokensLocal(tokens: DesignToken[], themes: string[]): void
  /** the canvas's Doop Agent team changed (a room `team` message) */
  setTeamLocal(team: AgentRole[]): void
  /** pin (reference set) or unpin (null) a Memory reference on the open canvas */
  setReferenceLocal(id: string, reference: MemoryReference | null): void
  setDecisions(decisions: DesignDecision[]): void
  pushDecision(decision: DesignDecision): void
  setProposals(proposals: MemoryProposal[]): void
  upsertProposal(proposal: MemoryProposal): void
  setPanelTab(tab: PanelTab): void
  /** show `text` as a toast for a few seconds — or, with `busy`, with a
   *  spinner until the next notice replaces it */
  pushNotice(text: string, options?: { busy?: boolean }): void
  setLimitWall(v: boolean): void
  allowanceChanged(): void
  requestFlyTo(frameId: string): void
  /** glide and zoom to frame one frame at ~78% of the open height (Layers click, frame-header double-click) */
  requestFocusFrame(frameId: string): void
  /** glide the camera to a world point at the current zoom (a peer's cursor) */
  requestFlyToPoint(x: number, y: number): void
  /** glide to the frame `toFrameId` shows the same screen as `fromFrameId`, keeping the camera for Back */
  focusSameScreen(fromFrameId: string, toFrameId: string): void
  /** glide back to where the camera was before that Focus, or just drop the chip */
  screenFocusBack(glide: boolean): void
  /** open the pin of this comment thread on its frame (the Comments panel) */
  requestOpenThread(commentId: string): void
  /** the owning frame has opened the thread */
  clearThreadRequest(): void
  /** put the keyboard in the Agents tab's composer (the page opens the panel
   *  on that tab first) */
  requestComposerFocus(): void
  setComposerDraft(canvasId: string, text: string): void
  setComposerSend(send: ComposerSend | null): void
  select(id: string | null): void
  /** ⇧-click: add the frame to the selection, or drop it if already in */
  toggleSelect(id: string): void
  /** marquee: replace the selection with these frames */
  selectMany(ids: string[]): void
  /** picks a tool the caller's role allows; drawing needs edit, the
   *  Comment tool needs comment — anything else is ignored */
  setTool(tool: Tool): void
  /** the share link changed under an open canvas: the caller's role now */
  setRole(role: CanvasRole): void
  setPanMode(v: boolean): void
  setFileDragging(v: boolean): void
  setInspectorOpen(v: boolean): void
  setPagePanelOpen(v: boolean): void
  openCtxMenu(menu: { frameId: string; deferPanel: boolean }): void
  closeCtxMenu(): void
  setSelectedElement(el: { frameId: string; selector: string } | null): void
  setHoveredLayer(el: { frameId: string; selector: string } | null): void
  setCommentDrag(drag: { id: string; x: number; y: number } | null): void
  requestMountAnnotation(request: { frameId: string; gesture: AnnotationGesture } | null): void
  /** a frame reports that it holds (or no longer holds) an unsent annotation note */
  setHeldDraft(frameId: string, held: boolean): void
  /** true when another frame holds an unsent note; that frame is selected again so the note is in
   *  front of the designer, and the caller drops its gesture */
  refocusHeldDraft(forFrameId: string): boolean
  /** true while any frame, this one included, holds an unsent note: a way to start another note
   *  (a frame title) is closed. Another holder is selected again so its note is in front. */
  draftHeldFor(forFrameId: string): boolean
  /** an element picked by the user — on the frame surface or in the Layers
   *  rail: selects it and opens its properties panel; picking nothing clears
   *  the selection and closes the panel */
  pickElement(el: { frameId: string; selector: string } | null, only?: boolean): void
  /** add the element to the picked set of its frame, or drop it from the
   *  set; an element in another frame starts a new set */
  toggleElement(el: { frameId: string; selector: string }): void
  /** replace the picked set with these elements of one frame, the last
   *  the primary (⌘A inside a frame, a keyboard walk of the tree) */
  pickElements(frameId: string, selectors: string[]): void
  setElementPanelOpen(v: boolean): void
  setLayersOpen(v: boolean): void
  setInspectorHidden(v: boolean): void
  setMountInspectorTab(tab: MountInspectorTab): void
  setLayersTab(tab: 'layers' | 'components' | 'tokens'): void
  toggleUiHidden(): void
  setPrototypeMode(on: boolean): void
  setViewport(v: Viewport): void
  setSnapGuides(guides: SnapGuide[]): void
  toggleRulers(): void
  toggleViewOption(name: ViewOption): void
  toggleOutlines(): void
  setMountPickerOpen(open: boolean): void
  setExternalRendererOpen(open: boolean): void
  requestCollapseLayers(): void
  selectGuide(id: string | null): void
  /** add or move (guide set) or remove (null) a ruler guide on the open canvas */
  setGuideLocal(id: string, guide: CanvasGuide | null): void
  flash(frameId: string, color: string): void
  setStream(frameId: string, actor: { name: string; color: string } | null): void
  setMountFrame(frameId: string, state: MountFrameState | null): void
  patchMountFrame(frameId: string, patch: Partial<MountFrameState>): void
  externalRendererFrames(): Record<string, ExternalRendererFrameState>
  externalRendererThemeMode(): ThemeMode
  setExternalRendererConnectionState(
    status: ExternalRendererStatus,
    message: string | null,
    frameId: string | null,
    frameIds?: string[],
  ): void
  bumpExternalRendererGeneration(): number
  setExternalRendererFrame(frameId: string, state: ExternalRendererFrameState | null): void
  patchExternalRendererFrame(frameId: string, patch: Partial<ExternalRendererFrameState>): void
  setExternalRendererTokens(tokens: TokenPayload | null): void
  setExternalRendererThemeMode(mode: ThemeMode): void
}

const LAYERS_OPEN_KEY = 'doop:layers-open'
const RULERS_KEY = 'doop:rulers'
/* longer than the slowest real export (Canva: render + verify, ~3 min) */
const BUSY_NOTICE_MAX_MS = 5 * 60_000

function readLayersOpen(): boolean {
  const pref = readPanelPrefs().layers
  if (pref !== undefined) return pref
  try {
    return localStorage.getItem(LAYERS_OPEN_KEY) !== '0'
  } catch {
    return true
  }
}

function readRulers(): boolean {
  try {
    return localStorage.getItem(RULERS_KEY) === '1'
  } catch {
    return false
  }
}

export const useStore = create<State>((set, get) => ({
  canvas: null,
  activePageId: null,
  presences: {},
  cursors: {},
  peerViewports: {},
  activity: [],
  tasks: [],
  feedback: [],
  comments: [],
  decisions: [],
  proposals: [],
  panelTab: 'tasks',
  limitWall: false,
  allowanceVersion: 0,
  flyTo: null,
  screenBack: null,
  threadRequest: null,
  composerFocusAt: 0,
  composerDrafts: {},
  composerSend: null,
  following: null,
  selectedIds: [],
  selectedId: null,
  tool: 'select',
  panMode: false,
  fileDragging: false,
  inspectorOpen: false,
  pagePanelOpen: false,
  ctxMenu: null,
  selectedElement: null,
  selectedElements: [],
  hoveredLayer: null,
  commentDrag: null,
  mountAnnotationRequest: null,
  heldDraftFrameId: null,
  elementPanelOpen: false,
  layersOpen: readLayersOpen(),
  /** the person hid the Inspector: selecting something does not bring it back (kept across reloads) */
  inspectorHidden: readPanelPrefs().inspector === false,
  mountInspectorTab: readMountInspectorTab(),
  layersTab: 'layers',
  uiHidden: false,
  prototypeMode: false,
  viewport: { x: 0, y: 0, zoom: 1 },
  snapGuides: [],
  rulers: readRulers(),
  viewOptions: readViewOptions(),
  selectedGuideId: null,
  outlines: false,
  mountPickerOpen: false,
  externalRendererOpen: false,
  layersCollapseAt: 0,
  connected: false,
  roomJoin: 0,
  canvasNotFound: false,
  signInRequired: false,
  updateReady: false,
  notice: null,
  flashes: {},
  streams: {},
  externalRendererFramesById: {},
  externalRendererTokens: null,
  externalRendererThemeModeValue: 'light',
  mountFrames: {},
  externalRendererStatus: 'idle',
  externalRendererMessage: null,
  externalRendererFrameId: null,
  externalRendererFrameIds: [],
  externalRendererGeneration: 0,

  setCanvas: (canvas) =>
    set((s) => {
      const sameCanvas = !!canvas && canvas.id === s.canvas?.id
      return {
        /* the stage paints frames in array order: back to front */
        canvas: canvas && { ...canvas, frames: sortByStack(canvas.frames) },
        /* leaving a canvas (CanvasPage unmounts or its id changes) ends ⌘.
           hide-UI, so the next canvas never opens with its chrome gone; a
           re-join of the same canvas keeps it */
        uiHidden: canvas ? s.uiHidden : false,
        externalRendererFramesById: sameCanvas ? s.externalRendererFramesById : {},
        externalRendererTokens: sameCanvas ? s.externalRendererTokens : null,
        externalRendererThemeModeValue: sameCanvas ? s.externalRendererThemeModeValue : 'light',
        mountFrames: sameCanvas ? s.mountFrames : {},
        externalRendererStatus: sameCanvas ? s.externalRendererStatus : 'idle',
        externalRendererOpen: sameCanvas ? s.externalRendererOpen : false,
        screenBack: sameCanvas ? s.screenBack : null,
        externalRendererMessage: sameCanvas ? s.externalRendererMessage : null,
        externalRendererFrameId: sameCanvas ? s.externalRendererFrameId : null,
        externalRendererFrameIds: sameCanvas ? s.externalRendererFrameIds : [],
        externalRendererGeneration: sameCanvas ? s.externalRendererGeneration : s.externalRendererGeneration + 1,
        activePageId: canvas
          ? sameCanvas && canvasPages(canvas).some((p) => p.id === s.activePageId)
            ? s.activePageId
            : /* a canvas being opened starts on the page its URL asks for, so
                 the first paint is already that page */
              openingPageId(canvas, typeof location === 'undefined' ? '' : location.search)
          : null,
      }
    }),
  setActivePage: (id) =>
    set((s) => {
      if (!s.canvas || !canvasPages(s.canvas).some((p) => p.id === id) || s.activePageId === id) return {}
      return {
        activePageId: id,
        selectedId: null,
        selectedIds: [],
        selectedElement: null,
        elementPanelOpen: false,
        inspectorOpen: false,
        ctxMenu: null,
        following: null,
        snapGuides: [],
        selectedGuideId: null,
        viewport: { x: 0, y: 0, zoom: 1 },
      }
    }),
  setPageBackgroundLocal: (pageId, background) =>
    set((s) => {
      if (!s.canvas) return {}
      const pages = canvasPages(s.canvas).map((page) => {
        if (page.id !== pageId) return page
        const { background: _previous, ...rest } = page
        return background ? { ...rest, background } : rest
      })
      return { canvas: { ...s.canvas, pages } }
    }),
  setPages: (pages, canvasId) =>
    set((s) => {
      if (!s.canvas || (canvasId !== undefined && s.canvas.id !== canvasId)) return {}
      const firstId = canvasPages(s.canvas)[0]!.id
      const canvas = { ...s.canvas, pages, frames: s.canvas.frames.map((f) => ({ ...f, pageId: f.pageId ?? firstId })) }
      /* a deleted page takes its guides with it, as it does on the server */
      if (canvas.guides?.some((g) => !pages.some((p) => p.id === g.pageId)))
        canvas.guides = canvas.guides.filter((g) => pages.some((p) => p.id === g.pageId))
      const selectedGuideId = canvas.guides?.some((g) => g.id === s.selectedGuideId) ? s.selectedGuideId : null
      const activePageId = pages.some((p) => p.id === s.activePageId) ? s.activePageId : pages[0]!.id
      return {
        canvas,
        activePageId,
        selectedGuideId,
        ...(activePageId !== s.activePageId
          ? {
              selectedId: null,
              selectedIds: [],
              selectedElement: null,
              inspectorOpen: false,
              elementPanelOpen: false,
              ctxMenu: null,
              following: null,
            }
          : {}),
      }
    }),
  setConnected: (connected) => set({ connected }),
  setRoomJoin: (roomJoin) => set({ roomJoin }),
  setCanvasNotFound: (canvasNotFound) => set({ canvasNotFound }),
  setSignInRequired: (signInRequired) => set({ signInRequired }),
  setUpdateReady: (updateReady) => set({ updateReady }),
  setPresences: (list) =>
    set((s) => ({
      presences: Object.fromEntries(list.map((p) => [p.clientId, p])),
      peerViewports: Object.fromEntries(list.flatMap((p) => (p.viewport ? [[p.clientId, p.viewport]] : []))),
      /* a fresh roster (new canvas, reconnect) without our leader ends the follow */
      ...(s.following && !list.some((p) => p.clientId === s.following) ? { following: null } : {}),
    })),
  upsertPresence: (p) =>
    set((s) => ({
      presences: { ...s.presences, [p.clientId]: p },
      ...(p.viewport ? { peerViewports: { ...s.peerViewports, [p.clientId]: p.viewport } } : {}),
    })),
  removePresence: (clientId) =>
    set((s) => {
      const presences = { ...s.presences }
      const cursors = { ...s.cursors }
      const peerViewports = { ...s.peerViewports }
      delete presences[clientId]
      delete cursors[clientId]
      delete peerViewports[clientId]
      /* the one we were following left: nothing to track any more */
      return { presences, cursors, peerViewports, ...(s.following === clientId ? { following: null } : {}) }
    }),
  setPeerViewport: (clientId, viewport) =>
    set((s) => (s.presences[clientId] ? { peerViewports: { ...s.peerViewports, [clientId]: viewport } } : {})),
  setPeerMountSession: (clientId, frameId, session) =>
    set((s) => {
      const p = s.presences[clientId]
      if (!p) return {}
      return {
        presences: {
          ...s.presences,
          [clientId]: { ...p, mountSessions: withMountSession(p.mountSessions, frameId, session) },
        },
      }
    }),
  setFollowing: (following) => {
    const pageId = following ? get().peerViewports[following]?.pageId : undefined
    if (pageId) get().setActivePage(pageId)
    set({ following })
  },
  setViewportFollowing: (viewport) => set({ viewport }),
  setCursor: (clientId, x, y) => set((s) => ({ cursors: { ...s.cursors, [clientId]: { x, y } } })),
  setEditing: (clientId, frameId) =>
    set((s) => {
      const p = s.presences[clientId]
      if (!p) return {}
      return { presences: { ...s.presences, [clientId]: { ...p, activeFrameId: frameId } } }
    }),
  setStatus: (clientId, status) =>
    set((s) => {
      const p = s.presences[clientId]
      if (!p) return {}
      return { presences: { ...s.presences, [clientId]: { ...p, status: status ?? undefined } } }
    }),
  setActivity: (activity) => set({ activity }),
  pushActivity: (item) =>
    set((s) => (s.activity.some((a) => a.id === item.id) ? {} : { activity: [item, ...s.activity].slice(0, 100) })),
  setTasks: (tasks) => set({ tasks }),
  upsertTask: (task) =>
    set((s) => {
      const tasks = s.tasks.some((t) => t.id === task.id)
        ? s.tasks.map((t) => (t.id === task.id ? task : t))
        : [task, ...s.tasks].slice(0, 100)
      return { tasks }
    }),
  setFeedback: (feedback) => set({ feedback }),
  setComments: (comments) => set({ comments }),
  upsertComment: (c) =>
    set((s) => {
      if (s.comments.some((x) => x.id === c.id)) return { comments: s.comments.map((x) => (x.id === c.id ? c : x)) }
      /* a thread restored after leaving the window arrives older than what is shown: keep the log
         newest first, and trim the way the server does so the thread being replied to survives */
      const comments = [c, ...s.comments].sort((a, b) => b.at - a.at)
      trimComments(comments, c.parentId ?? c.id)
      return { comments }
    }),
  upsertFeedback: (fb) =>
    set((s) => {
      const feedback = s.feedback.some((f) => f.id === fb.id)
        ? s.feedback.map((f) => (f.id === fb.id ? fb : f))
        : [fb, ...s.feedback].slice(0, 100)
      return { feedback }
    }),
  upsertFrame: (f) =>
    set((s) => {
      if (!s.canvas || f.canvasId !== s.canvas.id) return {}
      const frames = sortByStack(
        s.canvas.frames.some((x) => x.id === f.id)
          ? s.canvas.frames.map((x) => (x.id === f.id ? f : x))
          : [...s.canvas.frames, f],
      )
      const hidden = s.selectedIds.includes(f.id) && framePageId(s.canvas, f) !== s.activePageId
      return {
        canvas: { ...s.canvas, frames },
        ...(hidden
          ? {
              selectedIds: s.selectedIds.filter((id) => id !== f.id),
              selectedId: null,
              selectedElement: null,
              inspectorOpen: false,
              elementPanelOpen: false,
            }
          : {}),
      }
    }),
  patchFrameLocal: (frameId, patch) =>
    set((s) => {
      if (!s.canvas) return {}
      const frames = s.canvas.frames.map((f) => (f.id === frameId ? { ...f, ...patch } : f))
      return { canvas: { ...s.canvas, frames: 'z' in patch ? sortByStack(frames) : frames } }
    }),
  removeFrame: (frameId) =>
    set((s) => {
      if (!s.canvas) return {}
      const selectedIds = s.selectedIds.filter((id) => id !== frameId)
      return {
        canvas: { ...s.canvas, frames: s.canvas.frames.filter((f) => f.id !== frameId) },
        selectedIds,
        /* losing the primary promotes the last surviving member, so a group
           never sits selected with nothing driving the Inspector/presence */
        selectedId: s.selectedId === frameId ? (selectedIds[selectedIds.length - 1] ?? null) : s.selectedId,
        /* an open Inspector must not silently retarget onto the promoted frame */
        inspectorOpen: s.selectedId === frameId ? false : s.inspectorOpen,
        ctxMenu: s.ctxMenu?.frameId === frameId ? null : s.ctxMenu,
      }
    }),
  renameCanvasLocal: (name) => set((s) => (s.canvas ? { canvas: { ...s.canvas, name } } : {})),
  setComponentLocal: (id, component) =>
    set((s) => {
      if (!s.canvas) return {}
      const others = (s.canvas.components ?? []).filter((def) => def.id !== id)
      return { canvas: { ...s.canvas, components: component ? [...others, component] : others } }
    }),
  libraryTick: 0,
  bumpLibrary: () => set((s) => ({ libraryTick: s.libraryTick + 1 })),
  setGuidelineLocal: (name, doc) =>
    set((s) => {
      if (!s.canvas) return {}
      const docs = (s.canvas.guidelines ?? []).filter((d) => d.name !== name)
      if (doc) {
        docs.push(doc)
        docs.sort((a, b) => a.name.localeCompare(b.name))
      }
      return { canvas: { ...s.canvas, guidelines: docs } }
    }),
  setTokensLocal: (tokens, themes) =>
    set((s) => (s.canvas ? { canvas: { ...s.canvas, tokens, tokenThemes: themes } } : {})),
  setTeamLocal: (team) => set((s) => (s.canvas ? { canvas: { ...s.canvas, team } } : {})),
  setReferenceLocal: (id, reference) =>
    set((s) => {
      if (!s.canvas) return {}
      const refs = (s.canvas.references ?? []).filter((r) => r.id !== id)
      if (reference) refs.unshift(reference)
      return { canvas: { ...s.canvas, references: refs } }
    }),
  setDecisions: (decisions) => set({ decisions }),
  pushDecision: (decision) =>
    set((s) => {
      /* upsert by id — the summarizer re-broadcasts the same decision with
         its generalized summary attached a moment after capture */
      const decisions = s.decisions.some((d) => d.id === decision.id)
        ? s.decisions.map((d) => (d.id === decision.id ? decision : d))
        : [decision, ...s.decisions].slice(0, 100)
      return { decisions }
    }),
  setProposals: (proposals) => set({ proposals }),
  upsertProposal: (proposal) =>
    set((s) => {
      const proposals = s.proposals.some((p) => p.id === proposal.id)
        ? s.proposals.map((p) => (p.id === proposal.id ? proposal : p))
        : [proposal, ...s.proposals].slice(0, 100)
      return { proposals }
    }),
  setPanelTab: (panelTab) => set({ panelTab }),
  pushNotice: (text, options) => {
    const busy = options?.busy === true
    const at = Date.now()
    set({ notice: { text, at, busy } })
    if (busy) {
      /* a backstop for a request that never settles (a stalled Canva
         export) — normally the outcome replaces a busy notice long before */
      setTimeout(() => {
        if (get().notice?.at === at) set({ notice: null })
      }, BUSY_NOTICE_MAX_MS)
      return
    }
    setTimeout(() => {
      const cur = get().notice
      /* only clear our own notice — a newer one restarts the clock */
      if (cur && !cur.busy && Date.now() - cur.at >= 4900) set({ notice: null })
    }, 5000)
  },
  setLimitWall: (limitWall) => set({ limitWall }),
  allowanceChanged: () => set((s) => ({ allowanceVersion: s.allowanceVersion + 1 })),
  requestFlyTo: (frameId) => {
    const s = get()
    const frame = s.canvas?.frames.find((f) => f.id === frameId)
    if (frame && s.canvas) s.setActivePage(framePageId(s.canvas, frame))
    set({ flyTo: { frameId, at: Date.now() } })
  },
  requestFocusFrame: (frameId) => {
    const s = get()
    const frame = s.canvas?.frames.find((f) => f.id === frameId)
    if (!frame || !s.canvas) return
    s.setActivePage(framePageId(s.canvas, frame))
    set({ flyTo: { frameId, at: Date.now(), focus: true } })
  },
  requestFlyToPoint: (x, y) => set({ flyTo: { point: { x, y }, at: Date.now() } }),
  focusSameScreen: (fromFrameId, toFrameId) => {
    const s = get()
    /* a second Focus before Back keeps the first place to come back to */
    const view = s.screenBack?.view ?? s.viewport
    set({ screenBack: { view, fromFrameId, toFrameId }, flyTo: { frameId: toFrameId, at: Date.now(), focus: true } })
  },
  screenFocusBack: (glide) => {
    const back = get().screenBack
    if (!back) return
    set(glide ? { screenBack: null, flyTo: { view: back.view, at: Date.now() } } : { screenBack: null })
  },
  requestOpenThread: (id) => set({ threadRequest: { id, at: Date.now() } }),
  clearThreadRequest: () => set({ threadRequest: null }),
  requestComposerFocus: () => set({ composerFocusAt: Date.now() }),
  setComposerDraft: (canvasId, text) =>
    set((s) => ({
      composerDrafts: { ...s.composerDrafts, [canvasId]: text },
      /* a failure stays up until the draft is touched again: it is not on a
         timer, so a send that failed while another tab was open is still
         there when this one comes back */
      composerSend: s.composerSend?.status === 'error' ? null : s.composerSend,
    })),
  setComposerSend: (composerSend) => set({ composerSend }),
  /* selecting a different frame (or deselecting) closes the Inspector — the
     panel must not follow surface clicks, paste, or undo onto another frame.
     Re-selecting the same frame keeps an open panel open. */
  select: (selectedId) => {
    const state = get()
    const frame = state.canvas?.frames.find((f) => f.id === selectedId)
    if (frame && state.canvas) state.setActivePage(framePageId(state.canvas, frame))
    set((s) => {
      const selectedIds = selectedId ? [selectedId] : []
      return s.selectedId === selectedId
        ? { selectedId, selectedIds }
        : { selectedId, selectedIds, inspectorOpen: false, selectedElement: null, elementPanelOpen: false }
    })
  },
  toggleSelect: (id) =>
    set((s) => {
      const selectedIds = s.selectedIds.includes(id) ? s.selectedIds.filter((x) => x !== id) : [...s.selectedIds, id]
      const selectedId = selectedIds[selectedIds.length - 1] ?? null
      return selectedId === s.selectedId
        ? { selectedIds }
        : { selectedIds, selectedId, inspectorOpen: false, selectedElement: null, elementPanelOpen: false }
    }),
  selectMany: (ids) => {
    const state = get()
    const frame = state.canvas?.frames.find((f) => f.id === ids[ids.length - 1])
    if (frame && state.canvas) state.setActivePage(framePageId(state.canvas, frame))
    set((s) => {
      const selectedId = ids[ids.length - 1] ?? null
      return selectedId === s.selectedId
        ? { selectedIds: ids }
        : { selectedIds: ids, selectedId, inspectorOpen: false, selectedElement: null, elementPanelOpen: false }
    })
  },
  setTool: (tool) => set((s) => (toolAllowed(tool, roleOf(s)) ? { tool } : {})),
  setRole: (role) =>
    set((s) => {
      if (!s.canvas) return {}
      const demoted = !roleAllows(role, 'edit')
      return {
        canvas: { ...s.canvas, role },
        tool: toolAllowed(s.tool, role) ? s.tool : 'select',
        /* an open Design panel or Inspector would keep offering edits */
        ...(demoted ? { inspectorOpen: false, elementPanelOpen: false } : {}),
      }
    }),
  setPanMode: (panMode) => set({ panMode }),
  setFileDragging: (fileDragging) => set({ fileDragging }),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  setPagePanelOpen: (pagePanelOpen) => set({ pagePanelOpen }),
  openCtxMenu: (ctxMenu) => set({ ctxMenu }),
  closeCtxMenu: () => set({ ctxMenu: null }),
  setCommentDrag: (commentDrag) => set({ commentDrag }),
  requestMountAnnotation: (mountAnnotationRequest) => set({ mountAnnotationRequest }),
  setHeldDraft: (frameId, held) =>
    set((s) =>
      held
        ? s.heldDraftFrameId === frameId
          ? s
          : { heldDraftFrameId: frameId }
        : s.heldDraftFrameId === frameId
          ? { heldDraftFrameId: null }
          : s,
    ),
  refocusHeldDraft: (forFrameId) => {
    const holder = get().heldDraftFrameId
    if (!holder || holder === forFrameId) return false
    get().select(holder)
    return true
  },
  draftHeldFor: (forFrameId) => {
    const holder = get().heldDraftFrameId
    if (!holder) return false
    if (holder !== forFrameId) get().select(holder)
    return true
  },
  setHoveredLayer: (hoveredLayer) =>
    set((s) =>
      s.hoveredLayer?.frameId === hoveredLayer?.frameId && s.hoveredLayer?.selector === hoveredLayer?.selector
        ? s
        : { hoveredLayer },
    ),
  /* re-pointing at the primary keeps the set (the frame resolving a pick
     lands here too); any other element starts a set of its own */
  setSelectedElement: (selectedElement) =>
    set((s) =>
      s.selectedElement?.frameId === selectedElement?.frameId &&
      s.selectedElement?.selector === selectedElement?.selector
        ? s
        : { selectedElement, selectedElements: selectedElement ? [selectedElement.selector] : [] },
    ),
  /* `only` collapses a set onto the element — a plain click on one that is
     already picked */
  pickElement: (el, only = false) =>
    set((s) => {
      if (!el)
        return s.selectedElement || s.elementPanelOpen
          ? { selectedElement: null, selectedElements: [], elementPanelOpen: false }
          : s
      const same = s.selectedElement?.frameId === el.frameId && s.selectedElement?.selector === el.selector
      const collapse = only && pickedSelectors(s).length > 1
      if (same && s.elementPanelOpen && !collapse) return s
      return same && !collapse
        ? { elementPanelOpen: true }
        : { selectedElement: el, selectedElements: [el.selector], elementPanelOpen: true }
    }),
  toggleElement: (el) =>
    set((s) => {
      const picked = s.selectedElement?.frameId === el.frameId ? pickedSelectors(s) : []
      if (!picked.includes(el.selector)) {
        return { selectedElement: el, selectedElements: [...picked, el.selector], elementPanelOpen: true }
      }
      const rest = picked.filter((x) => x !== el.selector)
      const primary = rest.at(-1)
      return primary
        ? { selectedElement: { frameId: el.frameId, selector: primary }, selectedElements: rest }
        : { selectedElement: null, selectedElements: [], elementPanelOpen: false }
    }),
  pickElements: (frameId, selectors) => {
    const primary = selectors.at(-1)
    if (!primary) return
    set({ selectedElement: { frameId, selector: primary }, selectedElements: selectors, elementPanelOpen: true })
  },
  setElementPanelOpen: (elementPanelOpen) => set({ elementPanelOpen }),
  setLayersOpen: (layersOpen) => {
    try {
      localStorage.setItem(LAYERS_OPEN_KEY, layersOpen ? '1' : '0')
    } catch {
      /* private mode: the choice just doesn't stick */
    }
    writePanelPref('layers', layersOpen)
    set({ layersOpen })
  },
  setInspectorHidden: (inspectorHidden) => {
    writePanelPref('inspector', !inspectorHidden)
    set({ inspectorHidden })
  },
  setMountInspectorTab: (mountInspectorTab) => {
    writeMountInspectorTab(mountInspectorTab)
    set({ mountInspectorTab })
  },
  setLayersTab: (layersTab) => set({ layersTab }),
  /* hidden guides cannot stay selected: Delete would remove one unseen */
  toggleUiHidden: () => set((s) => ({ uiHidden: !s.uiHidden, ...(s.uiHidden ? {} : { selectedGuideId: null }) })),
  setPrototypeMode: (prototypeMode) => set({ prototypeMode }),
  /* every ordinary camera move (pan, zoom, fit, fly-to) is ours, so it ends a follow */
  setViewport: (viewport) => set({ viewport, following: null }),
  /* fires on every pointermove during a drag — skip the no-op transitions
     so unsnapped drags don't render the (empty) guide layer each frame */
  setSnapGuides: (snapGuides) =>
    set((s) => (snapGuides.length === 0 && s.snapGuides.length === 0 ? s : { snapGuides })),
  toggleRulers: () =>
    set((s) => {
      try {
        localStorage.setItem(RULERS_KEY, s.rulers ? '0' : '1')
      } catch {
        /* private mode: the choice just doesn't stick */
      }
      return { rulers: !s.rulers, ...(s.rulers ? { selectedGuideId: null } : {}) }
    }),
  toggleOutlines: () =>
    set((s) => {
      setOutlines(!s.outlines)
      return { outlines: !s.outlines }
    }),
  setMountPickerOpen: (mountPickerOpen) => set({ mountPickerOpen }),
  setExternalRendererOpen: (externalRendererOpen) => set({ externalRendererOpen }),
  requestCollapseLayers: () => set({ layersCollapseAt: Date.now() }),
  toggleViewOption: (name) =>
    set((s) => {
      const viewOptions = { ...s.viewOptions, [name]: !s.viewOptions[name] }
      writeViewOptions(viewOptions)
      return { viewOptions }
    }),
  selectGuide: (selectedGuideId) => set((s) => (s.selectedGuideId === selectedGuideId ? s : { selectedGuideId })),
  setGuideLocal: (id, guide) =>
    set((s) => {
      if (!s.canvas) return {}
      const guides = s.canvas.guides ?? []
      const next = !guide
        ? guides.filter((g) => g.id !== id)
        : guides.some((g) => g.id === id)
          ? guides.map((g) => (g.id === id ? guide : g))
          : [...guides, guide]
      return {
        canvas: { ...s.canvas, guides: next },
        ...(!guide && s.selectedGuideId === id ? { selectedGuideId: null } : {}),
      }
    }),
  setStream: (frameId, actor) =>
    set((s) => {
      const streams = { ...s.streams }
      if (actor) streams[frameId] = actor
      else delete streams[frameId]
      return { streams }
    }),
  setMountFrame: (frameId, state) =>
    set((s) => {
      const mountFrames = { ...s.mountFrames }
      if (state) mountFrames[frameId] = state
      else delete mountFrames[frameId]
      return { mountFrames }
    }),
  patchMountFrame: (frameId, patch) =>
    set((s) => {
      const current = s.mountFrames[frameId]
      if (!current) return s
      return { mountFrames: { ...s.mountFrames, [frameId]: { ...current, ...patch } } }
    }),
  externalRendererFrames: () => get().externalRendererFramesById,
  externalRendererThemeMode: () => get().externalRendererThemeModeValue,
  setExternalRendererConnectionState: (
    externalRendererStatus,
    externalRendererMessage,
    externalRendererFrameId,
    frameIds,
  ) => {
    const externalRendererFrameIds = frameIds ?? (externalRendererFrameId ? [externalRendererFrameId] : [])
    set({
      externalRendererStatus,
      externalRendererMessage,
      externalRendererFrameId: externalRendererFrameIds[0] ?? externalRendererFrameId,
      externalRendererFrameIds,
    })
  },
  bumpExternalRendererGeneration: () => {
    const next = get().externalRendererGeneration + 1
    set({ externalRendererGeneration: next })
    return next
  },
  setExternalRendererFrame: (frameId, state) =>
    set((s) => {
      const externalRendererFramesById = { ...s.externalRendererFramesById }
      if (state) externalRendererFramesById[frameId] = state
      else delete externalRendererFramesById[frameId]
      return { externalRendererFramesById }
    }),
  patchExternalRendererFrame: (frameId, patch) =>
    set((s) => {
      const current = s.externalRendererFramesById[frameId]
      if (!current) return s
      return {
        externalRendererFramesById: {
          ...s.externalRendererFramesById,
          [frameId]: { ...current, ...patch },
        },
      }
    }),
  setExternalRendererTokens: (externalRendererTokens) => set({ externalRendererTokens }),
  setExternalRendererThemeMode: (externalRendererThemeModeValue) => set({ externalRendererThemeModeValue }),
  flash: (frameId, color) => {
    set((s) => ({ flashes: { ...s.flashes, [frameId]: { color, at: Date.now() } } }))
    setTimeout(() => {
      const cur = get().flashes[frameId]
      if (cur && Date.now() - cur.at >= 1150) {
        set((s) => {
          const flashes = { ...s.flashes }
          delete flashes[frameId]
          return { flashes }
        })
      }
    }, 1200)
  },
}))

/** The picked elements' selectors in `selectedElement`'s frame, the primary
 *  last; empty when nothing is picked. A path that set the primary alone
 *  leaves a stale list behind, which counts as a set of one. */
export function pickedSelectors(s: Pick<State, 'selectedElement' | 'selectedElements'>): string[] {
  const primary = s.selectedElement?.selector
  if (!primary) return []
  return s.selectedElements.at(-1) === primary ? s.selectedElements : [primary]
}

/** The caller's role on the open canvas. A canvas without one (an older
 *  server) is treated as editable; the server enforces it either way. */
export function roleOf(s: Pick<State, 'canvas'>): CanvasRole {
  return s.canvas?.role ?? 'edit'
}

/** May the caller change the open canvas? View and comment links may not. */
export function canEditOpenCanvas(s: Pick<State, 'canvas'>): boolean {
  return roleAllows(roleOf(s), 'edit')
}

/** The page the caller is on: the saved one, else the first. */
export function activePageOf(s: Pick<State, 'canvas' | 'activePageId'>): CanvasPageInfo | undefined {
  if (!s.canvas) return undefined
  const pages = canvasPages(s.canvas)
  return pages.find((page) => page.id === s.activePageId) ?? pages[0]
}

/** May the caller edit the frames on the page they are on? A Finished page is read only (CHE-9398 L8):
 *  the server refuses every frame write on it (409 `page_finished`), so the editor never offers one.
 *  Locking, Restore and the page-agnostic panels keep `canEditOpenCanvas`. */
export function canEditActivePage(s: Pick<State, 'canvas' | 'activePageId'>): boolean {
  return canEditOpenCanvas(s) && !activePageOf(s)?.finished
}

/** May the caller comment on the open canvas? */
export function canCommentOpenCanvas(s: Pick<State, 'canvas'>): boolean {
  return roleAllows(roleOf(s), 'comment')
}

/** Select, Hand and the Comment tool for commenters; every tool for editors. */
export function toolAllowed(tool: Tool, role: CanvasRole): boolean {
  if (isDrawingTool(tool)) return roleAllows(role, 'edit')
  if (tool === 'comment' || tool === 'arrow') return roleAllows(role, 'comment')
  return true
}
