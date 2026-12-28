import { createServer, get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client, startServer, startServerWithMountOrigin, type Server } from './harness.ts'

const upstream = createServer((_req, res) => {
  res.setHeader('Content-Type', 'text/html')
  res.end('<!doctype html><title>mount origin fixture</title>')
})
const page = '/api/mounts/apps/demo/main/'
let viewer: Server
let disabled: Server
let mount: string
beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const upstreamOrigin = 'http://127.0.0.1:' + (upstream.address() as AddressInfo).port
  const configured = await startServerWithMountOrigin({ MOUNT_UPSTREAM_URL: upstreamOrigin })
  viewer = configured
  mount = configured.mount
  disabled = await startServer({ MOUNT_UPSTREAM_URL: upstreamOrigin })
}, 90_000)

afterAll(async () => {
  await Promise.all([viewer?.stop(), disabled?.stop()])
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
})

const navigate = (url: string, cookie: string) =>
  new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get(url, { headers: { 'sec-fetch-mode': 'navigate', accept: 'text/html', cookie } }, (response) =>
      resolve(response.resume()),
    ).on('error', reject)
  })

const documentRequest = { headers: { accept: 'text/html' }, redirect: 'manual' as const }

it('fails closed without a mount origin, including direct non-navigation requests for HTML', async () => {
  const account = await new Client(disabled).signUp('mount-off@example.test', 'Mount Off')
  const navigation = await navigate(disabled.base + page, account.header())
  expect(navigation.statusCode).toBe(503)
  expect(navigation.headers.location).toBeUndefined()
  const raw = await account.req(page)
  expect(raw.status).toBe(503)
  expect(raw.headers.get('location')).toBeNull()
})

it('keeps the launch session gate and serves valid read-only tickets on the mount origin alone', async () => {
  expect((await fetch(viewer.base + page, documentRequest)).status).toBe(401)
  const account = await new Client(viewer).signUp('mount-on@example.test', 'Mount On')
  const launch = await navigate(viewer.base + page, account.header())
  expect(launch.statusCode).toBe(302)
  const location = new URL(launch.headers.location!)
  expect(location.origin).toBe(mount)
  const direct = await fetch(location, documentRequest)
  expect(direct.status).toBe(200)
  expect(direct.headers.get('content-security-policy')).toContain('allow-same-origin')
  expect(direct.headers.has('set-cookie')).toBe(false)
  expect(await direct.text()).toContain('mount origin fixture')
  expect((await fetch(viewer.base + location.pathname)).status).toBe(404)
  expect((await fetch(mount + '/api/me')).status).toBe(404)
})
