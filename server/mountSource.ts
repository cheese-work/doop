/**
 * Where a mounted screen comes from (RC-636): the repository, branch and commit its build was made from, and the
 * Kotlin line when the build recorded it. Anything about a repository is told only to someone who durably belongs
 * to a canvas connected to it, and only once GitHub confirms that repository has the built commit. What cannot be
 * established says `unknown`; nothing is read out of the mount's folder name alone.
 */
import { hasDurableCanvasAccess } from './access.ts'
import { env } from './env.ts'
import * as github from './github.ts'
import { readMountFile } from './mountFrames.ts'
import { store } from './store.ts'
import { mountSlug, type MountedApp } from '../shared/mountApps.ts'
import { mountNames, mountRef } from '../shared/mountSwitch.ts'
import { framePageId } from '../shared/pages.ts'
import type { Canvas, Frame } from '../shared/types.ts'

type Unknown = 'unknown'

interface MountSource {
  app: string
  /** the mount's folder, as in its url */
  mount: string
  repository: string
  branch: string
  commit: string
  builtAt: string
  branchExists: boolean | Unknown
  /** commits on the branch that this build does not have */
  commitsNotInBuild: number | Unknown
  /** commits on the default branch that the branch does not have */
  commitsBehindDefaultBranch: number | Unknown
}

type Read = (conn: github.GithubConnection, path: string) => Promise<unknown>

interface Build {
  commit?: string
  builtAt?: string
  branch?: string
  sources: Record<string, unknown>
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const num = (v: unknown): number | Unknown => (typeof v === 'number' ? v : 'unknown')

async function readBuild(app: string, mount: string): Promise<Build> {
  const options = { upstreamUrl: env.MOUNT_UPSTREAM_URL, timeoutMs: env.MOUNT_UPSTREAM_TIMEOUT_MS }
  const url = `/api/mounts/apps/${encodeURIComponent(app)}/${encodeURIComponent(mount)}/`
  const [meta, source] = await Promise.all(
    (['meta.json', 'source.json'] as const).map((file) => readMountFile(options, url, file)),
  )
  const m = isObj(meta) ? meta : {}
  const s = isObj(source) ? source : {}
  const sha = str(m.sha)
  return {
    commit: sha && /^[0-9a-f]{40}$/.test(sha) ? sha : undefined,
    builtAt: str(m.builtAt),
    branch: str(s.branch),
    sources: isObj(s.sources) ? s.sources : {},
  }
}

/** One per tool call: the repositories this account may hear about, each question asked of GitHub once. */
async function repositoriesOf(userId: string | undefined): Promise<{ conns: github.GithubConnection[]; read: Read }> {
  const mine = store.allCanvases().filter((c) => hasDurableCanvasAccess(userId, c))
  /* a lookup that fails leaves the source unknown; it never fails the read that asked */
  const all = await github.connectionsOn(mine.map((c) => c.id)).catch(() => [])
  const conns = [...new Map(all.map((c) => [c.repo.toLowerCase(), c])).values()]
  const asked = new Map<string, Promise<unknown>>()
  const read: Read = (conn, path) => {
    const key = `${conn.repo}${path}`
    const known = asked.get(key) ?? github.readRepo(conn, path)
    asked.set(key, known)
    return known
  }
  return { conns, read }
}

/**
 * The branch's real name: the one the build recorded (it may differ from the mount's folder). Without a record, its
 * pull request's head or the one branch named like the folder, and only if that branch holds the build's commit.
 */
async function branchName(read: Read, conn: github.GithubConnection, mount: string, build: Build) {
  if (build.branch) return build.branch
  const fits = (name: unknown): name is string => typeof name === 'string' && mountSlug(name) === mount
  const holdsCommit = async (name: string) => {
    const compared = await read(conn, `/compare/${build.commit}...${encodeURIComponent(name)}`)
    return isObj(compared) && compared.behind_by === 0
  }
  const pulls = await read(conn, `/commits/${build.commit}/pulls`)
  const head = (Array.isArray(pulls) ? pulls : []).map((p) => p?.head?.ref).find(fits)
  if (head && (await holdsCommit(head))) return head
  // ponytail: first 100 branches; paginate when a repository has more
  const branches = await read(conn, '/branches?per_page=100')
  const named = (Array.isArray(branches) ? branches : []).map((b) => b?.name).filter(fits)
  return named.length === 1 && (await holdsCommit(named[0]!)) ? named[0] : undefined
}

async function findOrigin(repos: Awaited<ReturnType<typeof repositoriesOf>>, mount: string, build: Build) {
  if (!build.commit) return undefined
  for (const conn of repos.conns) {
    if (!isObj(await repos.read(conn, `/commits/${build.commit}`))) continue
    return { conn, branch: await branchName(repos.read, conn, mount, build) }
  }
  return undefined
}

async function branchState(read: Read, conn: github.GithubConnection, commit: string, branch: string) {
  const path = encodeURIComponent(branch)
  const found = await read(conn, `/branches/${path}`)
  if (!isObj(found)) return { branchExists: found === null ? false : ('unknown' as const) }
  const repo = await read(conn, '')
  const base = isObj(repo) ? str(repo.default_branch) : undefined
  const [since, against] = await Promise.all([
    read(conn, `/compare/${commit}...${path}`),
    base ? read(conn, `/compare/${encodeURIComponent(base)}...${path}`) : undefined,
  ])
  return {
    branchExists: true,
    commitsNotInBuild: num(isObj(since) ? since.ahead_by : undefined),
    commitsBehindDefaultBranch: num(isObj(against) ? against.behind_by : undefined),
  }
}

async function describeMount(repos: Awaited<ReturnType<typeof repositoriesOf>>, app: string, mount: string) {
  const build = await readBuild(app, mount)
  const origin = await findOrigin(repos, mount, build)
  const source: MountSource = {
    app,
    mount,
    repository: origin ? `https://github.com/${origin.conn.repo}` : 'unknown',
    branch: origin?.branch ?? 'unknown',
    commit: build.commit ?? 'unknown',
    builtAt: build.builtAt ?? 'unknown',
    branchExists: 'unknown',
    commitsNotInBuild: 'unknown',
    commitsBehindDefaultBranch: 'unknown',
    ...(origin?.branch && (await branchState(repos.read, origin.conn, build.commit!, origin.branch))),
  }
  return { source, sources: origin ? build.sources : {} }
}

/** `pages` with a `source` on each one that shows mounted screens: one entry per app and branch on it. */
export async function withPageSources<P extends { id: string }>(
  userId: string | undefined,
  canvas: Canvas,
  pages: P[],
): Promise<(P & { source?: MountSource[] })[]> {
  const mounted = canvas.frames.flatMap((f) => {
    const ref = mountRef(f.html)
    return ref && !ref.missing ? [{ page: framePageId(canvas, f), app: ref.app, mount: ref.branch }] : []
  })
  if (!mounted.length) return pages
  const repos = await repositoriesOf(userId)
  const described = new Map<string, Promise<MountSource>>()
  const describe = (app: string, mount: string) => {
    const key = `${app}/${mount}`
    const known = described.get(key) ?? describeMount(repos, app, mount).then((d) => d.source)
    described.set(key, known)
    return known
  }
  return Promise.all(
    pages.map(async (page) => {
      const shown = new Map(mounted.filter((m) => m.page === page.id).map((m) => [`${m.app}/${m.mount}`, m]))
      if (!shown.size) return page
      return { ...page, source: await Promise.all([...shown.values()].map((m) => describe(m.app, m.mount))) }
    }),
  )
}

/** A mount frame's source with its screen, and that screen's file and line; undefined for any other frame. */
export async function frameSource(userId: string | undefined, frame: Frame) {
  const ref = mountRef(frame.html)
  if (!ref) return undefined
  const { source, sources } = await describeMount(await repositoriesOf(userId), ref.app, ref.branch)
  const [, file, line] = /^(.+):(\d+)$/.exec((ref.screen && str(sources[ref.screen])) || '') ?? []
  return { ...source, screen: ref.screen ?? 'unknown', file: file ?? 'unknown', line: line ? Number(line) : 'unknown' }
}

/** A live frame's published source mapping, independently of the editor's file name. */
export async function composeSaveSource(frame: Frame) {
  const ref = mountRef(frame.html)
  if (!ref?.screen || ref.missing) return undefined
  const build = await readBuild(ref.app, ref.branch)
  const [, path] = /^(.+):\d+$/.exec(str(build.sources[ref.screen]) ?? '') ?? []
  return build.commit && path ? { commit: build.commit, path } : undefined
}

/** The published apps, each with the repository and real branch name behind its folder. */
export async function withRepositories(userId: string | undefined, apps: MountedApp[]) {
  const repos = await repositoriesOf(userId)
  return Promise.all(
    apps.map(async (app) => {
      const names = mountNames(app.mountUrl)
      const origin =
        names && repos.conns.length
          ? await findOrigin(repos, names.branch, await readBuild(names.app, names.branch))
          : undefined
      return {
        ...app,
        repository: origin ? `https://github.com/${origin.conn.repo}` : 'unknown',
        branchName: origin?.branch ?? 'unknown',
      }
    }),
  )
}
