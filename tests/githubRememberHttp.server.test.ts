import { generateKeyPairSync } from 'node:crypto'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

/* A person signs in to GitHub once; after that any canvas of theirs lists their
   repositories, across a server restart, until they disconnect. GitHub is faked. */

/** What the fake GitHub currently lets the user see, and the tokens it has issued. */
const hub = { repos: ['me/site'], grants: [] as string[], live: '', issued: 0 }

let pauseRefresh: (() => void) | undefined
let releaseRefresh: (() => void) | undefined
let discovery: 'ok' | 'empty' | 'error' = 'ok'

let github: HttpServer
let server: Server
let env: Record<string, string>

function tokens() {
  hub.issued += 1
  hub.live = `ghu_${hub.issued}`
  /* already due for renewal, so the next use must go through the refresh token */
  return { access_token: hub.live, refresh_token: `ghr_${hub.issued}`, expires_in: 1 }
}

beforeAll(async () => {
  github = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const path = new URL(req.url!, 'http://x').pathname
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(value))
      }
      if (path === '/token') {
        const { grant_type, refresh_token } = JSON.parse(body) as Record<string, string>
        hub.grants.push(grant_type ?? 'code')
        if (grant_type === 'refresh_token' && refresh_token !== `ghr_${hub.issued}`)
          return send(200, { error: 'bad_refresh_token' })
        if (grant_type === 'refresh_token' && pauseRefresh) {
          const value = tokens()
          releaseRefresh = () => send(200, value)
          pauseRefresh()
          pauseRefresh = undefined
          return
        }
        return send(200, tokens())
      }
      if (req.headers.authorization !== `Bearer ${hub.live}`) return send(401, {})
      if (path === '/user/installations') {
        if (discovery === 'error') return send(503, {})
        return send(200, { installations: discovery === 'empty' ? [] : [{ id: 301 }] })
      }
      if (path === '/user/installations/301/repositories')
        return send(200, { repositories: hub.repos.map((full_name) => ({ full_name, private: true })) })
      send(404, {})
    })
  })
  await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(github.address() as AddressInfo).port}`
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  env = {
    GITHUB_APP_ID: '1',
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_APP_SLUG: 'doop-test',
    GITHUB_APP_CLIENT_ID: 'Iv1.test',
    GITHUB_APP_CLIENT_SECRET: 'shh',
    GITHUB_API_URL: url,
    GITHUB_OAUTH_TOKEN_URL: `${url}/token`,
  }
  server = await startServer(env)
}, 70_000)

afterAll(() => {
  return server?.stop()
  github?.close()
})

const canvas = async (client: Client) => (await (await client.post('/api/canvases', { name: 'c' })).json()).id as string

async function resume(client: Client, canvasId: string): Promise<string | null> {
  const res = await client.post(`/api/canvases/${canvasId}/github/app/resume`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { pass: string | null }).pass
}

async function reposFor(client: Client, canvasId: string, pass: string) {
  const res = await client.get(`/api/canvases/${canvasId}/github/app/repos?pass=${encodeURIComponent(pass)}`)
  const accounts = (await res.json()) as { repos: { fullName: string }[] }[]
  return accounts.flatMap((a) => a.repos.map((r) => r.fullName))
}

/** Connect GitHub on a canvas the way the browser does: start, then GitHub's redirect back. */
async function connect(client: Client, canvasId: string) {
  const { url } = await (await client.post(`/api/canvases/${canvasId}/github/app/start`)).json()
  const state = new URL(url).searchParams.get('state')!
  return { state, res: await client.get(`/api/github/app/setup?state=${encodeURIComponent(state)}&code=abc`) }
}

describe('remembered GitHub sign-in', () => {
  let owner: Client
  let other: Client

  beforeAll(async () => {
    owner = await new Client(server).signUp('gh-owner@test.dev', 'Owner')
    other = await new Client(server).signUp('gh-other@test.dev', 'Other')
  })

  it('has nothing to resume before the person ever connected', async () => {
    expect(await resume(owner, await canvas(owner))).toBeNull()
  })

  it('lists repositories on another canvas after one sign-in, and after a restart', async () => {
    const { res } = await connect(owner, await canvas(owner))
    expect(res.headers.get('location')).toContain('ghInstall=')

    await server.stop({ keepData: true })
    server = await startServer(env, server.dataDir)

    const second = await canvas(owner)
    const pass = await resume(owner, second)
    expect(await reposFor(owner, second, pass!)).toEqual(['me/site'])
    expect(hub.grants).toContain('refresh_token')
  }, 70_000)

  it('asks GitHub again each time, so access taken away is gone', async () => {
    hub.repos = ['me/other']
    const id = await canvas(owner)
    expect(await reposFor(owner, id, (await resume(owner, id))!)).toEqual(['me/other'])
  })

  it('never lends one person’s sign-in to another', async () => {
    expect(await resume(other, await canvas(other))).toBeNull()
    /* a link carrying someone else's state stores nothing for whoever opens it */
    const id = await canvas(owner)
    const { url } = await (await owner.post(`/api/canvases/${id}/github/app/start`)).json()
    const state = new URL(url).searchParams.get('state')!
    await other.get(`/api/github/app/setup?state=${encodeURIComponent(state)}&code=abc`)
    expect(await resume(other, await canvas(other))).toBeNull()
  })

  it('refuses to resume on a canvas the person cannot reach', async () => {
    const res = await other.post(`/api/canvases/${await canvas(owner)}/github/app/resume`)
    expect([403, 404]).toContain(res.status)
    expect(await res.json()).not.toHaveProperty('pass')
  })

  it('does not resurrect a disconnected login when a pending refresh finishes', async () => {
    const id = await canvas(owner)
    await connect(owner, id)
    const paused = new Promise<void>((resolve) => {
      pauseRefresh = resolve
    })
    const pending = resume(owner, id)
    await paused
    try {
      expect((await owner.delete('/api/github/app/login')).status).toBe(200)
      expect(await resume(owner, id)).toBeNull()
    } finally {
      releaseRefresh!()
    }
    expect(await pending).toBeNull()
    expect(await resume(owner, id)).toBeNull()
  })

  it('does not overwrite a reconnected login with an older refresh', async () => {
    const id = await canvas(owner)
    await connect(owner, id)
    const paused = new Promise<void>((resolve) => {
      pauseRefresh = resolve
    })
    const pending = resume(owner, id)
    await paused
    try {
      await owner.delete('/api/github/app/login')
      await connect(owner, id)
    } finally {
      releaseRefresh!()
    }
    expect(await pending).toBeNull()
    expect(await resume(owner, id)).not.toBeNull()
  })

  it.each(['empty', 'error'] as const)('reports a stored login when discovery is %s', async (mode) => {
    const id = await canvas(owner)
    await connect(owner, id)
    discovery = mode
    try {
      const response = await owner.post('/api/canvases/' + id + '/github/app/resume')
      expect(await response.json()).toEqual({ pass: null, remembered: true })
      await owner.delete('/api/github/app/login')
      const disconnected = await owner.post('/api/canvases/' + id + '/github/app/resume')
      expect(await disconnected.json()).toEqual({ pass: null, remembered: false })
    } finally {
      discovery = 'ok'
    }
  })

  it('forgets the sign-in on Disconnect GitHub', async () => {
    await connect(owner, await canvas(owner))
    expect((await owner.delete('/api/github/app/login')).status).toBe(200)
    expect(await resume(owner, await canvas(owner))).toBeNull()
  })
})
