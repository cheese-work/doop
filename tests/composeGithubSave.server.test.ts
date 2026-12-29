import { createHash, generateKeyPairSync } from 'node:crypto'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { mountMarkerHtml } from '../shared/mountApps.ts'
import { Client, startServer, type Server } from './harness.ts'

const repo = 'tevo-studio/sa004-vpn'
const path = 'app/src/main/kotlin/Home.kt'
const before = 'Text("Before")\n'
const after = 'Text("After")\n'
const sha = 'a'.repeat(40)
const commit = 'b'.repeat(40)
const person = 'Bearer ghu_person'
const pr = { html_url: `https://github.com/${repo}/pull/1`, draft: true, head: { sha: commit } }
const input = { path, originalSha256: createHash('sha256').update(before).digest('hex'), content: after }
let defaultHead = sha
let actorId = 123
let branch = ''
let branchHead = ''
let pullExists = false
let refusePull = true
let server: Server
let github: HttpServer
let owner: Client
let canvasUrl: string
let saveUrl: string
let differentFrameUrl: string
const writes: { path: string; credential: string | undefined; body: unknown }[] = []

beforeAll(async () => {
  github = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://fixture')
    const pathname = url.pathname
    const auth = req.headers.authorization
    const root = `/repos/${repo}`
    const send = (code: number, json: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(json))
    }
    let data = ''
    for await (const chunk of req) data += String(chunk)
    if (pathname === '/token') return send(200, { access_token: 'ghu_person' })
    if (pathname === '/user/installations') return send(200, { installations: [{ id: 3 }] })
    if (pathname === '/user/installations/3/repositories') return send(200, { repositories: [{ full_name: repo }] })
    if (pathname === '/app/installations/3/access_tokens')
      return send(201, { token: 'ghs_install', expires_at: new Date(Date.now() + 3_600_000).toISOString() })
    if (pathname === '/apps/sa004/main/meta.json') return send(200, { sha })
    if (pathname === '/apps/sa004/main/source.json') return send(200, { sources: { Home: `${path}:2` } })
    if (pathname === root && auth === 'Bearer ghs_install') return send(200, { default_branch: 'main' })
    if (auth !== person) return send(403, {})
    if (req.method === 'POST') {
      const body = JSON.parse(data)
      writes.push({ path: pathname, credential: auth, body })
      if (pathname === root + '/git/refs') {
        branch = body.ref.replace('refs/heads/', '')
        branchHead = body.sha
        return send(201, {})
      }
      if (pathname === '/graphql') {
        branchHead = commit
        return send(200, { data: { createCommitOnBranch: { commit: { oid: commit } } } })
      }
      if (pathname === root + '/pulls') {
        if (refusePull) return send(403, {})
        pullExists = true
        return send(201, pr)
      }
    }
    if (pathname === root) return send(200, { default_branch: 'main' })
    if (pathname === root + '/branches/main') return send(200, { commit: { sha: defaultHead } })
    if (pathname === root + '/contents/' + path) return res.end(url.searchParams.get('ref') === commit ? after : before)
    if (pathname === root + '/git/ref/heads/' + encodeURIComponent(branch) && branch)
      return send(200, { object: { sha: branchHead } })
    if (pathname === '/user') return send(200, { id: actorId, login: 'fixture-user' })
    if (pathname === root + '/commits/' + commit)
      return send(200, { author: { id: 123 }, parents: [{ sha }], files: [{ filename: path, status: 'modified' }] })
    if (pathname === root + '/pulls') return send(200, pullExists ? [pr] : [])
    return send(404, {})
  })
  await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(github.address() as AddressInfo).port}`
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  server = await startServer({
    GITHUB_APP_ID: '1',
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_APP_SLUG: 'doop-test',
    GITHUB_APP_CLIENT_ID: 'Iv1.test',
    GITHUB_APP_CLIENT_SECRET: 'fixture',
    GITHUB_API_URL: url,
    GITHUB_OAUTH_TOKEN_URL: url + '/token',
    GITHUB_COMPOSE_SAVE_REPO: repo,
    MOUNT_UPSTREAM_URL: url,
  })
  owner = await new Client(server).signUp('compose-save@test.dev', 'Owner')
  const { id } = await (await owner.post('/api/canvases', { name: 'Compose' })).json()
  const root = `/api/canvases/${id}`
  canvasUrl = root
  const { url: authorize } = await (await owner.post(root + '/github/app/start')).json()
  const state = new URL(authorize).searchParams.get('state')!
  const callback = await owner.get('/api/github/app/setup?' + new URLSearchParams({ state, code: 'fixture' }))
  const pass = new URL(callback.headers.get('location')!, server.base).searchParams.get('ghInstall')
  const connection = await (await owner.post(root + '/github', { repo, pass })).json()
  const createFrame = async () =>
    (
      await (
        await owner.post(root + '/frames', {
          name: 'Home',
          html: mountMarkerHtml('/api/mounts/apps/sa004/main/?screen=Home'),
        })
      ).json()
    ).id as string
  saveUrl = `${root}/github/${connection.id}/compose/${await createFrame()}`
  differentFrameUrl = `${root}/github/${connection.id}/compose/${await createFrame()}`
}, 70_000)

afterAll(async () => {
  await server?.stop()
  github?.close()
})

it('requires durable canvas membership even with an edit link', async () => {
  const visitor = await new Client(server).signUp('compose-visitor@test.dev', 'Visitor')
  expect((await owner.patch(canvasUrl, { linkAccess: 'edit' })).status).toBe(200)
  try {
    const denied = await visitor.post(saveUrl, input)
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ error: 'saving requires a signed-in canvas member' })
  } finally {
    expect((await owner.patch(canvasUrl, { linkAccess: 'none' })).status).toBe(200)
  }
})

it('previews the repository bytes, rejects stale or changed approvals, and retries a draft PR as the GitHub user', async () => {
  const preview = await owner.post(saveUrl, input)
  expect(preview.status).toBe(200)
  const { approval, branch: reviewedBranch } = await preview.json()
  expect(await owner.post(saveUrl, { ...input, originalSha256: '0'.repeat(64) }).then((r) => r.status)).toBe(409)
  expect(await owner.post(saveUrl, { ...input, approval, content: 'unreviewed' }).then((r) => r.status)).toBe(409)
  expect(await owner.post(differentFrameUrl, { ...input, approval }).then((r) => r.status)).toBe(409)
  actorId = 456
  expect(await owner.post(saveUrl, { ...input, approval }).then((r) => r.status)).toBe(409)
  actorId = 123
  expect(await owner.post(saveUrl, { ...input, path: 'app/src/main/kotlin/Other.kt' }).then((r) => r.status)).toBe(409)
  defaultHead = 'c'.repeat(40)
  expect(await owner.post(saveUrl, { ...input, approval }).then((r) => r.status)).toBe(409)
  defaultHead = sha
  expect(writes).toEqual([])

  const review = await owner.post(saveUrl, input)
  expect(await review.json()).toMatchObject({
    before,
    after,
    path,
    base: 'main',
    commit: sha,
    githubLogin: 'fixture-user',
  })

  expect(await owner.post(saveUrl, { ...input, approval }).then((r) => r.status)).toBe(502)
  refusePull = false
  const saved = await owner.post(saveUrl, { ...input, approval })
  expect(saved.status).toBe(200)
  expect(await saved.json()).toEqual({ branch: reviewedBranch, url: pr.html_url })
  expect(await owner.post(saveUrl, { ...input, approval }).then((r) => r.status)).toBe(200)
  expect(writes.map((write) => write.path)).toEqual([
    `/repos/${repo}/git/refs`,
    '/graphql',
    `/repos/${repo}/pulls`,
    `/repos/${repo}/pulls`,
  ])
  expect(writes.every((write) => write.credential === person)).toBe(true)
  expect(reviewedBranch).toMatch(/^compose\/edit-/)
  expect(writes[0]?.body).toEqual({ ref: `refs/heads/${reviewedBranch}`, sha })
  expect(writes[1]?.body).toMatchObject({
    variables: {
      input: {
        branch: { repositoryNameWithOwner: repo, branchName: reviewedBranch },
        expectedHeadOid: sha,
        fileChanges: { additions: [{ path, contents: Buffer.from(after).toString('base64') }] },
      },
    },
  })
  expect(writes[3]?.body).toMatchObject({ head: reviewedBranch, base: 'main', draft: true })
  expect(defaultHead).toBe(sha)

  await owner.delete('/api/github/app/login')
  expect(await owner.post(saveUrl, input).then((r) => r.status)).toBe(403)
})
