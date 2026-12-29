import { createHash, randomUUID } from 'node:crypto'
import { SignJWT, jwtVerify } from 'jose'
import { z } from 'zod'
import { env } from './env.ts'
import type { GithubConnection } from './github.ts'
import { githubLoginToken } from './githubLogin.ts'
import { composeSaveSource } from './mountSource.ts'
import type { Frame } from '../shared/types.ts'

const audience = 'doop:compose-github-save'
const title = 'Update Compose screen'
const maxSourceBytes = 256 * 1024
const inputSchema = z.object({
  path: z
    .string()
    .max(512)
    .regex(/^(?:[\w.-]+\/)*[\w.-]+\.kt$/)
    .refine((path) => path.split('/').every((part) => part !== '.' && part !== '..')),
  originalSha256: z.string().regex(/^[a-f0-9]{64}$/),
  content: z.string().max(maxSourceBytes),
  approval: z.string().max(2048).optional(),
})

export class ComposeSaveError extends Error {
  readonly status: number
  readonly branch?: string

  constructor(status: number, message: string, branch?: string) {
    super(message)
    this.status = status
    this.branch = branch
  }
}

function digest(value: string | Uint8Array) {
  return createHash('sha256').update(value).digest('hex')
}

function userGithub(token: string) {
  return async (path: string, body?: unknown, raw = false): Promise<Response> => {
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    }
    return fetch(env.GITHUB_API_URL + path, {
      headers,
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
  }
}

async function json<T>(response: Response, action: string): Promise<T> {
  if (!response.ok) throw new ComposeSaveError(502, `GitHub refused to ${action} (HTTP ${response.status}).`)
  return response.json() as Promise<T>
}

function stale() {
  return new ComposeSaveError(409, 'The published source or approved change has changed. Review the edit again.')
}

type Github = ReturnType<typeof userGithub>

async function sourceBytes(gh: Github, fileUrl: string, commit: string) {
  const res = await gh(`${fileUrl}?ref=${commit}`, undefined, true)
  if (!res.ok) throw new ComposeSaveError(409, 'GitHub cannot verify that Kotlin file at the build commit.')
  if (!res.body) throw stale()
  let size = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of res.body) {
    size += chunk.byteLength
    if (size > maxSourceBytes) throw new ComposeSaveError(400, 'The Compose source file is too large to save.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

async function publish(
  gh: Github,
  actorId: number,
  repo: string,
  fileUrl: string,
  base: string,
  branch: string,
  commit: string,
  path: string,
  content: Buffer,
) {
  const root = `/repos/${repo}`
  const ref = await gh(`${root}/git/ref/heads/${encodeURIComponent(branch)}`)
  let head = commit
  if (ref.status === 404) {
    await json(await gh(`${root}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit }), 'create the save branch')
  } else {
    head = (await json<{ object: { sha: string } }>(ref, 'read the save branch')).object.sha
  }

  if (head === commit) {
    // GitHub authors the commit as the token owner and checks the branch head atomically.
    const saved = await json<{ data?: { createCommitOnBranch?: { commit: { oid: string } } } }>(
      await gh('/graphql', {
        query: `mutation SaveCompose($input: CreateCommitOnBranchInput!) {
          createCommitOnBranch(input: $input) { commit { oid } }
        }`,
        variables: {
          input: {
            branch: { repositoryNameWithOwner: repo, branchName: branch },
            expectedHeadOid: commit,
            message: { headline: title },
            fileChanges: { additions: [{ path, contents: content.toString('base64') }] },
          },
        },
      }),
      'commit the approved file',
    )
    const oid = saved.data?.createCommitOnBranch?.commit.oid
    if (!oid) throw new ComposeSaveError(502, 'GitHub refused the commit. Retry the same approved edit.')
    head = oid
  } else {
    // A retry can resume after a lost commit response. An unrelated branch update stops the save.
    if (!/^[a-f0-9]{40}$/.test(head)) throw stale()
    const saved = await json<{
      author?: { id: number }
      parents: { sha: string }[]
      files: { filename: string; status: string }[]
    }>(await gh(`${root}/commits/${head}`), 'verify the saved commit')
    if (
      saved.author?.id !== actorId ||
      saved.parents.length !== 1 ||
      saved.parents[0]?.sha !== commit ||
      saved.files.length !== 1 ||
      saved.files[0]?.filename !== path ||
      saved.files[0].status !== 'modified' ||
      !(await sourceBytes(gh, fileUrl, head)).equals(content)
    )
      throw stale()
  }

  type Pull = { draft: boolean; html_url: string; head: { sha: string } }
  const query = new URLSearchParams({ head: `${repo.split('/')[0]}:${branch}`, base, state: 'all' })
  const [existing] = await json<Pull[]>(await gh(`${root}/pulls?${query}`), 'find the draft pull request')
  const pull =
    existing ??
    (await json<Pull>(
      await gh(`${root}/pulls`, { title, head: branch, base, draft: true }),
      'open the draft pull request',
    ))
  if (pull.head.sha !== head || (!existing && !pull.draft)) throw stale()
  return { branch, url: pull.html_url }
}

export async function composeGithubSave(userId: string, conn: GithubConnection, frame: Frame, raw: unknown) {
  const repo = conn.repo
  if (!conn.installationId || env.GITHUB_COMPOSE_SAVE_REPO?.toLowerCase() !== repo.toLowerCase())
    throw new ComposeSaveError(403, 'Compose saving is unavailable for this connection.')
  const parsed = inputSchema.safeParse(raw)
  if (!parsed.success)
    throw new ComposeSaveError(400, 'Provide a Kotlin source path, original digest, and edited text.')
  const { path, originalSha256, content, approval } = parsed.data
  const after = Buffer.from(content)
  if (after.length > maxSourceBytes) throw new ComposeSaveError(400, 'The Compose source file is too large to save.')
  const token = await githubLoginToken(userId)
  if (!token) throw new ComposeSaveError(403, 'Sign in to GitHub before saving a Compose edit.')

  const source = await composeSaveSource(frame)
  if (!source || source.path !== path) throw stale()
  const { commit } = source
  const gh = userGithub(token)
  const root = `/repos/${repo}`
  const [{ default_branch: base }, actor] = await Promise.all([
    gh(root).then((res) => json<{ default_branch: string }>(res, 'read the repository')),
    gh('/user').then((res) => json<{ id: number; login: string }>(res, 'identify the signed-in user')),
  ])
  const tip = await json<{ commit: { sha: string } }>(
    await gh(`${root}/branches/${encodeURIComponent(base)}`),
    'read the default branch',
  )
  if (tip.commit.sha !== commit) throw stale()

  const fileUrl = `${root}/contents/${path.split('/').map(encodeURIComponent).join('/')}`
  const before = await sourceBytes(gh, fileUrl, commit)
  if (digest(before) !== originalSha256 || before.equals(after)) throw stale()
  const claim = digest(
    JSON.stringify([
      userId,
      actor.id,
      conn.canvasId,
      conn.id,
      frame.id,
      repo,
      base,
      commit,
      path,
      originalSha256,
      digest(after),
    ]),
  )
  const key = new TextEncoder().encode(env.BETTER_AUTH_SECRET)
  if (!approval) {
    const branch = `cooper/compose-${randomUUID()}`
    const review = await new SignJWT({ claim, branch })
      .setProtectedHeader({ alg: 'HS256' })
      .setAudience(audience)
      .setExpirationTime('15m')
      .sign(key)
    return {
      approval: review,
      branch,
      base,
      commit,
      path,
      githubLogin: actor.login,
      before: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(before),
      after: content,
    }
  }
  const verified = await jwtVerify(approval, key, { algorithms: ['HS256'], audience }).catch(() => undefined)
  const branch = verified?.payload.branch
  if (verified?.payload.claim !== claim || typeof branch !== 'string' || branch === base) throw stale()
  try {
    return await publish(gh, actor.id, repo, fileUrl, base, branch, commit, path, after)
  } catch (error) {
    if (error instanceof ComposeSaveError) throw new ComposeSaveError(error.status, error.message, branch)
    throw new ComposeSaveError(502, 'GitHub did not finish the save. Retry the same approved edit.', branch)
  }
}
