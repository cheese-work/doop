import { and, eq } from 'drizzle-orm'
import express from 'express'
import { createHash } from 'node:crypto'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import { canvasPages, defaultPageId, pageFrames } from '../shared/pages.ts'
import type { Actor, Canvas } from '../shared/types.ts'
import { resolveActor, setCanvasPages } from './actions.ts'
import { createAsset, fetchRemote, sniffMime } from './assets.ts'
import { runImportWrite } from './canvasWrites.ts'
import { importedPageSource } from './importer.ts'
import { canEditCanvas } from './access.ts'
import { saveFrameNow } from './db/persist.ts'
import { enqueueFigma, readFigmaJob, runFigmaJobStep, type FigmaJob } from './figmaJobs.ts'
import type { FigmaFrameResult } from '../shared/figmaJobs.ts'
import { store } from './store.ts'
import { db } from './db/index.ts'
import { integrations } from './db/schema.ts'
import type { ServerExtension } from './extensions.ts'
import { encryptionConfigured } from './secretBox.ts'

const owned = (userId: string) => and(eq(integrations.userId, userId), eq(integrations.provider, 'figma'))
const reconnect = 'Figma refused the connection. Generate a new token in Figma Settings and replace it in Integrations.'

type FigmaRecovery = 'reconnect' | 'access_denied'
const hasExpired = (expiresAt: number | null | undefined) =>
  expiresAt != null && expiresAt > 0 && expiresAt <= Date.now()

class FigmaError extends Error {
  constructor(message: string, status: number, options?: { retryAfter?: string; recovery?: FigmaRecovery }) {
    super(message)
    this.status = status
    this.retryAfter = options?.retryAfter
    this.recovery = options?.recovery
  }
  readonly status: number
  readonly retryAfter?: string
  readonly recovery?: FigmaRecovery
}

async function get<T>(path: string, token: string): Promise<T> {
  const response = await fetch(`https://api.figma.com/v1/${path}`, {
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    headers: { 'X-Figma-Token': token },
  }).catch(() => {
    throw new FigmaError('Could not reach Figma. Try again.', 502)
  })
  if (response.status === 401 || response.status === 403)
    throw new FigmaError(reconnect, response.status, { recovery: 'reconnect' })
  if (response.status === 429) {
    const retry = response.headers.get('retry-after')
    const seconds = /^\d{1,10}$/.test(retry ?? '') ? retry! : undefined
    throw new FigmaError(
      seconds ? `Figma rate limit. Retry in ${seconds} seconds.` : 'Figma rate limit. Try later.',
      429,
      { retryAfter: retry ?? undefined },
    )
  }
  if (response.status >= 500) throw new FigmaError('Figma is temporarily unavailable.', 502)
  if (!response.ok) throw new FigmaError('Figma could not open this file. Check the link and file permissions.', 422)
  return response.json() as Promise<T>
}

async function connectionStatus(userId: string) {
  const [connection] = await db.select({ expiresAt: integrations.expiresAt }).from(integrations).where(owned(userId))
  return { connected: !!connection, refused: connection?.expiresAt === 0, expired: hasExpired(connection?.expiresAt) }
}

async function connect(userId: string, token: string) {
  if (!encryptionConfigured()) throw new FigmaError('Figma requires server-side credential encryption.', 503)
  await get<unknown>('me', token)
  const now = Date.now()
  const values = { accessToken: token, expiresAt: null, accounts: [], connectedAt: now, updatedAt: now }
  await db
    .insert(integrations)
    .values({ id: nanoid(), userId, provider: 'figma', ...values })
    .onConflictDoUpdate({ target: [integrations.userId, integrations.provider], set: values })
}

const containers = new Set(['DOCUMENT', 'CANVAS', 'SECTION'])
const frames = new Set(['FRAME', 'INSTANCE', 'COMPONENT', 'COMPONENT_SET'])
const visible = (node: Layer) => node.visible !== false

const figmaNodeId = /^\d{1,15}:\d{1,15}$/
function figmaLink(raw: string) {
  const match = raw.match(/^https:\/\/(?:www\.)?figma\.com\/(?:design|file)\/([a-zA-Z0-9]{1,128})(?:[/?#]|$)/)
  if (!match?.[1]) throw new FigmaError('Paste a Figma Design link.', 400)
  const node = new URL(raw).searchParams.get('node-id')?.replace('-', ':')
  if (node && !figmaNodeId.test(node)) throw new FigmaError('Invalid Figma node ID.', 400)
  return { key: match[1], node }
}

async function figmaReader(userId: string) {
  const [connection] = await db.select().from(integrations).where(owned(userId))
  if (!connection) throw new FigmaError('Connect Figma in Integrations first.', 409, { recovery: 'reconnect' })
  if (connection.expiresAt === 0 || hasExpired(connection.expiresAt))
    throw new FigmaError(reconnect, 403, { recovery: 'reconnect' })
  return async <T>(path: string) => {
    try {
      return await get<T>(path, connection.accessToken)
    } catch (error) {
      if (error instanceof FigmaError && (error.status === 401 || error.status === 403)) {
        const refused = await get('me', connection.accessToken).then(
          () => false,
          (check: unknown) => check instanceof FigmaError && (check.status === 401 || check.status === 403),
        )
        if (refused)
          await db
            .update(integrations)
            .set({ expiresAt: 0 })
            .where(and(owned(userId), eq(integrations.connectedAt, connection.connectedAt)))
        if (!refused)
          throw new FigmaError('Figma denied access. Check file sharing and the file_content:read scope.', 403, {
            recovery: 'access_denied',
          })
      }
      throw error
    }
  }
}

const shapeTypes = new Set(['VECTOR', 'BOOLEAN_OPERATION', 'ELLIPSE', 'STAR', 'REGULAR_POLYGON', 'LINE'])
type Paint = {
  type: string
  visible?: boolean
  opacity?: number
  blendMode?: string
  color?: { r: number; g: number; b: number; a?: number }
}
type Bounds = { x: number; y: number; width: number; height: number }
const alignment = {
  MIN: 'flex-start',
  CENTER: 'center',
  MAX: 'flex-end',
  SPACE_BETWEEN: 'space-between',
  BASELINE: 'baseline',
} as const
const textAlignment = { LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFIED: 'justify' } as const
type Geometry = { path: string; windingRule?: string }
type Layer = {
  id: string
  name: string
  type: string
  visible?: boolean
  children?: Layer[]
  absoluteBoundingBox?: Bounds
  absoluteRenderBounds?: Bounds | null
  primaryAxisAlignItems?: keyof typeof alignment
  counterAxisAlignItems?: keyof typeof alignment
  layoutMode?: 'HORIZONTAL' | 'VERTICAL' | 'NONE' | 'GRID'
  layoutWrap?: string
  layoutPositioning?: string
  itemSpacing?: number
  paddingTop?: number
  paddingRight?: number
  paddingBottom?: number
  paddingLeft?: number
  characters?: string
  characterStyleOverrides?: number[]
  lineTypes?: ('NONE' | 'ORDERED' | 'UNORDERED')[]
  style?: {
    fontFamily?: string
    fontSize?: number
    fontWeight?: number
    italic?: boolean
    textAlignHorizontal?: keyof typeof textAlignment
    textAlignVertical?: string
    textDecoration?: string
    textCase?: string
    lineHeightPx?: number
    letterSpacing?: number
    paragraphSpacing?: number
    paragraphIndent?: number
    maxLines?: number | null
    textTruncation?: string
  }
  blendMode?: string
  rotation?: number
  relativeTransform?: [[number, number, number], [number, number, number]]
  effects?: { visible?: boolean }[]
  opacity?: number
  rectangleCornerRadii?: number[]
  fills?: Paint[]
  strokes?: Paint[]
  fillGeometry?: Geometry[]
  strokeGeometry?: Geometry[]
  cornerRadius?: number
  clipsContent?: boolean
  isMask?: boolean
}

const visiblePaints = (paints?: Paint[]) =>
  Array.isArray(paints) ? paints.filter((paint) => paint.visible !== false) : []
const color = (paints?: Paint[]) => {
  const paint = visiblePaints(paints)[0]
  const c = paint?.color
  return c ? `rgb(${c.r * 255} ${c.g * 255} ${c.b * 255} / ${(c.a ?? 1) * (paint.opacity ?? 1)})` : 'transparent'
}
const px = (n = 0) => `${Number(n)}px`
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
const flex = (layer?: Layer) => layer?.layoutMode === 'HORIZONTAL' || layer?.layoutMode === 'VERTICAL'
const customBlend = (mode = 'NORMAL') => mode !== 'NORMAL' && mode !== 'PASS_THROUGH'

function needsImage(layer: Layer) {
  if (layer.children?.some((child) => visible(child) && child.isMask) || layer.layoutMode === 'GRID') return true
  if (layer.layoutWrap === 'WRAP' || customBlend(layer.blendMode) || layer.rotation) return true
  if (layer.relativeTransform) {
    const [[scaleX, skewX], [skewY, scaleY]] = layer.relativeTransform
    // Translation is already accounted for by absoluteBoundingBox.
    if (Math.abs(skewX) > 1e-6 || Math.abs(skewY) > 1e-6 || scaleX < 0 || scaleY < 0) return true
  }
  if (layer.type === 'TEXT') {
    const {
      textAlignVertical = 'TOP',
      textDecoration = 'NONE',
      textCase = 'ORIGINAL',
      paragraphSpacing,
      paragraphIndent,
      maxLines,
      textTruncation,
    } = layer.style ?? {}
    if (textAlignVertical !== 'TOP' || textDecoration !== 'NONE' || textCase !== 'ORIGINAL') return true
    if (paragraphSpacing || paragraphIndent || (maxLines ?? 0) > 0 || textTruncation === 'ENDING') return true
    if (layer.lineTypes?.some((type) => type !== 'NONE')) return true
    if (layer.characterStyleOverrides?.some((id) => id !== 0)) return true
  }
  if (layer.effects?.some((effect) => effect.visible !== false)) return true
  const fills = visiblePaints(layer.fills)
  const strokes = visiblePaints(layer.strokes)
  if (
    fills.length > 1 ||
    strokes.length > 1 ||
    [...fills, ...strokes].some((paint) => paint.type !== 'SOLID' || customBlend(paint.blendMode))
  )
    return true
  if (shapeTypes.has(layer.type)) {
    const box = layer.absoluteBoundingBox
    return (
      !box?.width ||
      !box.height ||
      (strokes.length > 0 && !layer.strokeGeometry?.length) ||
      (!layer.fillGeometry?.length && !layer.strokeGeometry?.length)
    )
  }
  return strokes.length > 0 || (!frames.has(layer.type) && !['TEXT', 'GROUP', 'RECTANGLE'].includes(layer.type))
}

// Flex layout and geometry-to-SVG adapted from Vyacheslav Scherbinin (gentslava), doop-design/doop#1174.
function render(layer: Layer, images: Map<string, string>, parent?: Layer): string {
  const { x, y, width, height } = layer.absoluteBoundingBox ?? { x: 0, y: 0, width: 1, height: 1 }
  const box = parent?.absoluteBoundingBox
  const image = images.get(layer.id)
  const css = [`width:${px(width)};height:${px(height)};flex:none;box-sizing:border-box`]
  css.push(
    box && (!flex(parent) || layer.layoutPositioning === 'ABSOLUTE')
      ? `position:absolute;left:${px(x - box.x)};top:${px(y - box.y)}`
      : 'position:relative',
  )
  if (!image && flex(layer)) {
    const padding = [layer.paddingTop, layer.paddingRight, layer.paddingBottom, layer.paddingLeft].map(px).join(' ')
    css.push(
      `display:flex;flex-direction:${layer.layoutMode === 'HORIZONTAL' ? 'row' : 'column'};gap:${px(layer.itemSpacing)};padding:${padding}`,
    )
    css.push(
      `justify-content:${alignment[layer.primaryAxisAlignItems ?? 'MIN']};align-items:${alignment[layer.counterAxisAlignItems ?? 'MIN']}`,
    )
  }
  if (!image && layer.clipsContent) css.push('overflow:hidden')
  if (!image && layer.opacity !== undefined) css.push(`opacity:${Number(layer.opacity)}`)
  const font = layer.style?.fontFamily?.replace(/[^\p{L}\p{N} _-]/gu, '') || 'sans-serif'
  let content: string
  if (image) {
    // Figma's render can extend beyond the layout box (e.g. shadows and horizontal lines).
    const bounds = layer.absoluteRenderBounds ?? { x, y, width, height }
    const size = `width:${bounds.width ? px(bounds.width) : 'auto'};height:${bounds.height ? px(bounds.height) : 'auto'}`
    content = `<img src="${image}" alt="${escape(layer.name)}" style="position:absolute;max-width:none;left:${px(bounds.x - x)};top:${px(bounds.y - y)};${size}"/>`
  } else if (layer.type === 'TEXT') {
    css.push(
      `white-space:pre-wrap;color:${color(layer.fills)};font-family:${font};font-size:${px(layer.style?.fontSize ?? 16)};font-weight:${Number(layer.style?.fontWeight ?? 400)}`,
    )
    if (layer.style?.italic) css.push('font-style:italic')
    if (layer.style?.textAlignHorizontal) css.push(`text-align:${textAlignment[layer.style.textAlignHorizontal]}`)
    const { lineHeightPx, letterSpacing } = layer.style ?? {}
    if (lineHeightPx !== undefined && Number.isFinite(lineHeightPx) && lineHeightPx >= 0)
      css.push(`line-height:${px(lineHeightPx)}`)
    if (letterSpacing !== undefined && Number.isFinite(letterSpacing)) css.push(`letter-spacing:${px(letterSpacing)}`)
    content = escape(layer.characters ?? '')
  } else if (shapeTypes.has(layer.type)) {
    const paths = (geometry: Geometry[] | undefined, paint: Paint[] | undefined) =>
      (geometry ?? [])
        .map(
          ({ path, windingRule }) =>
            `<path d="${escape(path)}" fill="${color(paint)}" fill-rule="${windingRule === 'EVENODD' ? 'evenodd' : 'nonzero'}"/>`,
        )
        .join('')
    content = `<svg width="100%" height="100%" viewBox="0 0 ${Number(width)} ${Number(height)}">${paths(layer.fillGeometry, layer.fills)}${paths(layer.strokeGeometry, layer.strokes)}</svg>`
  } else {
    const radii = layer.rectangleCornerRadii?.map(px).join(' ') || px(layer.cornerRadius)
    css.push(`background:${color(layer.fills)};border-radius:${radii}`)
    content = (layer.children ?? [])
      .filter(visible)
      .map((child) => render(child, images, layer))
      .join('')
  }
  return `<div ${DOOP_ATTR.name}="${escape(layer.name)}" style="${escape(css.join(';'))}">${content}</div>`
}
const inputs = {
  url: z.string().max(2048),
  frame_ids: z.array(z.string().regex(figmaNodeId)).min(1).optional(),
}
const browserInput = z.object({ ...inputs, pageId: z.string().optional() })
export type FigmaJobInput = z.infer<typeof browserInput> & { actor: Pick<Actor, 'kind' | 'name'> }
export type FigmaManifest = {
  version?: string
  pages: { id: string; name: string }[]
  items: { pageId: string; layer: Layer }[]
}
const imageHosts = new Set([
  'figma-alpha-api.s3.us-west-2.amazonaws.com',
  'figma-alpha.s3.us-west-2.amazonaws.com',
  's3-alpha-sig.figma.com',
  's3-alpha.figma.com',
])

async function discover(job: FigmaJob, canvas: Canvas, read: Awaited<ReturnType<typeof figmaReader>>) {
  const { key, node } = figmaLink(job.input.url)
  const ids = new Set(job.input.frame_ids ?? (node ? [node] : []))
  const { document, version } = await read<{ document: Layer; version?: string }>(`files/${key}?geometry=paths`)
  const pages: FigmaManifest['pages'] = []
  const items: FigmaManifest['items'] = []
  const found = new Set<string>()
  const visit = (layer: Layer, pageId: string, selected: boolean) => {
    if (!visible(layer)) return
    if (ids.has(layer.id)) {
      selected = true
      found.add(layer.id)
    }
    if (selected && frames.has(layer.type)) {
      items.push({ layer, pageId })
      if (!ids.size) return
      selected = false
    }
    if (!selected || containers.has(layer.type))
      for (const child of layer.children ?? []) visit(child, pageId, selected)
  }
  for (const page of document.children ?? []) {
    const pageId = ids.size
      ? (job.input.pageId ?? defaultPageId(canvas))
      : createHash('sha256')
          .update(JSON.stringify([canvas.id, key, page.id]))
          .digest('hex')
          .slice(0, 20)
    if (!ids.size) pages.push({ id: pageId, name: page.name.slice(0, 100) })
    visit(page, pageId, !ids.size || ids.has(document.id))
  }
  if (found.size !== ids.size && !ids.has(document.id))
    throw new FigmaError('Check the link and selected Figma frames.', 404)
  return { version, pages, items }
}

function writable(job: FigmaJob) {
  const canvas = store.getCanvas(job.canvasId)
  if (!canvas || !canEditCanvas(job.userId, canvas))
    throw new FigmaError('Canvas edit access is required.', 403, { recovery: 'access_denied' })
  return canvas
}

function retryTime(header?: string) {
  const delay = Number(header)
  if (header && Number.isFinite(delay) && delay >= 0) return Date.now() + delay * 1000
  const date = Date.parse(header ?? '')
  return Number.isFinite(date) ? Math.max(Date.now(), date) : Date.now() + 60_000
}

async function copyFallbacks(
  job: FigmaJob,
  canvas: Canvas,
  actor: Actor,
  layer: Layer,
  key: string,
  version: string | undefined,
  read: Awaited<ReturnType<typeof figmaReader>>,
  renew: () => Promise<void>,
) {
  const fallbacks = (layers: Layer[]): Layer[] =>
    layers.filter(visible).flatMap((layer) => (needsImage(layer) ? [layer] : fallbacks(layer.children ?? [])))
  const raster = [...new Map(fallbacks([layer]).map((layer) => [layer.id, layer])).values()]
  const images = new Map<string, string>()
  for (let offset = 0; offset < raster.length; offset += 100) {
    const batch = raster.slice(offset, offset + 100)
    await renew()
    const versionQuery = version ? `&version=${encodeURIComponent(version)}` : ''
    const result = await read<{ images: Record<string, string | null> }>(
      `images/${key}?format=png&ids=${encodeURIComponent(batch.map(({ id }) => id).join(','))}${versionQuery}`,
    )
    for (const { id, name } of batch) {
      const image = URL.parse(result.images[id] ?? '')
      if (
        !image ||
        image.protocol !== 'https:' ||
        !imageHosts.has(image.hostname) ||
        image.username ||
        image.password ||
        image.port
      )
        throw new FigmaError(`Figma did not render “${name}”.`, 422)
      await renew()
      const bytes = await fetchRemote(image.href, undefined, { followRedirects: false })
      if (sniffMime(bytes) !== 'image/png') throw new FigmaError(`Figma did not return a PNG for “${name}”.`, 422)
      writable(job)
      const saved = await createAsset(bytes, { canvasId: canvas.id, ownerId: job.userId, uploadedBy: actor.name })
      images.set(id, `/a/${saved.id}.${saved.ext}`)
    }
  }
  return { images, raster }
}

export function advanceFigmaJobs() {
  return runFigmaJobStep(async (job, renew) => {
    let current: FigmaManifest['items'][number] | undefined
    try {
      const canvas = writable(job)
      const read = await figmaReader(job.userId)
      if (!job.manifest) return { manifest: await discover(job, canvas, read) }
      const { items, pages, version } = job.manifest
      const actor = resolveActor(job.input.actor)
      const existing = canvasPages(canvas)
      const additions = pages.filter((page) => !existing.some(({ id }) => id === page.id))
      if (additions.length) {
        await renew()
        setCanvasPages(canvas.id, [...canvasPages(writable(job)), ...additions], actor)
      }
      const complete = new Set(job.frames.map(({ figmaId }) => figmaId))
      current = items.find(({ layer }) => !complete.has(layer.id))
      if (!current) return { state: 'done' }
      const { layer, pageId } = current
      const { key } = figmaLink(job.input.url)
      const source = `https://www.figma.com/design/${key}?node-id=${layer.id}`
      const loaded = await store.loadPages(canvas.id, [pageId])
      const prior = loaded && pageFrames(loaded, pageId).find((frame) => importedPageSource(frame.html) === source)
      if (prior) {
        await renew()
        writable(job)
        await saveFrameNow(prior)
        return {
          frames: [...job.frames, { figmaId: layer.id, name: layer.name, frameId: prior.id, state: 'existing' }],
        }
      }
      const { images, raster } = await copyFallbacks(job, canvas, actor, layer, key, version, read, renew)
      const html = `<!doctype html><html><head><meta name="doop-import-source" content="${encodeURIComponent(source)}"><style>body{margin:0}</style></head><body>${render(layer, images)}</body></html>`
      const { x, y, width, height } = layer.absoluteBoundingBox ?? {}
      await renew()
      writable(job)
      const frame = await runImportWrite('Figma import', canvas.id, {
        type: 'create-frame',
        origin: { kind: 'new' },
        actor,
        userId: job.userId,
        input: { name: layer.name.slice(0, 80), pageId, x, y, width, height, html },
      })
      if (!frame) throw new FigmaError('The destination page is unavailable.', 404)
      await saveFrameNow(frame)
      const result: FigmaFrameResult = {
        figmaId: layer.id,
        name: layer.name,
        frameId: frame.id,
        state: 'imported',
        fallbacks: raster.map(({ name }) => name),
      }
      return { frames: [...job.frames, result] }
    } catch (error) {
      if (error instanceof FigmaError && error.status === 429)
        return { state: 'waiting', retryAt: retryTime(error.retryAfter), attempts: job.attempts, error: error.message }
      if (!(error instanceof FigmaError) || error.status >= 500) {
        if (job.attempts < 5)
          return {
            state: 'waiting',
            retryAt: Date.now() + 2000 * 2 ** job.attempts,
            attempts: job.attempts + 1,
            error: message(error),
          }
      }
      const recovery = error instanceof FigmaError ? error.recovery : undefined
      if (!current || recovery) return { state: 'paused', error: message(error), recovery }
      const result: FigmaFrameResult = {
        figmaId: current.layer.id,
        name: current.layer.name,
        state: 'failed',
        error: message(error),
      }
      return { frames: [...job.frames, result] }
    }
  })
}

async function enqueue(input: z.infer<typeof browserInput>, canvas: Canvas, userId: string, actor: Actor) {
  const { key, node } = figmaLink(input.url)
  const url = `https://www.figma.com/design/${key}${node ? `?node-id=${node}` : ''}`
  await figmaReader(userId)
  return enqueueFigma(userId, canvas.id, { ...input, url, actor: { kind: actor.kind, name: actor.name } })
}

const message = (error: unknown) =>
  error instanceof FigmaError ? error.message : 'Figma import could not finish. Try again.'
function replyError(res: express.Response, error: unknown) {
  if (error instanceof FigmaError && error.retryAfter) res.set('Retry-After', error.retryAfter)
  return res
    .status(error instanceof FigmaError ? error.status : 500)
    .json({ error: message(error), recovery: error instanceof FigmaError ? error.recovery : undefined })
}

export const figmaExtension: ServerExtension = {
  id: 'figma',
  connectionStatus,
  startWorker: () => {
    async function tick() {
      let worked = false
      try {
        worked = await advanceFigmaJobs()
      } catch {
        console.error('[figma] Could not checkpoint the import job.')
      }
      setTimeout(tick, worked ? 0 : 1000).unref()
    }
    void tick()
  },
  connectRouter: ({ respondWithStatus }) => {
    const router = express.Router()
    router.post('/token', async (req, res) => {
      const token = z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9_-]{20,400}$/)
        .safeParse(req.body?.token)
      if (!token.success) return res.status(400).json({ error: 'Enter a Figma personal access token.' })
      try {
        await connect(req.user!.id, token.data)
        await respondWithStatus(req, res)
      } catch (error) {
        return replyError(res, error)
      }
    })
    router.delete('/', async (req, res) => {
      await db.delete(integrations).where(owned(req.user!.id))
      await respondWithStatus(req, res)
    })
    return router
  },
  canvasRouter: ({ requireCanvas, takeImportSlot, undoRequest }) => {
    const router = express.Router({ mergeParams: true })
    const jobRoute: express.RequestHandler<{ id: string }> = async (req, res) => {
      if (!req.user) return res.sendStatus(401)
      if (!requireCanvas(req, res, req.params.id, 'edit')) return
      const id = typeof req.query.id === 'string' ? req.query.id : undefined
      const retry = req.method === 'POST'
      if (retry && !id) return res.sendStatus(400)
      try {
        res.json(await readFigmaJob(req.user.id, req.params.id, id, retry))
      } catch (error) {
        return replyError(res, error)
      }
    }
    router.route('/jobs').get(jobRoute).post(jobRoute)
    router.post<{ id: string }>('/', async (req, res) => {
      if (!req.user) return res.status(401).json({ error: 'Sign in to import from Figma.' })
      const canvas = requireCanvas(req, res, req.params.id, 'edit')
      if (!canvas) return
      const input = browserInput.safeParse(req.body)
      if (!input.success) return res.status(400).json({ error: 'Paste a Figma Design link.' })
      if (!takeImportSlot(req.user.id)) return res.status(429).json({ error: 'Import rate limit. Wait a minute.' })
      try {
        const actor = resolveActor({ name: req.user.name, kind: 'user' })
        res.status(202).json(await enqueue(input.data, canvas, req.user.id, actor))
      } catch (error) {
        undoRequest(res)
        return replyError(res, error)
      }
    })
    return router
  },
  registerMcpTools: (server, { ownerId, ...helpers }) => {
    server.registerTool(
      'import_figma',
      {
        title: 'Import Figma frames',
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        description:
          'Start an editable Figma import from a frame, section, page or file link. Read progress and the receipt using job_id. Set retry with job_id to retry failed frames.',
        inputSchema: {
          ...inputs,
          url: inputs.url.optional(),
          canvas_id: z.string(),
          agent_name: helpers.agentName,
          job_id: z.string().optional(),
          retry: z.boolean().optional(),
        },
      },
      async ({ canvas_id, agent_name, job_id, retry, url, ...input }) => {
        const canvas = helpers.canvasFor(canvas_id, 'edit')
        if (!canvas) return helpers.noCanvas(canvas_id)
        if (!ownerId) return helpers.err('Sign in to import from Figma.')
        try {
          if (job_id) {
            const job = await readFigmaJob(ownerId, canvas_id, job_id, retry)
            return job ? helpers.text(job) : helpers.err('Figma job not found.')
          }
          if (!url) return helpers.err('Provide a Figma URL or job ID.')
          if (!helpers.takeImportSlot(ownerId)) return helpers.err('Import rate limit. Wait a minute.')
          return helpers.text(await enqueue({ ...input, url }, canvas, ownerId, helpers.actorFrom(agent_name)))
        } catch (error) {
          return helpers.err(message(error))
        }
      },
    )
  },
}
