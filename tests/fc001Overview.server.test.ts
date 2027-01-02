import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, expect, it } from 'vitest'
import { mountMarkerHtml } from '../shared/mountApps.ts'
import { Client, startServer, type Server } from './harness.ts'

let server: Server
const mount = '/api/mounts/apps/fc001/main/'
const digest = 'a'.repeat(64)
const meta = {
  buildId: 'test-build',
  sha: 'b'.repeat(40),
  snapshotPreviews: Object.fromEntries(Array.from({ length: 43 }, (_, index) => ['screen' + index, digest])),
}
const upstream = createServer((_req, res) =>
  res.setHeader('Content-Type', 'application/json').end(JSON.stringify(meta)),
)

afterAll(async () => {
  await server?.stop()
  upstream.close()
})

it('inlines only an authorized, current FC001 overview in the first document', async () => {
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const address = upstream.address()
  if (!address || typeof address === 'string') throw new Error('missing upstream listener')
  const env = {
    NODE_ENV: 'production',
    BETTER_AUTH_SECRET: 'test-only-fc001-overview-secret-at-least-32-characters',
    REQUIRE_EMAIL_VERIFICATION: 'false',
    MOUNT_UPSTREAM_URL: 'http://127.0.0.1:' + address.port,
  }
  server = await startServer(env)
  const owner = await new Client(server).signUp('fc001-owner@test.dev', 'Owner')
  const outsider = await new Client(server).signUp('fc001-outsider@test.dev', 'Outsider')
  const { id: canvasId } = (await (await owner.post('/api/canvases', { name: 'FC001 staging' })).json()) as {
    id: string
  }
  const path = '/c/' + canvasId
  const { secret } = (await (await owner.post('/api/agent-keys', { name: 'Firefox viewer' })).json()) as {
    secret: string
  }
  const keys = (await (await owner.get('/api/agent-keys')).json()) as { id: string }[]
  const createPicture = await owner.post('/api/canvases/' + canvasId + '/frames', {
    name: 'Other picture',
    x: 5000,
    y: 0,
    width: 390,
    height: 844,
    html: '<p>Non-mount frame</p>',
  })
  expect(createPicture.ok).toBe(true)
  const { id: otherFrameId } = (await createPicture.json()) as { id: string }
  const frames = []
  for (let index = 0; index < 43; index++) {
    const geometry = { x: (index % 9) * 440, y: Math.floor(index / 9) * 900, width: 390, height: 844 }
    const screen = 'screen' + index
    const response = await owner.post('/api/canvases/' + canvasId + '/frames', {
      name: screen,
      ...geometry,
      html: mountMarkerHtml(mount + '?screen=' + screen),
    })
    expect(response.ok).toBe(true)
    const { id } = (await response.json()) as { id: string }
    frames.push({ id, ...geometry, screen, digest })
  }
  mkdirSync(join(server.dataDir, 'dist'))
  writeFileSync(join(server.dataDir, 'dist/index.html'), '<html><head></head><body><div id="root"></div></body></html>')
  const baselineResponse = await owner.get(path)
  const baseline = await baselineResponse.text()
  expect(baseline).not.toContain('fc001-overview')
  const file = join(server.dataDir, 'overview.json')
  const image = await sharp({ create: { width: 252, height: 305, channels: 3, background: 'red' } })
    .webp()
    .toBuffer()
  writeFileSync(
    file,
    JSON.stringify({
      canvasId,
      pageId: canvasId + ':page1',
      mount,
      buildId: meta.buildId,
      commit: meta.sha,
      frames,
      otherFrames: [{ id: otherFrameId, x: 5000, y: 0, width: 390, height: 844 }],
      image: image.toString('base64'),
      imageDigest: createHash('sha256').update(image).digest('hex'),
    }),
  )
  const dir = server.dataDir
  await server.settleWrites()
  await server.stop({ keepData: true })
  server = await startServer({ ...env, DOOP_FC001_OVERVIEW_FILE: join(dir, 'missing.json') }, dir)
  expect((await fetch(server.base + '/healthz')).ok).toBe(true)
  const fallback = await owner.get(path)
  expect(await fallback.text()).toBe(baseline)
  expect(fallback.headers.get('cache-control')).toBe(baselineResponse.headers.get('cache-control'))
  await server.stop({ keepData: true })
  server = await startServer({ ...env, DOOP_FC001_OVERVIEW_FILE: file }, dir)

  const allowed = await owner.get(path)
  expect(allowed.headers.get('cache-control')).toBe('private, no-store')
  expect(await allowed.text()).toContain('id="fc001-overview"')
  expect(await (await outsider.get(path)).text()).toBe(baseline)
  expect(await (await fetch(server.base + path, { headers: { cookie: 'doop_canvas_view=invalid' } })).text()).toBe(
    baseline,
  )
  expect(await (await owner.get(path + '?frame=' + frames[0]!.id)).text()).toBe(baseline)

  const ticketResponse = await fetch(server.base + '/mcp', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + secret,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'open_canvas_view', arguments: { canvas_id: canvasId } },
    }),
  })
  const issued = (await ticketResponse.json()) as { result: { content: { text: string }[] } }
  const viewerUrl = (JSON.parse(issued.result.content[0]!.text) as { url: string }).url
  const redeemed = await fetch(server.base + '/canvas-view', {
    method: 'POST',
    headers: { Origin: server.base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket: new URL(viewerUrl).hash.slice(1) }),
  })
  expect(redeemed.ok).toBe(true)
  const cookie = redeemed.headers.getSetCookie()[0]!.split(';')[0]!
  const scoped = () => fetch(server.base + path, { headers: { cookie } }).then((res) => res.text())
  expect(await scoped()).toContain('id="fc001-overview"')
  expect((await owner.delete('/api/agent-keys/' + keys[0]!.id)).ok).toBe(true)
  expect(await scoped()).toBe(baseline)

  expect((await owner.patch('/api/canvases/' + canvasId, { linkAccess: 'view' })).ok).toBe(true)
  expect((await fetch(server.base + mount + 'meta.json')).status).toBe(401)
  expect(await (await fetch(server.base + path)).text()).toBe(baseline)
  expect(await (await owner.get(path)).text()).toContain('id="fc001-overview"')

  meta.buildId = 'another-build'
  expect(await (await owner.get(path)).text()).toBe(baseline)
  meta.buildId = 'test-build'
  expect((await owner.patch('/api/frames/' + frames[0]!.id, { x: 1 })).ok).toBe(true)
  expect(await (await owner.get(path)).text()).toBe(baseline)
}, 90000)
