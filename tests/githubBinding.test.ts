import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

/**
 * RC-282 slice 1: a canvas bound to a GitHub repo/branch (its newest
 * `github_connections` row) reports the branch head commit and when doop last
 * read it, for the Cooper canvas header. A fake GitHub answers the API; the
 * branch head moves between reads the way a push moves it.
 */

const TOKEN = 'github_pat_binding_test_secret'
const SHA_1 = 'a'.repeat(40)
const SHA_2 = 'b'.repeat(40)

let head = SHA_1
let headStatus = 200
const asked: string[] = []

function startFakeGithub(): Promise<HttpServer> {
  const fake = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    asked.push(`${url.pathname} ${req.headers.accept ?? ''}`)
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end()
    if (url.pathname === '/repos/tevo-studio/sa004-vpn')
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ default_branch: 'main' }))
    if (url.pathname === '/repos/tevo-studio/sa004-vpn/commits/main') {
      if (headStatus !== 200) return res.writeHead(headStatus).end()
      return res.writeHead(200, { 'content-type': 'application/vnd.github.sha' }).end(head)
    }
    res.writeHead(404).end()
  })
  return new Promise((resolve) => fake.listen(0, '127.0.0.1', () => resolve(fake)))
}

let server: Server
let fakeGithub: HttpServer

beforeAll(async () => {
  fakeGithub = await startFakeGithub()
  server = await startServer({
    GITHUB_API_URL: `http://127.0.0.1:${(fakeGithub.address() as AddressInfo).port}`,
  })
}, 70_000)

afterAll(() => {
  server?.stop()
  fakeGithub?.close()
})

describe('canvas ↔ GitHub repo/branch binding', () => {
  let owner: Client
  let stranger: Client
  let canvasId: string

  beforeAll(async () => {
    owner = await new Client(server).signUp('bind-owner@test.dev', 'Owner')
    stranger = await new Client(server).signUp('bind-stranger@test.dev', 'Stranger')
    canvasId = (await (await owner.post('/api/canvases', { name: 'Cooper SA004' })).json()).id
  })

  it('reports no binding for a canvas with no repo connected', async () => {
    const res = await owner.get(`/api/canvases/${canvasId}/github/binding`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ binding: null })
  })

  it('shows the bound repo, branch, head SHA and last-synced time, never the token', async () => {
    const connect = await owner.post(`/api/canvases/${canvasId}/github`, {
      repo: 'tevo-studio/sa004-vpn',
      token: TOKEN,
    })
    expect(connect.status).toBe(200)
    const before = Date.now()
    const res = await owner.get(`/api/canvases/${canvasId}/github/binding`)
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain(TOKEN)
    const { binding } = JSON.parse(text)
    expect(binding).toMatchObject({ repo: 'tevo-studio/sa004-vpn', branch: 'main', via: 'token', sha: SHA_1 })
    expect(binding.checkedAt).toBeGreaterThanOrEqual(before)
    expect(binding.error).toBeUndefined()
    expect(asked).toContain('/repos/tevo-studio/sa004-vpn/commits/main application/vnd.github.sha')
  })

  it('follows the branch head when a push moves it', async () => {
    head = SHA_2
    const { binding } = await (await owner.get(`/api/canvases/${canvasId}/github/binding`)).json()
    expect(binding.sha).toBe(SHA_2)
  })

  it('keeps the last known head and says why when GitHub cannot be read', async () => {
    const { binding: good } = await (await owner.get(`/api/canvases/${canvasId}/github/binding`)).json()
    headStatus = 502
    const { binding } = await (await owner.get(`/api/canvases/${canvasId}/github/binding`)).json()
    expect(binding.sha).toBe(SHA_2)
    expect(binding.checkedAt).toBe(good.checkedAt)
    expect(binding.error).toMatch(/502/)
    headStatus = 200
  })

  it('refuses a stranger', async () => {
    expect((await stranger.get(`/api/canvases/${canvasId}/github/binding`)).status).toBe(403)
  })
})
