import { eq } from 'drizzle-orm'
import { db } from './db/index.ts'
import { user } from './db/auth-schema.ts'
import express, { type Express, type Request } from 'express'
import type { IncomingHttpHeaders } from 'node:http'
import { fromNodeHeaders } from 'better-auth/node'
import { auth } from './auth.ts'
import { isAgentKeySecret, verifyAgentKey } from './agentKeys.ts'
import { rememberPending, takePending } from './editorConnect.ts'
import { store } from './store.ts'
import { canvasRole } from './access.ts'
import { detectMountUrl, isSafeMountPath } from '../shared/mountApps.ts'
import { env } from './env.ts'

interface View {
  userId: string
  canvasId: string
  bearer: string
  expires: number
}
const tickets = new Map<string, View>()
const views = new Map<string, View>()
const requests = new WeakMap<Request, View>()
const COOKIE = 'doop_canvas_view'
export const requestView = (req: Request) => requests.get(req)
export function viewCookie(headers: IncomingHttpHeaders): string | undefined {
  return headers.cookie
    ?.split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(COOKIE + '='))
    ?.slice(COOKIE.length + 1)
}
export async function validView(id: string | undefined): Promise<View | null> {
  const view = id ? views.get(id) : undefined
  if (!view || view.expires <= Date.now()) return null
  const headers = new Headers({ authorization: `Bearer ${view.bearer}` })
  const session = isAgentKeySecret(view.bearer)
    ? await verifyAgentKey(view.bearer)
    : await auth.api.getMcpSession({ headers }).catch(() => null)
  const canvas = store.getCanvas(view.canvasId)
  // The general MCP ban helper caches for a minute; a view must end on the next check.
  const [account] = await db.select({ banned: user.banned }).from(user).where(eq(user.id, view.userId))
  return session?.userId === view.userId && account && !account.banned && canvas && canvasRole(view.userId, canvas)
    ? view
    : null
}
export async function mintView(userId: string, canvasId: string, bearer: string) {
  const canvas = store.getCanvas(canvasId)
  if (!canvas || !canvasRole(userId, canvas)) throw new Error('no canvas access')
  await store.load(canvasId)
  const ticket = rememberPending(tickets, { userId, canvasId, bearer, expires: Date.now() + 60000 })
  return { url: `${env.CANVAS_VIEW_ORIGIN ?? env.BETTER_AUTH_URL}/canvas-view#${ticket}`, expires_in: 60 }
}
function mountAllowed(path: string, view: View): boolean {
  // Use the mount publisher's validator, including encoded branch separators.
  if (!isSafeMountPath(path)) return false
  if ([...decodeURIComponent(path)].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false
  return (
    store.getCanvas(view.canvasId)?.frames.some((frame) => {
      const url = detectMountUrl(frame.html)
      const root = url && /^\/api\/mounts\/apps\/[^/]+\/[^/?#]+\//.exec(url)?.[0]
      return !!root && path.startsWith(root) && !/\/(source|status)\.json(?:[./]|$)/i.test(decodeURIComponent(path))
    }) ?? false
  )
}
export function mountCanvasView(app: Express): void {
  app.get('/canvas-view', (_req, res) => {
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    })
    res.type('html')
      .send(`<!doctype html><title>Read-only canvas</title><h1>Open read-only agent canvas</h1><p>This view cannot sign you into an account. Use a fresh browser context.</p><button id="open">Open canvas</button><p id="error"></p><script>
const ticket = location.hash.slice(1); history.replaceState(null, '', '/canvas-view');
document.getElementById('open').onclick = async () => {
 const r = await fetch('/canvas-view', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ticket})});
 if (r.ok) location.replace((await r.json()).path); else document.getElementById('error').textContent = 'Link refused or expired. Use a fresh browser context and request another link.';
};</script>`)
  })
  app.post('/canvas-view', express.json(), async (req, res) => {
    res.set('Cache-Control', 'no-store')
    // A foreign origin cannot choose the account a browser will view.
    if (req.get('origin') !== `${req.protocol}://${req.get('host')}` || req.get('sec-fetch-site') === 'cross-site')
      return res.sendStatus(403)
    if (await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })) return res.sendStatus(409)
    const entry = takePending(tickets, req.body?.ticket)
    if (!entry) return res.sendStatus(403)
    const id = rememberPending(views, { ...entry, expires: Date.now() + 10 * 60000 })
    if (!(await validView(id))) {
      views.delete(id)
      return res.sendStatus(403)
    }
    res.cookie(COOKIE, id, { httpOnly: true, secure: req.secure, sameSite: 'strict', maxAge: 10 * 60000, path: '/' })
    res.json({ path: `/c/${entry.canvasId}` })
  })
  app.use(async (req, res, next) => {
    const id = viewCookie(req.headers)
    if (!id || !req.path.toLowerCase().startsWith('/api')) return next()
    const view = await validView(id)
    res.set('Cache-Control', 'no-store')
    if (!view) {
      res.clearCookie(COOKIE, { httpOnly: true, secure: req.secure, sameSite: 'strict', path: '/' })
      return res.sendStatus(403)
    }
    // Remain a guest in the SPA: never expose an account identity or auth session.
    if (req.method === 'GET' && req.path === '/api/auth/get-session') return res.json(null)
    const path = req.originalUrl.split('?')[0]!
    const picture = /^\/api\/frames\/([^/]+)\/mount-picture$/.exec(path)
    const pictureAllowed =
      req.method === 'GET' &&
      !!picture &&
      !!store.getCanvas(view.canvasId)?.frames.some((frame) => frame.id === picture[1])
    if (!pictureAllowed && (!['GET', 'HEAD'].includes(req.method) || !mountAllowed(path, view)))
      return res.sendStatus(403)
    requests.set(req, view)
    req.user = { id: view.userId, name: 'Agent canvas viewer', email: '', image: null }
    next()
  })
}
