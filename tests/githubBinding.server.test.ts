import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

/**
 * RC-282 slice 1: a canvas bound to a GitHub repo/branch (its newest
 * `github_connections` row) reports the branch head commit and when doop last
 * read it, for the canvas bar. A fake GitHub answers the API; the
 * branch head moves between reads the way a push moves it.
 */

const TOKEN = 'github_pat_binding_test_secret'
const SHA_1 = 'a'.repeat(40)
const SHA_2 = 'b'.repeat(40)

let head = SHA_1
let headStatus = 200
let pullsStatus = 200
const asked: string[] = []
let statusRepo = 'tevo-studio/sa004-vpn'
/* while set, branch-head reads wait here until the test answers them, so two
   reads can be finished in either order */
let holdHeads = false
const held: ((sha: string) => void)[] = []

function startFakeGithub(): Promise<HttpServer> {
  const fake = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/apps/_builds/status/tevo-studio-sa004-vpn/main/status.json') {
      res.setHeader('Cache-Control', 'public, max-age=3600')
      return res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ repo: statusRepo, state: 'failed', reason: 'fixture build log' }))
    }
    asked.push(`${url.pathname} ${req.headers.accept ?? ''}`)
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end()
    if (url.pathname === '/repos/tevo-studio/sa004-vpn')
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ default_branch: 'main' }))
    if (url.pathname === '/repos/tevo-studio/sa004-vpn/commits/main') {
      if (headStatus !== 200) return res.writeHead(headStatus).end()
      if (holdHeads)
        return void held.push((sha) => res.writeHead(200, { 'content-type': 'application/vnd.github.sha' }).end(sha))
      return res.writeHead(200, { 'content-type': 'application/vnd.github.sha' }).end(head)
    }
    const answer = (body: unknown) =>
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (url.pathname === '/repos/tevo-studio/sa004-vpn/branches')
      return answer([{ name: 'main', commit: { sha: SHA_1 } }])
    if (url.pathname === '/repos/tevo-studio/sa004-vpn/pulls') {
      if (pullsStatus !== 200) return res.writeHead(pullsStatus).end()
      const pull = (number: number, repo: string) => ({
        number,
        title: `PR ${number}`,
        head: { ref: `topic-${number}`, sha: SHA_2, repo: { full_name: repo } },
      })
      return answer([pull(1, 'Tevo-Studio/sa004-vpn'), pull(2, 'someone/fork')])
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
    MOUNT_UPSTREAM_URL: `http://127.0.0.1:${(fakeGithub.address() as AddressInfo).port}`,
    GITHUB_API_URL: `http://127.0.0.1:${(fakeGithub.address() as AddressInfo).port}`,
  })
}, 70_000)

afterAll(async () => {
  await server?.stop()
  fakeGithub?.close()
})

describe('canvas ↔ GitHub repo/branch binding', () => {
  let owner: Client
  let stranger: Client
  let canvasId: string

  beforeAll(async () => {
    owner = await new Client(server).signUp('bind-owner@test.dev', 'Owner')
    stranger = await new Client(server).signUp('bind-stranger@test.dev', 'Stranger')
    canvasId = (await (await owner.post('/api/canvases', { name: 'SA004 pilot' })).json()).id
  })

  it('offers branches and same-repository pull requests to build, never a fork (RC-503)', async () => {
    const id = (await (await owner.post('/api/canvases', { name: 'build choices' })).json()).id
    const path = `/api/canvases/${id}/github/build-choices`
    expect(await (await owner.get(path)).json()).toEqual({ choices: null })
    await owner.post(`/api/canvases/${id}/github`, { repo: 'tevo-studio/sa004-vpn', token: TOKEN })

    const res = await owner.get(path)
    const text = await res.text()
    expect(text).not.toContain(TOKEN)
    expect(JSON.parse(text).choices).toEqual({
      repo: 'tevo-studio/sa004-vpn',
      branch: 'main',
      branches: [{ name: 'main', sha: SHA_1 }],
      pulls: [{ number: 1, title: 'PR 1', branch: 'topic-1', sha: SHA_2 }],
      builderConnected: false,
    })

    pullsStatus = 403
    const { choices } = await (await owner.get(path)).json()
    pullsStatus = 200
    expect(choices).toMatchObject({ pulls: [], pullsError: expect.stringContaining('may not read pull requests') })

    expect((await stranger.get(path)).status).toBeGreaterThanOrEqual(403)

    /* builds are off by default: nothing to ask for and no door for a builder */
    expect((await owner.post(`/api/canvases/${id}/github/builds`, { branch: 'main' })).status).toBe(404)
    expect((await owner.post('/api/service/screen-builds/next', {})).status).toBe(404)
  })

  it('confines build status and its failure reason to viewers of a bound canvas', async () => {
    const { id } = await (await owner.post('/api/canvases', { name: 'Status access' })).json()
    const path = '/api/mounts/apps/_builds/status/tevo-studio-sa004-vpn/main/status.json'
    expect(
      (await owner.post(`/api/canvases/${id}/github`, { repo: 'tevo-studio/sa004-vpn', token: TOKEN })).status,
    ).toBe(200)
    const permitted = await owner.get(path)
    expect(permitted.status).toBe(200)
    expect(await permitted.json()).toMatchObject({ state: 'failed', reason: 'fixture build log' })
    const outsider = await stranger.get(path)
    expect(outsider.status).toBe(404)
    expect(await outsider.text()).not.toContain('fixture build log')
    const signedOut = await fetch(server.base + path)
    expect(signedOut.status).toBe(401)
    expect(await signedOut.text()).not.toContain('fixture build log')
    expect(permitted.headers.get('Cache-Control')).toContain('no-store')
    // These two repository identities map to the same publisher path.
    statusRepo = 'tevo-studio-sa004/vpn'
    try {
      const otherRepository = await owner.get(path)
      expect(otherRepository.status).toBe(404)
      expect(await otherRepository.text()).not.toContain('fixture build log')
    } finally {
      statusRepo = 'tevo-studio/sa004-vpn'
    }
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

  /* two overlapping reads B (older) and C (newer): whichever GitHub answers
     first, neither caller nor the cache ends on B once C is known, and a
     failed read afterwards falls back to C */
  it.each([
    ['newer answered first', 'c'.repeat(40), 'd'.repeat(40), true],
    ['older answered first', 'e'.repeat(40), 'f'.repeat(40), false],
  ])('never lets an older read replace a newer head (%s)', async (_, shaB, shaC, newerFirst) => {
    const url = `/api/canvases/${canvasId}/github/binding`
    const read = async () => (await (await owner.get(url)).json()).binding
    const until = async (n: number) => {
      while (held.length < n) await new Promise((r) => setTimeout(r, 10))
    }
    holdHeads = true
    const older = read()
    await until(1)
    const newer = read()
    await until(2)
    holdHeads = false
    const [answerB, answerC] = held.splice(0)
    if (newerFirst) {
      answerC!(shaC)
      expect((await newer).sha).toBe(shaC)
      answerB!(shaB)
      expect((await older).sha).toBe(shaC)
    } else {
      answerB!(shaB)
      expect((await older).sha).toBe(shaB)
      answerC!(shaC)
      expect((await newer).sha).toBe(shaC)
    }
    headStatus = 502
    const failed = await read()
    headStatus = 200
    expect(failed.sha).toBe(shaC)
    expect(failed.error).toMatch(/502/)
  })

  it('refuses a stranger', async () => {
    expect((await stranger.get(`/api/canvases/${canvasId}/github/binding`)).status).toBe(403)
  })
})
