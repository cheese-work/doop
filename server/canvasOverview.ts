import type { z } from 'zod'
import * as actions from './actions.ts'
import type { TOOL_SHAPES } from './agentToolShapes.ts'
import { imagesForFrames } from './assets.ts'
import { catalog, deletedComponentsInUse, libraryCatalog } from './componentActions.ts'
import { usageByComponent } from './componentUsage.ts'
import { customAgentsForCanvas } from './customAgents.ts'
import { linkOrigin } from './links.ts'
import { existingStyle, existingStyleBrief } from './existingStyle.ts'
import { fontsForCanvas } from './fonts.ts'
import { describeSyncFlow, getSyncFlow } from './ingest.ts'
import { store } from './store.ts'
import { activeComponents } from '../shared/components.ts'
import { describeTokens, NO_TOKENS_BRIEF, tokensBrief } from '../shared/designTokens.ts'
import { describeLibrary, libraryBrief } from '../shared/fonts.ts'
import type { FrameImage } from '../shared/imageDescriptions.ts'
import type { Surface } from './inlineData.ts'
import { canvasPages, framePageId } from '../shared/pages.ts'
import type { Canvas, Frame, FrameApproval } from '../shared/types.ts'
import { webFontFamilies, webFontsBrief } from '../shared/webFonts.ts'

/**
 * What `get_canvas` tells an agent about a canvas, for MCP agents (server/mcp.ts) and the Doop Agent
 * (server/resident.ts) alike: its pages, its frames without their HTML, and what it already has to design with
 * (tokens, components, fonts, style guides, pinned references). The notes name each surface's own tools.
 */

type CanvasOverviewInput = z.output<z.ZodObject<(typeof TOOL_SHAPES)['get_canvas']>>

type CanvasOverview =
  | {
      ok: true
      data: Record<string, unknown>
      /** the frames listed, for MCP's in-conversation preview */
      shown: Frame[]
    }
  | { ok: false; error: string }

export const MAX_CANVAS_OVERVIEW_BYTES = 64 * 1024

/** The tool each surface looks at a frame with. */
const SCREENSHOT_TOOL: Record<Surface, string> = { mcp: 'get_frame_screenshot', resident: 'screenshot_frame' }

/** Said once when any listed frame carries an image. */
const imagesNote = (surface: Surface) =>
  `Frames with \`images\` reference pictures people uploaded or pasted; each carries a \`description\` of what it shows (null while it is being written). Read them, and call ${SCREENSHOT_TOOL[surface]} on the relevant ones before designing. A frame that is nothing but one image is a reference pasted for you: leave it as it is and deliver in a separate frame. A design that uses images is an ordinary frame.`

/** A frame as tool results list it: where it is and what state it is in, never its HTML. */
export function frameSummary(
  f: {
    pageId?: string
    id: string
    name: string
    x: number
    y: number
    width: number
    height: number
    updatedAt: number
    updatedBy: string
    html: string
    demo?: boolean
    hidden?: boolean
    locked?: boolean
    rotation?: number
    nonScreenReason?: string
    approval?: FrameApproval | null
  },
  images?: FrameImage[],
) {
  return {
    id: f.id,
    pageId: f.pageId,
    name: f.name,
    approvalStatus: f.approval?.status ?? 'draft',
    approval: f.approval ?? null,
    ...(f.demo ? { demo: true } : {}),
    ...(f.hidden ? { hidden: true } : {}),
    ...(f.locked ? { locked: true } : {}),
    ...(f.nonScreenReason ? { nonScreenReason: f.nonScreenReason } : {}),
    x: f.x,
    y: f.y,
    width: f.width,
    height: f.height,
    ...(f.rotation ? { rotation: f.rotation } : {}),
    updatedAt: new Date(f.updatedAt).toISOString(),
    updatedBy: f.updatedBy,
    ...(images?.length ? { images } : {}),
    htmlBytes: f.html.length,
    /* public render of the CURRENT design — downloadable/hotlinkable
       (append &download, or .jpg?quality=90 for JPEG) */
    image_url: `${linkOrigin()}/i/${f.id}.png?scale=2`,
  }
}

/** Said instead of the notes on designing with a canvas, when it is read for reference: its tokens, components and
 *  fonts are named on it alone, and a frame elsewhere that names them gets nothing. */
const REFERENCE_NOTE =
  'You are reading this canvas as a reference, not designing on it. Its tokens, components and fonts are its own and do not exist on the canvas you design on: never write its var(--name) tokens or <doop-use> components there. Match its look with that canvas’s own instead: take its values (`tokens`, `existingStyle`, screenshots of its frames) into tokens there, with create_tokens for what it lacks, and build its components there, or bring one in with import_component when it is published in a shared library.'

/** The canvas as `get_canvas` answers it. The canvas must be loaded: each frame's size is read from its HTML.
 *  `reference`: the agent reads it to follow, while designing on another canvas (a Doop Agent run reading past its
 *  own), so it is told how to match the canvas rather than how to design on it. */
export async function canvasOverview(
  c: Canvas,
  { page_id, approval_status, view = 'full', query, offset = 0 }: CanvasOverviewInput,
  surface: Surface,
  { reference = false }: { reference?: boolean } = {},
): Promise<CanvasOverview> {
  const pages = canvasPages(c)
  if (page_id !== undefined && !pages.some((page) => page.id === page_id))
    return {
      ok: false,
      error: `No page ${page_id} on this canvas. Run get_canvas with view="pages" and omit page_id to list them.`,
    }
  if (view === 'design_system') return designSystemPage(c, offset, reference)

  /* demo frames (the Doop welcome show, seeded examples) are product
     content, not user work — hidden so agents never mistake them for
     the canvas's established style */
  const shown = c.frames.filter(
    (f) =>
      !f.demo &&
      (!page_id || framePageId(c, f) === page_id) &&
      (!approval_status || (f.approval?.status ?? 'draft') === approval_status),
  )
  if (view !== 'full') {
    const needle = view === 'layout' ? query?.toLowerCase() : undefined
    const matching = needle ? shown.filter((frame) => frame.name.toLowerCase().includes(needle)) : shown
    const counts = new Map<string, number>()
    for (const frame of matching) {
      const id = framePageId(c, frame)
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const data = {
      id: c.id,
      name: c.name,
      pages: pages
        .filter((page) => page_id === undefined || page.id === page_id)
        .map(({ id, name }) => ({ id, name, frameCount: counts.get(id) ?? 0 })),
    }
    if (view === 'pages') return { ok: true, data, shown: [] }

    const end = offset + 100
    const frames = matching.slice(offset, end).map((frame) => {
      const { id, name, x, y, width, height } = frame
      return { id, name, pageId: framePageId(c, frame), x, y, width, height }
    })
    return {
      ok: true,
      data: { ...data, frames, ...(end < matching.length ? { nextOffset: end } : {}) },
      shown: [],
    }
  }
  const docs = store.getGuidelines(c.id)
  const refs = store.getReferences(c.id)
  const library = fontsForCanvas(c)
  const customAgents = customAgentsForCanvas(c)
  const sharedLibraries = libraryCatalog(c)
  /* one pass over the canvas's frames answers for the catalog and for what was deleted */
  const componentUsage = usageByComponent(c)
  const deletedInUse = deletedComponentsInUse(c, componentUsage)
  const tokens = store.getTokens(c.id)
  const tokenThemes = store.getTokenThemes(c.id)
  /* a canvas that already has a look: what its frames share, so new work reuses it */
  const established = existingStyle(c)
  /* design-synced canvases carry a flow map: real user navigation between
     the synced screens — context a redesign must respect */
  const flow = describeSyncFlow(await getSyncFlow(c), c.frames)
  const images = await imagesForFrames(shown.map((f) => f.id))
  const notes = reference
    ? [
        ...(images.size ? [imagesNote(surface)] : []),
        REFERENCE_NOTE,
        ...(refs.length
          ? [
              `This canvas has pinned style references — exemplar designs humans marked as "more like this". Call get_reference with canvas_id "${c.id}" on the relevant one.`,
            ]
          : []),
      ]
    : [
        ...(images.size ? [imagesNote(surface)] : []),
        ...(flow.length
          ? [
              'This canvas is synced from a live app and `flow` shows how its screens connect — including how often real users take each path. Do not bury or weaken elements that carry heavy navigation.',
            ]
          : []),
        /* a run reads its own canvas's guides in its instructions and has no get_guidelines */
        ...(docs.length && surface === 'mcp'
          ? [
              'This canvas has style guides. Call get_guidelines for each relevant one BEFORE designing — every frame must follow them.',
            ]
          : []),
        ...(library.length ? [libraryBrief(library)] : []),
        webFontsBrief(),
        ...(tokens.length ? [tokensBrief(tokens, tokenThemes)] : established ? [] : [NO_TOKENS_BRIEF]),
        ...(established ? [existingStyleBrief(established, { tokens: tokens.length > 0 })] : []),
        ...(refs.length
          ? [
              'This canvas has pinned style references — exemplar designs humans marked as "more like this". Call get_reference on the relevant one and match its look (palette, type, spacing) in what you design.',
            ]
          : []),
        ...(activeComponents(c.components).length
          ? [
              'This canvas has components. Anything they cover goes in through <doop-use> as shown in each entry’s usage, never redrawn by hand.',
            ]
          : []),
        ...(deletedInUse.length
          ? [
              'deletedComponents lists components that were deleted while instances of them remain: those instances keep their look, follow nothing and read back as full markup. Leave them as they are unless asked; restore_component brings one back.',
            ]
          : []),
      ]
  return {
    ok: true,
    shown,
    data: {
      id: c.id,
      name: c.name,
      pages,
      ...(c.thumbnailFrameId ? { thumbnailFrameId: c.thumbnailFrameId } : {}),
      frames: shown.map((f) => frameSummary(f, images.get(f.id))),
      guidelines: docs.map((d) => ({
        name: d.name,
        title: actions.guidelineTitle(d),
        summary: actions.guidelineSummary(d),
        bytes: d.markdown.length,
      })),
      references: refs.map((r) => ({
        id: r.id,
        title: r.title,
        size: `${Math.round(r.width)}x${Math.round(r.height)}`,
        htmlBytes: r.html.length,
        pinnedBy: r.pinnedBy,
      })),
      ...(activeComponents(c.components).length
        ? { components: catalog(c, activeComponents(c.components), componentUsage) }
        : {}),
      ...(deletedInUse.length ? { deletedComponents: deletedInUse } : {}),
      ...(sharedLibraries.length ? { workspaceLibraries: sharedLibraries } : {}),
      ...(library.length ? { fonts: describeLibrary(library) } : {}),
      ...(customAgents.length
        ? {
            customAgents: customAgents.map((a) => ({
              name: a.name,
              mention: `@${a.id}`,
              blurb: a.blurb,
              ...(a.reviewer ? { reviewer: true } : {}),
            })),
          }
        : {}),
      webFonts: webFontFamilies(),
      ...(tokens.length ? { tokens: describeTokens(tokens) } : {}),
      ...(tokenThemes.length ? { tokenThemes } : {}),
      ...(established ? { existingStyle: established } : {}),
      ...(flow.length ? { flow } : {}),
      ...(notes.length ? { note: notes.join(' ') } : {}),
    },
  }
}

/** Find reusable parts by name and read token values without loading them into one tool result. */
function designSystemPage(c: Canvas, offset: number, reference: boolean): CanvasOverview {
  const entries = [
    ...activeComponents(c.components).map(({ id, name }) => ({ kind: 'component', id, name })),
    ...libraryCatalog(c).flatMap(({ canvas_id, canvas_name, components }) =>
      components.map(({ id, name }) => ({ kind: 'library_component', canvas_id, canvas_name, id, name })),
    ),
    ...describeTokens(store.getTokens(c.id)).map((token) => ({ kind: 'token', ...token })),
    ...store.getGuidelines(c.id).map((doc) => ({
      kind: 'guideline',
      name: doc.name,
      title: actions.guidelineTitle(doc),
    })),
    ...store.getReferences(c.id).map(({ id, title }) => ({ kind: 'reference', id, title })),
    ...describeLibrary(fontsForCanvas(c)).map((font) => ({ kind: 'font', ...font })),
  ]
  const data = {
    id: c.id,
    name: c.name,
    entries: [] as typeof entries,
    tokenThemes: store.getTokenThemes(c.id),
    webFonts: webFontFamilies(),
    ...(reference ? { note: REFERENCE_NOTE } : {}),
  }
  // Budget the compact JSON body, including space for the continuation offset.
  let bytes = Buffer.byteLength(JSON.stringify({ ...data, nextOffset: entries.length }))
  for (const entry of entries.slice(offset)) {
    bytes += Buffer.byteLength(JSON.stringify(entry)) + 1
    if (bytes > MAX_CANVAS_OVERVIEW_BYTES) break
    data.entries.push(entry)
  }
  const nextOffset = offset + data.entries.length
  if (!data.entries.length && nextOffset < entries.length)
    return {
      ok: false,
      error:
        'A design system entry exceeds 64 KiB. Use get_tokens, list_components or list_guidelines to read it separately.',
    }
  return {
    ok: true,
    data: { ...data, ...(nextOffset < entries.length ? { nextOffset } : {}) },
    shown: [],
  }
}
