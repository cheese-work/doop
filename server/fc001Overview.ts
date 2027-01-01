import type { Request } from 'express'
import { fromNodeHeaders } from 'better-auth/node'
import { canvasRole, guestCanvasRole } from './access.ts'
import { auth } from './auth.ts'
import { validView, viewCookie } from './canvasView.ts'
import { landingPageOf } from './componentLibrary.ts'
import { env } from './env.ts'
import { matchesFc001Build, matchesFc001Layout, readFc001Overview } from './fc001OverviewManifest.ts'
import { insertFc001Overview } from './fc001OverviewHtml.ts'
import { readMountFile } from './mountFrames.ts'
import { store } from './store.ts'
import { defaultPageId } from '../shared/pages.ts'

async function canView(req: Request, canvasId: string): Promise<boolean> {
  const capability = viewCookie(req.headers)
  if (capability !== undefined) return (await validView(capability))?.canvasId === canvasId
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
    query: { disableCookieCache: true },
  })
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return false
  return session ? !!canvasRole(session.user.id, canvas) : !!guestCanvasRole(canvas)
}

export async function createFc001Overview(file: string) {
  const overview = await readFc001Overview(file)
  return {
    canvasId: overview.canvasId,
    async html(req: Request, shell: string): Promise<string | undefined> {
      if (!(await canView(req, overview.canvasId))) return
      const canvas = await store.loadPages(overview.canvasId, [overview.pageId])
      if (
        !canvas ||
        defaultPageId({ ...canvas, landingPageId: landingPageOf(canvas) }) !== overview.pageId ||
        !matchesFc001Layout(canvas, overview)
      )
        return
      const meta = await readMountFile(
        {
          upstreamUrl: env.MOUNT_UPSTREAM_URL,
          timeoutMs: Math.min(500, env.MOUNT_UPSTREAM_TIMEOUT_MS),
        },
        overview.mount,
        'meta.json',
      )
      if (!matchesFc001Build(meta, overview) || !(await canView(req, overview.canvasId))) return
      // The layout may have changed while storage, publisher or authorization was in flight.
      const current = store.getCanvas(overview.canvasId)
      if (
        !current ||
        defaultPageId({ ...current, landingPageId: landingPageOf(current) }) !== overview.pageId ||
        !matchesFc001Layout(current, overview)
      )
        return
      return insertFc001Overview(shell, overview)
    },
  }
}
