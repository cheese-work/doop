import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

/**
 * RC-503: a person asks for a build of their canvas's repository, and a builder holding its own key takes the job
 * and reports how it ended. A fake GitHub names the commits.
 */

const TOKEN = 'github_pat_build_test_secret'
const KEY = 'sample-poller-key-0123456789abcdef0123456789'
const MAIN = 'a'.repeat(40)
const TOPIC = 'b'.repeat(40)

function startFakeGithub(): Promise<HttpServer> {
  const pull = (repo: string, state = 'open') => ({
    state,
    head: { ref: 'topic', sha: TOPIC, repo: { full_name: repo } },
  })
  const answers: Record<string, unknown> = {
    '': { default_branch: 'main' },
    '/branches/main': { name: 'main', commit: { sha: MAIN } },
    '/branches/renamed': { name: 'main', commit: { sha: MAIN } },
    '/pulls/1': pull('Sample-Org/shop'),
    '/pulls/2': pull('someone/fork'),
    '/pulls/3': pull('sample-org/shop', 'closed'),
  }
  const fake = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end()
    const body = answers[new URL(req.url ?? '/', 'http://x').pathname.replace('/repos/sample-org/shop', '')]
    if (!body) return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  return new Promise((resolve) => fake.listen(0, '127.0.0.1', () => resolve(fake)))
}

let server: Server
let fakeGithub: HttpServer
let owner: Client
let canvasId: string
let builds: string

const poll = (path: string, key = KEY, body?: unknown) =>
  fetch(`${server.base}/api/service/screen-builds/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

beforeAll(async () => {
  fakeGithub = await startFakeGithub()
  server = await startServer({
    GITHUB_API_URL: `http://127.0.0.1:${(fakeGithub.address() as AddressInfo).port}`,
    DOOP_SCREEN_BUILDS: 'true',
    DOOP_BUILD_POLLER_KEY: KEY,
  })
  owner = await new Client(server).signUp('build-owner@test.dev', 'Owner')
  canvasId = (await (await owner.post('/api/canvases', { name: 'builds' })).json()).id
  await owner.post(`/api/canvases/${canvasId}/github`, { repo: 'sample-org/shop', token: TOKEN })
  builds = `/api/canvases/${canvasId}/github/builds`
}, 70_000)

afterAll(async () => {
  await server?.stop()
  fakeGithub?.close()
})

describe('screen builds (RC-503)', () => {
  it('starts a build only for someone with durable access, never through a share link', async () => {
    const stranger = await new Client(server).signUp('build-stranger@test.dev', 'Stranger')
    await owner.patch(`/api/canvases/${canvasId}`, { linkAccess: 'edit' })
    expect((await stranger.post(builds, { branch: 'main' })).status).toBe(403)
    expect((await new Client(server).post(builds, { branch: 'main' })).status).toBe(401)
    expect((await (await owner.get(builds)).json()).jobs).toEqual([])
  })

  it('takes the commit from GitHub, never from the request, and never a fork', async () => {
    const refused = async (pick: object) => {
      const res = await owner.post(builds, pick)
      return [res.status, (await res.json()).error]
    }
    expect(await refused({ pull: 2 })).toEqual([403, 'a pull request from a fork is never built'])
    expect(await refused({ pull: 3 })).toEqual([409, 'that pull request is not open'])
    expect((await refused({ branch: 'gone' }))[0]).toBe(404)
    expect((await refused({ branch: 'renamed' }))[0]).toBe(404)
    expect((await refused({ sha: MAIN }))[0]).toBe(400)

    const { job } = await (await owner.post(builds, { pull: 1, sha: MAIN })).json()
    expect(job).toMatchObject({ branch: 'topic', sha: TOPIC, state: 'queued' })
  })

  it('hands a job to the holder of the key, and the key opens nothing else', async () => {
    expect((await poll('next', 'wrong-key')).status).toBe(401)
    expect((await owner.post('/api/service/screen-builds/next', {})).status).toBe(401)
    const asKey = await fetch(`${server.base}${builds}`, { headers: { authorization: `Bearer ${KEY}` } })
    expect(asKey.status).toBe(401)

    const { job } = await (await poll('next')).json()
    expect(job).toMatchObject({ repo: 'sample-org/shop', branch: 'topic', sha: TOPIC })
    expect((await poll(job.id, KEY, { state: 'queued' })).status).toBe(400)
    expect((await poll(job.id, KEY, { state: 'failed', reason: 'Compile error.' })).status).toBe(200)
    expect((await poll(job.id, KEY, { state: 'ready' })).status).toBe(404)
    expect((await (await owner.get(builds)).json()).jobs).toMatchObject([{ state: 'failed', reason: 'Compile error.' }])
    expect(await (await poll('next')).json()).toEqual({ job: null })
  })
})

describe('screen builds follow a push (RC-647)', () => {
  const [A, B] = ['1'.repeat(40), '2'.repeat(40)]
  const WATCH = { DOOP_SCREEN_BUILDS: 'true', DOOP_BUILD_POLLER_KEY: KEY, DOOP_BUILD_WATCH_MS: '50' }
  let head = A
  let devHead = A
  let reads = 0
  let hub: HttpServer
  let env: Record<string, string>
  let watched: Server
  let user: Client
  let jobs: string

  const service = (path: string, body: unknown = {}) =>
    fetch(`${watched.base}/api/service/screen-builds/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const take = async () => (await (await service('next')).json()).job
  const end = async (id: string, state: 'ready' | 'failed', reason?: string) =>
    expect((await service(id, { state, reason })).status).toBe(200)
  /** Waits until the server has asked for the head a few more times, so what a look leads to has happened. */
  const looks = async () => {
    const from = reads
    await expect.poll(() => reads - from, { timeout: 10_000 }).toBeGreaterThanOrEqual(3)
  }
  /** Moves the branch and answers the one job that follows from it. */
  const push = async (sha: string) => {
    head = sha
    await looks()
    const job = await take()
    expect(job).toMatchObject({ branch: 'main', sha })
    expect(await take()).toBeNull()
    return job
  }

  beforeAll(async () => {
    hub = createServer((req, res) => {
      const path = (req.url ?? '').replace('/repos/sample-org/shop', '')
      if (path === '/branches/main') reads++
      const sha = { '/branches/main': head, '/branches/dev': devHead }[path]
      const body = sha ? { name: path.slice('/branches/'.length), commit: { sha } } : { default_branch: 'main' }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    })
    await new Promise<void>((resolve) => hub.listen(0, '127.0.0.1', resolve))
    env = { ...WATCH, GITHUB_API_URL: `http://127.0.0.1:${(hub.address() as AddressInfo).port}` }
    watched = await startServer(env)
    user = await new Client(watched).signUp('follow-owner@test.dev', 'Owner')
    const id = (await (await user.post('/api/canvases', { name: 'follow' })).json()).id
    await user.post(`/api/canvases/${id}/github`, { repo: 'sample-org/shop', token: TOKEN })
    jobs = `/api/canvases/${id}/github/builds`
  }, 70_000)

  afterAll(async () => {
    await watched?.stop()
    hub?.close()
  })

  it('builds each new head of a branch a person asked for once, and leaves a failure alone', async () => {
    expect(reads).toBe(0)
    expect((await user.post(jobs, { branch: 'main' })).status).toBe(200)
    await end((await take()).id, 'ready')
    await looks()
    expect(await take()).toBeNull()

    await end((await push(B)).id, 'ready')
    const back = await push(A)
    await end(back.id, 'failed', 'Compile error.')
    await looks()
    expect(await take()).toBeNull()
    expect((await (await user.get(jobs)).json()).jobs.at(-1)).toMatchObject({
      sha: A,
      state: 'failed',
      reason: 'Compile error.',
    })
  }, 60_000)

  it('keeps following after a restart without building the ended head again', async () => {
    await watched.stop({ keepData: true })
    watched = await startServer(env, watched.dataDir)
    await looks()
    expect(await take()).toBeNull()
    await end((await push(B)).id, 'ready')
  }, 70_000)

  it('builds a commit two followed branches share once for each, not over and over', async () => {
    const id = (await (await user.post('/api/canvases', { name: 'follow-dev' })).json()).id
    await user.post(`/api/canvases/${id}/github`, { repo: 'sample-org/shop', token: TOKEN })
    expect((await user.post(`/api/canvases/${id}/github/builds`, { branch: 'dev' })).status).toBe(200)
    await end((await take()).id, 'ready')

    for (const [sha, state] of [
      ['3'.repeat(40), 'ready'],
      ['4'.repeat(40), 'failed'],
    ] as const) {
      head = devHead = sha
      await looks()
      const built = [await take(), await take()]
      expect(built.map((job) => `${job?.branch} ${job?.sha}`).sort()).toEqual([`dev ${sha}`, `main ${sha}`])
      for (const job of built) await end(job.id, state)
      await looks()
      expect(await take()).toBeNull()
    }
  }, 70_000)

  it('asks GitHub nothing while screen builds are off', async () => {
    await watched.stop({ keepData: true })
    watched = await startServer({ ...env, DOOP_SCREEN_BUILDS: 'false' }, watched.dataDir)
    const from = reads
    head = A
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(reads).toBe(from)
  }, 70_000)
})
