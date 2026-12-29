import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { mountMarkerHtml } from '../shared/mountApps.ts'
import WebSocket from 'ws'
import sharp from 'sharp'
import { once } from 'node:events'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
let server: Server
let owner: Client
let key: string
let keyId: string
let canvas: string
const upstream = createServer((req, res) => {
  if (req.url?.includes('meta.json')) {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ buildId: 'camera', sha: 'a'.repeat(40) }))
    return
  }
  res.setHeader('Cache-Control', 'public, max-age=3600')
  res.end('mount bytes')
})
beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const address = upstream.address()
  if (!address || typeof address === 'string') throw new Error('no upstream')
  server = await startServer({
    ADMIN_EMAILS: 'boss-view@test.dev',
    MOUNT_UPSTREAM_URL: `http://127.0.0.1:${address.port}`,
  })
  owner = await new Client(server).signUp('view@test.dev', 'Viewer')
  key = ((await (await owner.post('/api/agent-keys', { name: 'camera' })).json()) as { secret: string }).secret
  canvas = ((await (await owner.post('/api/canvases', { name: 'Private' })).json()) as { id: string }).id
  keyId = ((await (await owner.get('/api/agent-keys')).json()) as { id: string }[])[0]!.id
}, 70000)
afterAll(async () => {
  await server?.stop()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
})
async function ticket(id = canvas, credential = key) {
  const r = await fetch(server.base + '/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${credential}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'open_canvas_view', arguments: { canvas_id: id } },
    }),
  })
  return (await r.json()) as { result: { content: { text: string }[]; isError?: boolean } }
}
it('issues a single-use private canvas capability with no general account access', async () => {
  const result = await ticket()
  expect(result.result.isError).not.toBe(true)
  const { url } = JSON.parse(result.result.content[0]!.text) as { url: string }
  expect(url).toContain('#')
  expect(new URL(url).origin).toBe(server.base)
  const redeem = () =>
    fetch(server.base + '/canvas-view', {
      method: 'POST',
      headers: {
        Origin: server.base,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ticket: new URL(url).hash.slice(1) }),
    })
  const opened = await redeem()
  expect(opened.status).toBe(200)
  const cookie = opened.headers.getSetCookie()[0]!.split(';')[0]!
  expect((await redeem()).status).toBe(403)
  const headers = { Cookie: cookie }
  for (const path of ['/api/admin/users', '/api/agent-keys', '/api/canvases/other'])
    expect((await fetch(server.base + path, { headers })).status).toBe(403)
  expect((await fetch(server.base + '/api/canvases', { method: 'POST', headers })).status).toBe(403)
  const viewer = new Client(server)
  const [name, value] = cookie.split('=')
  viewer.cookies.set(name!, value!)
  expect(await viewer.joinWs(canvas)).toEqual({ kind: 'init' })
  expect(await viewer.joinWs('other')).toEqual({ kind: 'closed', code: 4403 })
})
it('explains how to request access without revealing whether a private canvas exists', async () => {
  const visitor = await new Client(server).signUp('visitor-view@test.dev', 'Visitor')
  const credential = ((await (await visitor.post('/api/agent-keys', { name: 'visitor' })).json()) as { secret: string })
    .secret
  const denied = (await ticket(canvas, credential)).result
  const missing = (await ticket('absent', credential)).result
  expect(denied.isError).toBe(true)
  expect(missing.isError).toBe(true)
  expect(denied.content[0]!.text).toContain('ask its owner to share it with the connected account')
  expect(denied.content[0]!.text.replace(canvas, 'absent')).toBe(missing.content[0]!.text)
})

async function link(id = canvas) {
  const result = await ticket(id)
  return new URL((JSON.parse(result.result.content[0]!.text) as { url: string }).url).hash.slice(1)
}
function redeem(value: string, extra: Record<string, string> = {}) {
  return fetch(server.base + '/canvas-view', {
    method: 'POST',
    headers: {
      Origin: server.base,
      'Content-Type': 'application/json',
      ...extra,
    },
    body: JSON.stringify({ ticket: value }),
  })
}
it('keeps a scoped view read-only when the canvas role is refreshed', async () => {
  const created = await owner.post('/api/canvases', { name: 'Scoped view role' })
  expect(created.status).toBe(200)
  const { id } = (await created.json()) as { id: string }
  const opened = await redeem(await link(id))
  expect(opened.status).toBe(200)
  const cookie = opened.headers.getSetCookie()[0]!.split(';')[0]!
  const ws = new WebSocket(server.base.replace('http:', 'ws:') + '/ws', { headers: { Cookie: cookie } })
  try {
    await once(ws, 'open')
    const init = once(ws, 'message')
    ws.send(JSON.stringify({ type: 'join', canvasId: id, clientId: 'camera-role', name: 'camera', kind: 'user' }))
    const [raw] = await init
    expect(JSON.parse(String(raw))).toMatchObject({ type: 'init', canvas: { role: 'view' } })

    const update = once(ws, 'message')
    expect((await owner.patch('/api/canvases/' + id, { linkAccess: 'view' })).status).toBe(200)
    const [message] = await update
    expect(JSON.parse(String(message))).toMatchObject({ type: 'role', role: 'view', approver: false })
  } finally {
    ws.close()
  }
})
it('refuses cross-origin redemption and an existing human session', async () => {
  const value = await link()
  expect((await redeem(value, { Origin: 'https://attacker.invalid' })).status).toBe(403)
  expect((await redeem(value, { Cookie: owner.header() })).status).toBe(409)
  const answers = await Promise.all([redeem(value), redeem(value)])
  expect(answers.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 403])
})
it('does not grant access to a private canvas of another account', async () => {
  const other = await new Client(server).signUp('other-view@test.dev', 'Other')
  const privateCanvas = (await (await other.post('/api/canvases', { name: 'Secret' })).json()) as { id: string }
  expect((await ticket(privateCanvas.id)).result.isError).toBe(true)
})
it('serves only mounts referenced by this canvas, without a public cache', async () => {
  await owner.post(`/api/canvases/${canvas}/frames`, {
    name: 'Home',
    width: 390,
    height: 844,
    html: mountMarkerHtml('/api/mounts/apps/demo/main/'),
    x: 0,
    y: 0,
  })
  const opened = await redeem(await link())
  const headers = { Cookie: opened.headers.getSetCookie()[0]!.split(';')[0]! }
  const allowed = await fetch(server.base + '/api/mounts/apps/demo/main/index.html', { headers })
  expect(allowed.status).toBe(200)
  expect(await allowed.text()).toBe('mount bytes')
  expect(allowed.headers.get('cache-control')).toBe('private, no-store')
  for (const path of [
    '/api/mounts/apps/other/main/index.html',
    '/api/mounts/apps/demo/main/source.json',
    '/api/mounts/apps/demo/main/status.json',
    '/api/mounts/apps/demo/main/%2e%2e/other/file',
    '/API/admin/users',
  ])
    expect((await fetch(server.base + path, { headers })).status).toBe(403)
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH'])
    expect((await fetch(server.base + '/api/mounts/compile-check', { method, headers })).status).toBe(403)
})
it('reads saved pictures only on the capability canvas and refuses writes', async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } })
    .png()
    .toBuffer()
  const otherCanvas = ((await (await owner.post('/api/canvases', { name: 'Other pictures' })).json()) as { id: string })
    .id
  const paths: string[] = []
  for (const id of [canvas, otherCanvas]) {
    const frame = (await (
      await owner.post(`/api/canvases/${id}/frames`, {
        name: 'Saved picture',
        html: mountMarkerHtml('/api/mounts/apps/demo/main/'),
        width: 390,
        height: 844,
      })
    ).json()) as { id: string }
    const path = `/api/frames/${frame.id}/mount-picture`
    expect((await owner.post(path, { buildId: 'camera', png: png.toString('base64') })).status).toBe(200)
    paths.push(path)
  }
  const opened = await redeem(await link())
  const headers = { Cookie: opened.headers.getSetCookie()[0]!.split(';')[0]! }
  const allowed = await fetch(server.base + paths[0]!, { headers })
  expect(allowed.status).toBe(200)
  expect(allowed.headers.get('cache-control')).toBe('private, no-store')
  expect(Buffer.from(await allowed.arrayBuffer())).toEqual(png)
  expect((await fetch(server.base + paths[1]!, { headers })).status).toBe(403)
  expect((await fetch(server.base + '/api/frames/absent/mount-picture', { headers })).status).toBe(403)
  for (const path of paths)
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
      expect((await fetch(server.base + path, { method, headers })).status).toBe(403)
})
it('renders a published encoded branch and refuses traversal/control paths', async () => {
  const root = '/api/mounts/apps/demo/design%2Fcart/'
  await owner.post(`/api/canvases/${canvas}/frames`, {
    name: 'Encoded branch',
    width: 390,
    height: 844,
    html: mountMarkerHtml(root),
    x: 0,
    y: 0,
  })
  const opened = await redeem(await link())
  const headers = { Cookie: opened.headers.getSetCookie()[0]!.split(';')[0]! }
  for (const suffix of ['index.html', 'engine.12345678.wasm']) {
    expect((await owner.get(root + suffix)).status).toBe(200)
    expect((await fetch(server.base + root + suffix, { headers })).status).toBe(200)
  }
  for (const suffix of ['%2e%2e/other', '%252e%252e/other', '%5cother', '%00other', '%73tatus.json'])
    expect((await fetch(server.base + root + suffix, { headers })).status).toBe(403)
})
it('supports OAuth and ends the view when that connection is revoked', async () => {
  const callback = 'http://localhost:9876/callback'
  const registered = (await (
    await new Client(server).post('/api/auth/mcp/register', {
      client_name: 'Camera',
      redirect_uris: [callback],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    })
  ).json()) as { client_id: string }
  const verifier = randomBytes(32).toString('base64url')
  const params = new URLSearchParams({
    client_id: registered.client_id,
    response_type: 'code',
    redirect_uri: callback,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    scope: 'openid offline_access',
    state: 'st',
  })
  const auth = await owner.navigate('/api/auth/mcp/authorize?' + params)
  let location = new URL(auth.location!, server.base)
  if (location.pathname === '/oauth/consent') {
    const consent = await owner.post('/api/mcp-consent', { accept: true, oauth_query: location.search.slice(1) })
    location = new URL(((await consent.json()) as { redirectURI: string }).redirectURI)
  }
  const tokens = (await (
    await fetch(server.base + '/api/auth/mcp/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: location.searchParams.get('code')!,
        client_id: registered.client_id,
        redirect_uri: callback,
        code_verifier: verifier,
      }),
    })
  ).json()) as { access_token: string }
  expect(tokens.access_token).toBeTruthy()
  const response = await ticket(canvas, tokens.access_token)
  const value = new URL((JSON.parse(response.result.content[0]!.text) as { url: string }).url).hash.slice(1)
  const opened = await redeem(value)
  expect(opened.status).toBe(200)
  const headers = { Cookie: opened.headers.getSetCookie()[0]!.split(';')[0]! }
  expect((await fetch(server.base + '/api/mounts/apps/demo/main/index.html', { headers })).status).toBe(200)
  expect((await owner.delete('/api/mcp-connections/' + encodeURIComponent(registered.client_id))).status).toBe(200)
  expect((await fetch(server.base + '/api/mounts/apps/demo/main/index.html', { headers })).status).toBe(403)
})
it('refuses an expired ticket even on its first use', async () => {
  const value = await link()
  await new Promise((resolve) => setTimeout(resolve, 61000))
  expect((await redeem(value)).status).toBe(403)
}, 65000)
it('revoking a key blocks HTTP, pending tickets and an already joined socket before more data', async () => {
  const pending = await link()
  const opened = await redeem(await link())
  const cookie = opened.headers.getSetCookie()[0]!.split(';')[0]!
  const ws = new WebSocket(server.base.replace('http:', 'ws:') + '/ws', { headers: { Cookie: cookie } })
  await once(ws, 'open')
  const init = once(ws, 'message')
  ws.send(JSON.stringify({ type: 'join', canvasId: canvas, clientId: 'camera', name: 'camera', kind: 'user' }))
  const [raw] = await init
  const data = JSON.parse(String(raw)) as { canvas: { role: string }; tasks: unknown[]; comments: unknown[] }
  expect(data.canvas.role).toBe('view')
  expect(data.tasks).toEqual([])
  expect(data.comments).toEqual([])
  const leaked: unknown[] = []
  ws.on('message', (value) => leaked.push(String(value)))
  const closed = once(ws, 'close')
  expect((await owner.delete('/api/agent-keys/' + keyId)).status).toBe(200)
  await owner.patch('/api/canvases/' + canvas, { name: 'After revoke' })
  ws.send(JSON.stringify({ type: 'pages:shown', pageIds: [] }))
  const [code] = await closed
  expect(code).toBe(4403)
  expect(leaked).toEqual([])
  expect((await redeem(pending)).status).toBe(403)
  expect(
    (await fetch(server.base + '/api/mounts/apps/demo/main/index.html', { headers: { Cookie: cookie } })).status,
  ).toBe(403)
})

it('banning the account ends its view', async () => {
  const boss = await new Client(server).signUp('boss-view@test.dev', 'Boss')
  const nextKey = ((await (await owner.post('/api/agent-keys', { name: 'ban camera' })).json()) as { secret: string })
    .secret
  const response = await ticket(canvas, nextKey)
  const value = new URL((JSON.parse(response.result.content[0]!.text) as { url: string }).url).hash.slice(1)
  const opened = await redeem(value)
  expect(opened.status).toBe(200)
  const id = ((await (await owner.get('/api/me')).json()) as { id: string }).id
  expect((await boss.post('/api/auth/admin/ban-user', { userId: id })).status).toBe(200)
  expect(
    (
      await fetch(server.base + '/api/mounts/apps/demo/main/index.html', {
        headers: { Cookie: opened.headers.getSetCookie()[0]!.split(';')[0]! },
      })
    ).status,
  ).toBe(403)
})

it('clears an expired capability cookie so the next request can sign in normally', async () => {
  const guest = new Client(server)
  guest.cookies.set('doop_canvas_view', 'expired-view')
  const refused = await guest.get('/api/auth/get-session')
  expect(refused.status).toBe(403)
  expect(refused.headers.getSetCookie().some((value) => value.startsWith('doop_canvas_view=;'))).toBe(true)
  expect((await guest.get('/api/auth/get-session')).status).toBe(200)
  await guest.signUp('recovered-camera@test.dev', 'Recovered')
})
