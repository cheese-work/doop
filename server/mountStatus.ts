import type { Request, Response } from 'express'
import { mountSlug } from '../shared/mountApps.ts'
import { hasDurableCanvasAccess } from './access.ts'
import { requestView } from './canvasView.ts'
import { env } from './env.ts'
import { connectionsOn } from './github.ts'
import { store } from './store.ts'

const buildStatusPath = /^\/apps\/_builds\/status(?:\/|$)/i
const statusFilePath = /^\/apps\/_builds\/status\/([a-z0-9._-]+)\/([a-z0-9._-]+)\/status\.json$/

export function isBuildStatusPath(target: string): boolean {
  return buildStatusPath.test(decodeURIComponent(target.split('?')[0]!))
}

export async function serveBuildStatus(req: Request, res: Response, target: string) {
  res.set('Cache-Control', 'private, no-store')
  const userId = req.user?.id
  const path = decodeURIComponent(target.split('?')[0]!)
  const parts = statusFilePath.exec(path)
  if (!userId || requestView(req) || !parts || !['GET', 'HEAD'].includes(req.method)) return res.sendStatus(404)

  // Like build choices, the repository binding is visible to canvas owners, invited and workspace members.
  const canvasIds = store
    .allCanvases()
    .filter((canvas) => hasDurableCanvasAccess(userId, canvas))
    .map((c) => c.id)
  const bindings = await connectionsOn(canvasIds)
  const repositories = new Set(
    bindings.map(({ repo }) => repo.toLowerCase()).filter((repo) => mountSlug(repo) === parts[1]),
  )
  if (!repositories.size) return res.sendStatus(404)

  try {
    const response = await fetch(env.MOUNT_UPSTREAM_URL! + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(env.MOUNT_UPSTREAM_TIMEOUT_MS),
    })
    if (response.status === 404) return res.sendStatus(404)
    if (!response.ok) return res.sendStatus(502)
    const published = (await response.json()) as { repo?: unknown } | null
    // The build path is a lossy slug. Verify the publisher's canonical repository before returning its reason.
    if (typeof published?.repo !== 'string' || !repositories.has(published.repo.toLowerCase()))
      return res.sendStatus(404)
    return res.json(published)
  } catch {
    return res.sendStatus(502)
  }
}
