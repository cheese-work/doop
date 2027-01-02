import { and, eq } from 'drizzle-orm'
import express from 'express'
import { nanoid } from 'nanoid'
import { z } from 'zod'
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
      { retryAfter: seconds },
    )
  }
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

type Node = { id: string; name: string; type: string; visible?: boolean; children?: Node[] }
const containers = new Set(['DOCUMENT', 'CANVAS', 'SECTION'])
const frames = new Set(['FRAME', 'INSTANCE', 'COMPONENT', 'COMPONENT_SET'])
const visible = (node: Node) => node.visible !== false

function collect(nodes: Node[]): Node[] {
  return nodes.filter(visible).flatMap((node) => (containers.has(node.type) ? collect(node.children ?? []) : [node]))
}

function figmaLink(raw: string) {
  const match = raw.match(/^https:\/\/(?:www\.)?figma\.com\/(?:design|file)\/([a-zA-Z0-9]{1,128})(?:[/?#]|$)/)
  if (!match?.[1]) throw new FigmaError('Paste a Figma Design link.', 400)
  const node = new URL(raw).searchParams.get('node-id')
  if (node && !/^\d{1,15}[:-]\d{1,15}$/.test(node)) throw new FigmaError('Invalid Figma node ID.', 400)
  return { key: match[1], node: node?.replace('-', ':') }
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

async function listFrames(url: string, userId: string) {
  const { key, node } = figmaLink(url)
  const read = await figmaReader(userId)
  const roots = node
    ? Object.values(
        (await read<{ nodes: Record<string, { document: Node } | null> }>(`files/${key}/nodes?ids=${node}`)).nodes,
      ).flatMap((entry) => (entry ? [entry.document] : []))
    : [(await read<{ document: Node }>(`files/${key}`)).document]
  return {
    frames: collect(roots)
      .filter((layer) => frames.has(layer.type))
      .map(({ id, name }) => ({ id, name })),
  }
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
  canvasRouter: ({ requireCanvas, takeImportSlot }) => {
    const router = express.Router({ mergeParams: true })
    router.post<{ id: string }>('/', async (req, res) => {
      if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
      if (!req.user) return res.status(401).json({ error: 'Sign in to open a Figma file.' })
      const url = z.string().max(2048).safeParse(req.body?.url)
      if (!url.success) return res.status(400).json({ error: 'Paste a Figma Design link.' })
      if (!takeImportSlot(req.user.id)) return res.status(429).json({ error: 'Import rate limit. Wait a minute.' })
      try {
        res.json(await listFrames(url.data, req.user.id))
      } catch (error) {
        return replyError(res, error)
      }
    })
    return router
  },
}
