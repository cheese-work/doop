import { nanoid } from 'nanoid'
import { and, desc, eq, sql, inArray } from 'drizzle-orm'
import { db } from './db/index.ts'
import { githubConnections } from './db/schema.ts'
import { sanitizeSnapshotHtml } from './ingest.ts'
import * as githubApp from './githubApp.ts'
import * as screenBuilds from './screenBuilds.ts'
import { env } from './env.ts'
import { mountSlug } from '../shared/mountApps.ts'
import { pageMount } from '../shared/mountPages.ts'
import { ARCHIVE_PAGE_ID, canvasPages } from '../shared/pages.ts'
import type { BuildChoices } from '../shared/mountApps.ts'
import type { BranchHistory, Canvas, Frame } from '../shared/types.ts'
import { branchCandidates, parseRepoRef } from '../shared/githubRepo.ts'
import { placeInHead } from '../shared/htmlSlots.ts'

/**
 * GitHub repo as an import source — a ONE-TIME, CODE-ONLY job: connect a
 * repo (GitHub App install or fine-grained PAT), let doop enumerate its
 * screens from framework routing conventions, and queue the selected ones as
 * cards on the board. The resident Doop agent works the cards one by one
 * (server/githubRecon.ts): repo HTML lands as-is, and a screen that only
 * exists as code is designed from its source. Nothing in this flow touches
 * the live site — capturing deployed pages belongs to the website importer,
 * and logged-in screens to the design-sync snippet.
 *
 * Provenance follows the design-sync pattern: a marker meta stamped into the
 * frame HTML (`doop-github-screen`), no frame column. The marker carries the
 * connection's id — never the token — so frame HTML stays safe to read for
 * everyone on the canvas.
 */

export interface GithubConnection {
  id: string
  canvasId: string
  repo: string
  branch: string
  /** fine-grained PAT — the paste-a-token fallback; null in app mode */
  token: string | null
  /** GitHub App installation — the click-to-install flow; null in PAT mode */
  installationId: string | null
  deployUrl: string | null
  createdBy: string
  createdAt: number
  lastSyncedAt: number | null
  /** the branch whose new commits are built without asking, and its commit whose build ended (RC-647) */
  buildBranch: string | null
  buildSha: string | null
}

/** What API responses expose — everything but the token. */
export type GithubConnectionInfo = Omit<GithubConnection, 'token' | 'buildBranch' | 'buildSha'> & {
  via: 'app' | 'token'
}

export function connectionInfo(conn: GithubConnection): GithubConnectionInfo {
  const { token: _token, buildBranch: _buildBranch, buildSha: _buildSha, ...info } = conn
  return { ...info, via: conn.installationId ? 'app' : 'token' }
}

/** The credential a call should use right now: the stored PAT, or a fresh
 *  short-lived installation token minted through the app. */
function connectionAuth(conn: Pick<GithubConnection, 'token' | 'installationId'>): Promise<string> {
  if (conn.installationId) return githubApp.installationToken(conn.installationId)
  if (conn.token) return Promise.resolve(conn.token)
  return Promise.reject(new Error('connection has no credential — reconnect the repository'))
}

/* ------------------------------------------------------------------ */
/* GitHub API client — thin fetch wrappers, no SDK                     */

async function gh(token: string, path: string, accept = 'application/vnd.github+json'): Promise<Response> {
  return fetch(env.GITHUB_API_URL + path, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'doop-import',
    },
  })
}

async function ghJson<T>(token: string, path: string): Promise<T> {
  const res = await gh(token, path)
  if (!res.ok) {
    if (res.status === 401) throw new Error('GitHub rejected the token — is it valid and unexpired?')
    if (res.status === 403) throw new Error('the token has no access to this repository')
    if (res.status === 404) throw new Error('repository not found — check the name and the token’s repo access')
    throw new Error(`GitHub API error ${res.status}`)
  }
  return res.json() as Promise<T>
}

/* ------------------------------------------------------------------ */
/* Connection CRUD                                                     */

/** The branch a `/tree/…` or `/blob/…` link names: the longest prefix of its
 *  path that is a branch of the repo, so `feature/login/src` finds
 *  `feature/login`. The default branch is the usual answer and costs no
 *  request; the other prefixes are asked about at once. */
async function linkedBranch(auth: string, repo: string, treePath: string[], defaultBranch: string): Promise<string> {
  const candidates = branchCandidates(treePath)
  const longerThanDefault = candidates.filter((name) => name.length > defaultBranch.length)
  const startsWithDefault = candidates.includes(defaultBranch)
  const asked = startsWithDefault ? longerThanDefault : candidates
  const found = await Promise.all(
    asked.map(async (name) => {
      const res = await gh(auth, `/repos/${repo}/branches/${encodeURIComponent(name)}`)
      if (res.ok) return true
      if (res.status !== 404) throw new Error(`GitHub API error ${res.status}`)
      return false
    }),
  )
  const longest = asked.find((_, i) => found[i])
  if (longest) return longest
  if (startsWithDefault) return defaultBranch
  throw new Error(`no branch "${treePath.join('/')}" in ${repo}`)
}

export async function createConnection(input: {
  canvasId: string
  repo: string
  /** PAT mode; mutually exclusive with installationId */
  token?: string
  /** app mode — the grants of a verified install handoff (pass): the repos
   *  GitHub lets the connecting user reach through each installation; the
   *  installation that grants the repo is bound */
  grants?: githubApp.InstallationGrant[]
  branch?: string
  createdBy: string
}): Promise<GithubConnection> {
  const ref = parseRepoRef(input.repo)
  if (!ref) throw new Error('paste the repository’s GitHub link, e.g. https://github.com/owner/repo')
  const { repo } = ref
  const token = input.token?.trim() || null
  /* App mode grants exactly what GitHub showed the user — refuse anything
     the install did not select, or that the user may not reach even though
     the installation covers it. */
  let installationId: string | null = null
  if (input.grants?.length) {
    installationId = githubApp.installationForRepo(input.grants, repo) ?? null
    if (!installationId) throw new Error('that repository is not part of the GitHub App installation')
  }
  if (!token && !installationId) throw new Error('a fine-grained personal access token is required')

  /* Verify reachability up front and pick up the default branch when none
     was given. Import is a one-time, code-only job: what lands on the canvas
     comes from the repository itself — live-site capture belongs to the
     website importer and stays out of this flow entirely. */
  const auth = await connectionAuth({ token, installationId })
  const meta = await ghJson<{ default_branch: string }>(auth, `/repos/${repo}`)
  const branch =
    input.branch?.trim() ||
    (ref.treePath ? await linkedBranch(auth, repo, ref.treePath, meta.default_branch) : meta.default_branch)

  /* connecting a repo this canvas already has (a token that expired, an
     analysis that failed) gives that connection the new credential rather
     than a second row */
  const [existing] = await db
    .select()
    .from(githubConnections)
    .where(
      and(
        eq(githubConnections.canvasId, input.canvasId),
        sql`lower(${githubConnections.repo}) = ${repo.toLowerCase()}`,
        eq(githubConnections.branch, branch),
      ),
    )
  if (existing) {
    const [updated] = await db
      .update(githubConnections)
      .set({ token, installationId })
      .where(eq(githubConnections.id, existing.id))
      .returning()
    return updated ?? existing
  }

  const row: GithubConnection = {
    id: nanoid(8),
    canvasId: input.canvasId,
    repo,
    branch,
    token,
    installationId,
    deployUrl: null,
    createdBy: input.createdBy,
    createdAt: Date.now(),
    lastSyncedAt: null,
    buildBranch: null,
    buildSha: null,
  }
  await db.insert(githubConnections).values(row)
  return row
}

export function listConnections(canvasId: string): Promise<GithubConnection[]> {
  return db
    .select()
    .from(githubConnections)
    .where(eq(githubConnections.canvasId, canvasId))
    .orderBy(desc(githubConnections.createdAt))
}

/** The connections of several canvases at once. */
export async function connectionsOn(canvasIds: string[]): Promise<GithubConnection[]> {
  if (!canvasIds.length) return []
  return db.select().from(githubConnections).where(inArray(githubConnections.canvasId, canvasIds))
}

/**
 * One read of a connected repository: the JSON answered, null when GitHub says there is no such thing, undefined
 * when it could not say.
 */
export async function readRepo(conn: GithubConnection, path: string): Promise<unknown> {
  try {
    const res = await fetch(`${env.GITHUB_API_URL}/repos/${conn.repo}${path}`, {
      headers: { Authorization: `Bearer ${await connectionAuth(conn)}`, 'User-Agent': 'doop-import' },
      signal: AbortSignal.timeout(5000),
    })
    if (res.ok) return await res.json()
    return res.status === 404 || res.status === 422 ? null : undefined
  } catch {
    return undefined
  }
}

export async function getConnection(canvasId: string, id: string): Promise<GithubConnection | undefined> {
  const [row] = await db
    .select()
    .from(githubConnections)
    .where(and(eq(githubConnections.id, id), eq(githubConnections.canvasId, canvasId)))
  return row ?? undefined
}

export async function deleteConnection(canvasId: string, id: string): Promise<boolean> {
  const gone = await db
    .delete(githubConnections)
    .where(and(eq(githubConnections.id, id), eq(githubConnections.canvasId, canvasId)))
    .returning({ id: githubConnections.id })
  heads.delete(id)
  return gone.length > 0
}

/* ------------------------------------------------------------------ */
/* Repo/branch binding — what the Layers panel footer shows (RC-282)   */

/** The commit at the bound branch's head and when doop last read it from
 *  GitHub. A failed read keeps the last good head and says why, so Doop
 *  never shows a SHA it did not see. */
interface BranchHead {
  sha: string | null
  checkedAt: number | null
  error?: string
}

export type GithubBinding = GithubConnectionInfo & BranchHead

const SHA_RE = /^[0-9a-f]{40}$/
/** the newest good head per connection id, with the sequence number of the
 *  read that produced it; the database is not touched */
const heads = new Map<string, { sha: string; checkedAt: number; seq: number }>()
let reads = 0

/** Reads overlap (several open tabs, a slow GitHub answer): a read that
 *  started earlier never replaces the head a later read already stored, and
 *  every caller gets the newest head known when its own read ends. */
async function branchHead(conn: GithubConnection): Promise<BranchHead> {
  const seq = ++reads
  try {
    const res = await gh(
      await connectionAuth(conn),
      `/repos/${conn.repo}/commits/${encodeURIComponent(conn.branch)}`,
      'application/vnd.github.sha',
    )
    if (!res.ok) throw new Error(`GitHub API error ${res.status}`)
    const sha = (await res.text()).trim()
    if (!SHA_RE.test(sha)) throw new Error('GitHub answered without a commit id')
    const known = heads.get(conn.id)
    if (!known || known.seq < seq) heads.set(conn.id, { sha, checkedAt: Date.now(), seq })
    const newest = heads.get(conn.id)!
    return { sha: newest.sha, checkedAt: newest.checkedAt }
  } catch (e) {
    const last = heads.get(conn.id)
    return {
      sha: last?.sha ?? null,
      checkedAt: last?.checkedAt ?? null,
      error: e instanceof Error ? e.message : 'could not read the branch head',
    }
  }
}

/** The canvas's binding: its newest connection, with the live branch head. */
export async function canvasBinding(canvasId: string): Promise<GithubBinding | null> {
  const [conn] = await listConnections(canvasId)
  if (!conn) return null
  return { ...connectionInfo(conn), ...(await branchHead(conn)) }
}

/* ------------------------------------------------------------------ */
/* Screen builds (RC-503)                                              */

type ScreenBuilder = typeof screenBuilds.requestBuild

/** The one place a screen build is started from: queued here, taken by the builder polling `screenBuilds.ts`. */
function screenBuilder(): ScreenBuilder | null {
  return screenBuilds.screenBuildsOn() ? screenBuilds.requestBuild : null
}

/** The commit a person's pick names, asked of GitHub: the client never says which commit is built. */
async function buildTarget(auth: string, repo: string, pick: { branch?: unknown; pull?: unknown }) {
  const { branch, pull } = pick
  const isPull = Number.isSafeInteger(pull) && Number(pull) > 0
  if (!isPull && (typeof branch !== 'string' || !branch))
    throw new screenBuilds.BuildRefused(400, 'choose a branch or a pull request')
  const res = await gh(
    auth,
    `/repos/${repo}/${isPull ? `pulls/${Number(pull)}` : `branches/${encodeURIComponent(String(branch))}`}`,
  )
  if (res.status === 404) throw new screenBuilds.BuildRefused(404, 'GitHub has no such branch or pull request')
  if (!res.ok) throw new Error(`GitHub API error ${res.status}`)
  let target: { branch: unknown; sha: unknown }
  if (isPull) {
    const { state, head } = (await res.json()) as PullItem & { state: string }
    if (state !== 'open') throw new screenBuilds.BuildRefused(409, 'that pull request is not open')
    /* a fork's code is not the bound repository's */
    if (head.repo?.full_name.toLowerCase() !== repo.toLowerCase())
      throw new screenBuilds.BuildRefused(403, 'a pull request from a fork is never built')
    target = { branch: head.ref, sha: head.sha }
  } else {
    const found = (await res.json()) as BranchItem
    /* GitHub redirects a renamed branch, so the answer has to be the one asked for */
    target = { branch: found.name === branch ? found.name : undefined, sha: found.commit?.sha }
  }
  if (typeof target.branch !== 'string' || typeof target.sha !== 'string' || !/^[0-9a-f]{40}$/.test(target.sha))
    throw new screenBuilds.BuildRefused(404, 'GitHub has no such branch or pull request')
  return { branch: target.branch, sha: target.sha }
}

/** A person's request to build a branch or pull request of the canvas's repository. */
export async function requestScreenBuild(canvasId: string, pick: { branch?: unknown; pull?: unknown }) {
  const builder = screenBuilder()
  const [conn] = builder ? await listConnections(canvasId) : []
  if (!builder || !conn) throw new screenBuilds.BuildRefused(404, 'no build can be started for this canvas')
  const target = await buildTarget(await connectionAuth(conn), conn.repo, pick)
  const job = builder({ repo: conn.repo, ...target })
  await db
    .update(githubConnections)
    .set({ buildBranch: target.branch, buildSha: null })
    .where(eq(githubConnections.id, conn.id))
  return job
}

/**
 * One look at every branch a person asked to build (RC-647): a commit whose build is not the branch's newest one is
 * queued, so a push, or a branch moved back, reaches the frames without a click. A polled ref rather than a webhook,
 * which would take another GitHub App permission.
 */
export async function refreshScreenBuilds(canvasExists: (canvasId: string) => boolean): Promise<void> {
  const builder = screenBuilder()
  if (!builder) return
  const newest = new Map<string, GithubConnection>()
  for (const conn of await db.select().from(githubConnections).orderBy(desc(githubConnections.createdAt)))
    if (!newest.has(conn.canvasId)) newest.set(conn.canvasId, conn)
  for (const conn of newest.values()) {
    const { buildBranch: branch } = conn
    if (!branch || !canvasExists(conn.canvasId)) continue
    try {
      await followBranch(builder, conn, branch)
    } catch (e) {
      /* a deleted branch or a full queue is asked again next time; anything else is worth a line */
      if (!(e instanceof screenBuilds.BuildRefused))
        console.warn(`[screen-builds] could not follow ${conn.repo} ${branch}:`, e)
    }
  }
}

async function followBranch(builder: ScreenBuilder, conn: GithubConnection, branch: string): Promise<void> {
  const { sha } = await buildTarget(await connectionAuth(conn), conn.repo, { branch })
  const job = screenBuilds.latestBuild(conn.repo, branch)
  let ended = conn.buildSha
  if (job?.sha !== sha) {
    /* no job but an ended build of this commit: the server restarted since, and a failed one must not loop */
    if (!job && ended === sha) return
    builder({ repo: conn.repo, branch, sha })
    ended = null
  } else if (job.state === 'ready' || job.state === 'failed') ended = sha
  if (ended === conn.buildSha) return
  /* not over a person's click on another branch since this look began */
  await db
    .update(githubConnections)
    .set({ buildSha: ended })
    .where(and(eq(githubConnections.id, conn.id), eq(githubConnections.buildBranch, branch)))
}

/** The builds this server remembers for the canvas's repository. */
export async function screenBuildJobs(canvasId: string) {
  const [conn] = screenBuilds.screenBuildsOn() ? await listConnections(canvasId) : []
  return conn ? screenBuilds.buildJobs(conn.repo) : []
}

interface BranchItem {
  name: string
  commit: { sha: string }
}

interface PullItem {
  number: number
  title: string
  head: { ref: string; sha: string; repo: { full_name: string } | null }
}

/** Branches and open pull requests of the canvas's bound repository. */
export async function buildChoices(canvasId: string): Promise<BuildChoices | null> {
  const [conn] = await listConnections(canvasId)
  if (!conn) return null
  const auth = await connectionAuth(conn)
  // ponytail: first 100 branches and pull requests; paginate when a repository has more
  const [branches, pulls] = await Promise.all([
    ghJson<BranchItem[]>(auth, `/repos/${conn.repo}/branches?per_page=100`),
    gh(auth, `/repos/${conn.repo}/pulls?state=open&per_page=100`),
  ])
  if (!pulls.ok && pulls.status !== 403 && pulls.status !== 404) throw new Error(`GitHub API error ${pulls.status}`)
  const items = pulls.ok ? ((await pulls.json()) as PullItem[]) : []
  return {
    repo: conn.repo,
    branch: conn.branch,
    branches: branches.map((b) => ({ name: b.name, sha: b.commit.sha })),
    /* a fork's code is not the bound repository's, so it is never offered to the builder */
    pulls: items
      .filter((p) => p.head.repo?.full_name.toLowerCase() === conn.repo.toLowerCase())
      .map((p) => ({ number: p.number, title: p.title, branch: p.head.ref, sha: p.head.sha })),
    ...(!pulls.ok && { pullsError: 'The GitHub connection may not read pull requests.' }),
    builderConnected: screenBuilder() !== null,
  }
}

/** Historical status requires evidence of a ref in the connected repository. */
export async function branchHistory(canvas: Canvas): Promise<Record<string, BranchHistory>> {
  const candidates = canvasPages(canvas).flatMap((page) => {
    if (page.id === ARCHIVE_PAGE_ID) return []
    const source = pageMount(canvas, page)
    return source ? [{ id: page.id, ...source }] : []
  })
  if (!candidates.length) return {}
  const [conn] = await listConnections(canvas.id)
  if (!conn) return {}
  const [owner, name] = conn.repo.split('/')
  if (!owner || !name) return {}
  const app = mountSlug(name)
  const relevant = candidates.filter((page) => app === page.app || app.startsWith(`${page.app}-`))
  if (!relevant.length) return {}
  const auth = await connectionAuth(conn)
  const builtBranches = new Set(screenBuilds.buildJobs(conn.repo).map(({ branch }) => branch))
  const statusByBranch = new Map<string, BranchHistory>()
  const branches = [...new Set(relevant.map((page) => page.branch))]
  for (let start = 0; start < branches.length; start += 4) {
    await Promise.all(
      branches.slice(start, start + 4).map(async (branch) => {
        const query = new URLSearchParams({ state: 'closed', head: `${owner}:${branch}`, per_page: '100' })
        const pulls = await gh(auth, `/repos/${conn.repo}/pulls?${query}`)
        if (!pulls.ok) return
        const closed = ((await pulls.json()) as (PullItem & { merged_at: string | null })[]).filter(
          (pull) => pull.head.ref === branch && pull.head.repo?.full_name.toLowerCase() === conn.repo.toLowerCase(),
        )
        if (!closed.length && !builtBranches.has(branch)) return
        const ref = await gh(auth, `/repos/${conn.repo}/branches/${encodeURIComponent(branch)}`)
        if (ref.status === 404) {
          statusByBranch.set(branch, closed.some((pull) => pull.merged_at) ? 'merged' : 'deleted')
        } else if (ref.ok) {
          const tip = (await ref.json()) as BranchItem
          if (closed.some((pull) => pull.merged_at && pull.head.sha === tip.commit.sha))
            statusByBranch.set(branch, 'merged')
        }
      }),
    )
  }
  return Object.fromEntries(
    relevant.flatMap(({ id, branch }) => {
      const status = statusByBranch.get(branch)
      return status ? [[id, status]] : []
    }),
  )
}

/* ------------------------------------------------------------------ */
/* Screen detection — pure functions over the repo's file listing      */

export type ScreenKind = 'page' | 'story' | 'component' | 'static'
type PixelSource = 'static' | 'placeholder'

export interface RepoScreen {
  kind: ScreenKind
  /** rooted route for pages ("/pricing"), repo path for stories/static */
  route: string
  sourcePath: string
  title: string
  /** route has parameter segments — no concrete URL to capture */
  dynamic: boolean
  /** which lane can supply this screen's pixels */
  source: PixelSource
}

export interface RepoManifest {
  connection: GithubConnectionInfo
  framework: string | null
  screens: RepoScreen[]
  /** the git tree listing or the screen list was cut short */
  truncated: boolean
  /** an Android or Xcode project: its Compose or SwiftUI screens are not detected */
  native?: boolean
  /** set by the route when nothing could build an import for this person */
  needsAgent?: boolean
  /** set by the route when the Gemini cloud pilot, which cannot import, is selected for this person */
  geminiPilot?: boolean
}

export function detectNative(paths: string[], framework: string | null): boolean {
  return (
    !framework && paths.some((p) => !p.includes('node_modules/') && /(^|\/)AndroidManifest\.xml$|\.xcodeproj\//.test(p))
  )
}

const MAX_SCREENS = 300
const PAGE_EXT = 'tsx|jsx|ts|js|mdx|md|vue|svelte|astro'

function titleFromRoute(route: string): string {
  const last = route.replace(/\/+$/, '').split('/').pop() ?? ''
  if (!last) return 'Home'
  return last
    .replace(/\.[a-z]+$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

/** Framework from package.json dependencies; null when nothing recognizable. */
export function detectFramework(pkg: Record<string, unknown> | null): string | null {
  const deps = {
    ...(pkg?.dependencies as Record<string, string> | undefined),
    ...(pkg?.devDependencies as Record<string, string> | undefined),
  }
  if (deps.next) return 'next'
  if (deps['@sveltejs/kit']) return 'sveltekit'
  if (deps.astro) return 'astro'
  if (deps.nuxt || deps.nuxt3) return 'nuxt'
  if (deps['@remix-run/react']) return 'remix'
  if (deps['react-native']) return 'react-native'
  if (deps['react-router-dom'] || deps.react) return 'react'
  if (deps.vue) return 'vue'
  return null
}

/** `detectFramework`, plus Flutter: it has no package.json, but ships an AndroidManifest.xml as a Kotlin app does. */
export function appFramework(paths: string[], pkg: Record<string, unknown> | null): string | null {
  const flutter = () => detectNative(paths, null) && paths.some((p) => /(^|\/)pubspec\.yaml$/.test(p))
  return detectFramework(pkg) ?? (flutter() ? 'flutter' : null)
}

/** Next.js app-router path → route: drop route groups and parallel slots. */
function appRouterRoute(dir: string): string {
  const parts = dir.split('/').filter((p) => p && !/^\(.*\)$/.test(p) && !p.startsWith('@'))
  return '/' + parts.join('/')
}

/** Enumerate screens from file paths + package.json. Pure and conservative:
 *  convention-matched routes only — a repo this misses still gets the static
 *  and story sweeps below. */
export function detectScreens(paths: string[], pkg: Record<string, unknown> | null): RepoScreen[] {
  const framework = detectFramework(pkg)
  const screens: RepoScreen[] = []
  const seenRoutes = new Set<string>()

  const addPage = (route: string, sourcePath: string) => {
    const clean = route.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1') || '/'
    if (seenRoutes.has(clean)) return
    seenRoutes.add(clean)
    screens.push({
      kind: 'page',
      route: clean,
      sourcePath,
      title: titleFromRoute(clean),
      dynamic: /[[\]:]/.test(clean),
      source: 'placeholder',
    })
  }

  for (const p of paths) {
    if (p.includes('node_modules/')) continue

    /* Next.js app router: page.ext under any app/ dir (repo-root prefixes ok) */
    let m = p.match(new RegExp(`(?:^|/)app/((?:.*/)?)page\\.(?:${PAGE_EXT})$`))
    if (m && framework === 'next') {
      addPage(appRouterRoute(m[1]!), p)
      continue
    }
    /* Next.js pages router (also plain "pages/" conventions in other stacks) */
    m = p.match(new RegExp(`(?:^|/)pages/(.+)\\.(?:${PAGE_EXT})$`))
    if (m) {
      const rel = m[1]!
      if (rel.startsWith('api/') || (rel.split('/').pop() ?? '').startsWith('_')) continue
      addPage('/' + rel.replace(/(?:^|\/)index$/, ''), p)
      continue
    }
    /* SvelteKit */
    m = p.match(/(?:^|\/)src\/routes\/((?:.*\/)?)\+page\.svelte$/)
    if (m) {
      addPage('/' + m[1]!.replace(/\/$/, ''), p)
      continue
    }
    /* Remix flat routes (dots become slashes; _index is the root) */
    m = p.match(new RegExp(`(?:^|/)app/routes/([^/]+)\\.(?:${PAGE_EXT})$`))
    if (m && framework === 'remix') {
      const rel = m[1]!
      if (rel.startsWith('_') && rel !== '_index') continue
      addPage(rel === '_index' ? '/' : '/' + rel.replace(/\./g, '/').replace(/\$/g, ':'), p)
      continue
    }
  }

  /* Storybook stories: curated screens regardless of routing */
  for (const p of paths) {
    if (p.includes('node_modules/')) continue
    const m = p.match(/(?:^|\/)([^/]+)\.stories\.(?:tsx|jsx|ts|js|mdx)$/)
    if (!m) continue
    screens.push({ kind: 'story', route: p, sourcePath: p, title: m[1]!, dynamic: false, source: 'placeholder' })
  }

  /* The component library: PascalCase modules under components/ui dirs — the
     design system made concrete. Small and self-contained, so these
     reconstruct far more faithfully than whole pages. */
  const MAX_COMPONENTS = 60
  let components = 0
  for (const p of paths) {
    if (components >= MAX_COMPONENTS) break
    if (p.includes('node_modules/')) continue
    const m = p.match(/(?:^|\/)(?:components|ui)\/(?:.*\/)?([A-Z][\w]*)\.(?:tsx|jsx)$/)
    if (!m) continue
    if (/\.(stories|test|spec)\./.test(p)) continue
    components++
    screens.push({ kind: 'component', route: p, sourcePath: p, title: m[1]!, dynamic: false, source: 'placeholder' })
  }

  /* Plain HTML anywhere (marketing pages, committed dist/ output) */
  for (const p of paths) {
    if (p.includes('node_modules/') || p.includes('coverage/')) continue
    if (!/\.html?$/.test(p)) continue
    screens.push({
      kind: 'static',
      route: '/' + p,
      sourcePath: p,
      title: titleFromRoute(p),
      dynamic: false,
      source: 'static',
    })
  }

  return screens.slice(0, MAX_SCREENS)
}

/** Fetch the repo's file listing + package.json and build the manifest. */
export async function analyzeConnection(conn: GithubConnection): Promise<RepoManifest> {
  const tree = await ghJson<{ tree: { path: string; type: string }[]; truncated: boolean }>(
    await connectionAuth(conn),
    `/repos/${conn.repo}/git/trees/${encodeURIComponent(conn.branch)}?recursive=1`,
  )
  const paths = tree.tree.filter((e) => e.type === 'blob').map((e) => e.path)

  let pkg: Record<string, unknown> | null = null
  const pkgPath = paths.includes('package.json')
    ? 'package.json'
    : paths.find((p) => /^[^/]+\/package\.json$/.test(p) || /^(apps|packages)\/[^/]+\/package\.json$/.test(p))
  if (pkgPath) {
    try {
      pkg = JSON.parse(await fetchRepoFile(conn, pkgPath)) as Record<string, unknown>
    } catch {
      /* unreadable manifest — detection falls back to path conventions */
    }
  }

  const screens = detectScreens(paths, pkg)
  const framework = appFramework(paths, pkg)
  return {
    connection: connectionInfo(conn),
    framework,
    ...(detectNative(paths, framework) ? { native: true } : {}),
    screens,
    truncated: tree.truncated || screens.length >= MAX_SCREENS,
  }
}

/** The repo's blob paths at the branch head — the reconstruction pass uses
 *  this to resolve a screen's import closure. */
/* an import reads the tree once per card and per file request: keep it a
   few minutes per connection, so one import is a handful of tree fetches */
const TREE_TTL_MS = 5 * 60_000
const trees = new Map<string, { at: number; paths: Promise<string[]> }>()

export async function fetchTreePaths(conn: GithubConnection): Promise<string[]> {
  const key = `${conn.id}:${conn.repo}:${conn.branch}`
  const kept = trees.get(key)
  if (kept && Date.now() - kept.at < TREE_TTL_MS) return kept.paths
  const paths = (async () => {
    const tree = await ghJson<{ tree: { path: string; type: string }[] }>(
      await connectionAuth(conn),
      `/repos/${conn.repo}/git/trees/${encodeURIComponent(conn.branch)}?recursive=1`,
    )
    return tree.tree.filter((e) => e.type === 'blob').map((e) => e.path)
  })()
  trees.set(key, { at: Date.now(), paths })
  /* a failed read is not kept: the next call asks again */
  paths.catch(() => trees.delete(key))
  return paths
}

const MAX_FILE_BYTES = 1_500_000

/** Raw bytes of a repo file — image assets the reconstruction transplants
 *  into doop's asset store so private-repo logos/screenshots render for
 *  every canvas viewer. */
export async function fetchRepoBinary(conn: GithubConnection, path: string): Promise<Buffer> {
  const res = await gh(
    await connectionAuth(conn),
    `/repos/${conn.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(conn.branch)}`,
    'application/vnd.github.raw+json',
  )
  if (!res.ok) throw new Error(`could not read ${path} (${res.status})`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_FILE_BYTES) throw new Error(`${path} exceeds the 1.5 MB asset limit`)
  return buf
}

export async function fetchRepoFile(conn: GithubConnection, path: string): Promise<string> {
  const res = await gh(
    await connectionAuth(conn),
    `/repos/${conn.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(conn.branch)}`,
    'application/vnd.github.raw+json',
  )
  if (!res.ok) throw new Error(`could not read ${path} (${res.status})`)
  const text = await res.text()
  if (text.length > MAX_FILE_BYTES) throw new Error(`${path} exceeds the 1.5 MB import limit`)
  return text
}

/* ------------------------------------------------------------------ */
/* Marker + frame HTML                                                 */

const GITHUB_META = 'doop-github-screen'

/** Same lockdown the importer and ingest stamp on their snapshots. */
const SNAPSHOT_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "style-src 'unsafe-inline'",
  'img-src data: blob: http: https:',
  'font-src data: http: https:',
  'media-src data: blob: http: https:',
].join('; ')

export interface GithubMarker {
  connectionId: string
  kind: ScreenKind
  route: string
  sourcePath: string
  sourceHash?: string
}

/** Which connection/screen a frame came from, or undefined. The marker holds
 *  the connection's public id — the token never appears in frame HTML. */
export function githubFrameMarker(html: string): GithubMarker | undefined {
  const encoded = html.match(new RegExp(`<meta\\s+name=["']${GITHUB_META}["']\\s+content=["']([^"']+)["']`, 'i'))?.[1]
  if (!encoded) return undefined
  try {
    const [connectionId, kind, route, sourcePath, sourceHash] = decodeURIComponent(encoded).split('|')
    if (!connectionId || !kind || !route) return undefined
    return {
      connectionId,
      kind: kind as ScreenKind,
      route,
      sourcePath: sourcePath ?? '',
      ...(sourceHash && { sourceHash }),
    }
  } catch {
    return undefined
  }
}

function markerMeta(
  connId: string,
  screen: { kind: ScreenKind; route: string; sourcePath: string },
  sourceHash?: string,
): string {
  const fields = [connId, screen.kind, screen.route, screen.sourcePath]
  if (sourceHash) fields.push(sourceHash)
  const content = encodeURIComponent(fields.join('|'))
  return `<meta name="${GITHUB_META}" content="${content}">`
}

function injectHead(html: string, inject: string): string {
  let out = placeInHead(html, inject)
  if (!/^\s*<!doctype/i.test(out)) out = '<!doctype html>\n' + out
  return out
}

/** Repo HTML → frame HTML: scrub, stamp marker + CSP, and point relative
 *  asset URLs at raw.githubusercontent.com (resolves for public repos; for
 *  private ones same-repo assets simply won't load — the markup still does). */
export function wrapRepoHtml(
  html: string,
  conn: Pick<GithubConnection, 'id' | 'repo' | 'branch'>,
  screen: { kind: ScreenKind; route: string; sourcePath: string },
  sourceHash?: string,
): string {
  const dir = screen.sourcePath.includes('/') ? screen.sourcePath.slice(0, screen.sourcePath.lastIndexOf('/') + 1) : ''
  const base = `https://raw.githubusercontent.com/${conn.repo}/${conn.branch}/${dir}`
  const inject =
    markerMeta(conn.id, screen, sourceHash) +
    `<meta http-equiv="Content-Security-Policy" content="${SNAPSHOT_CSP}">` +
    `<base href="${base.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`
  return injectHead(sanitizeSnapshotHtml(html), inject)
}

/** A model-generated reconstruction → frame HTML: same scrub + marker as
 *  repo HTML, but no raw.githubusercontent base — the document is
 *  self-contained by instruction. */
export function wrapGeneratedHtml(
  html: string,
  conn: Pick<GithubConnection, 'id' | 'repo' | 'branch'>,
  screen: { kind: ScreenKind; route: string; sourcePath: string },
): string {
  const inject = markerMeta(conn.id, screen) + `<meta http-equiv="Content-Security-Policy" content="${SNAPSHOT_CSP}">`
  return injectHead(sanitizeSnapshotHtml(html), inject)
}

/* ------------------------------------------------------------------ */
/* Import + resync                                                     */

const MAX_IMPORT_SCREENS = 40

/** A screen's identity across analyze → import → resync. */
function screenIdentity(s: { kind: string; route: string; sourcePath: string }): string {
  return `${s.kind}|${s.route}|${s.sourcePath}`
}

/** Resolve the client-echoed selection against a manifest the server just
 *  computed. The request body only ever picks WHICH manifest screens to
 *  import — kind, lane, path, and title all come from the manifest, so a
 *  crafted sourcePath can never read an arbitrary repo file into frame HTML
 *  that every canvas viewer can open. Unknown entries are reported, not
 *  imported. */
export function matchSelection(manifest: RepoScreen[], raw: unknown): { screens: RepoScreen[]; rejected: string[] } {
  if (!Array.isArray(raw)) throw new Error('screens must be an array')
  if (!raw.length) throw new Error('select at least one screen')
  if (raw.length > MAX_IMPORT_SCREENS) throw new Error(`an import is limited to ${MAX_IMPORT_SCREENS} screens`)
  const byIdentity = new Map(manifest.map((s) => [screenIdentity(s), s]))
  const screens: RepoScreen[] = []
  const rejected: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const { kind, route, sourcePath } = (item ?? {}) as Record<string, unknown>
    const identity = screenIdentity({
      kind: String(kind ?? ''),
      route: String(route ?? ''),
      sourcePath: String(sourcePath ?? ''),
    })
    if (seen.has(identity)) continue
    seen.add(identity)
    const screen = byIdentity.get(identity)
    if (screen) screens.push(screen)
    else rejected.push(String(route ?? sourcePath ?? 'unknown'))
  }
  return { screens, rejected }
}

/** A card from this connection just landed a frame — the modal's "last
 *  synced" reads it. Fire-and-forget. */
export function markSynced(connectionId: string): void {
  db.update(githubConnections)
    .set({ lastSyncedAt: Date.now() })
    .where(eq(githubConnections.id, connectionId))
    .catch((err: unknown) => console.error('[github] lastSyncedAt write failed', err))
}

/** Frames imported by a connection, for the import modal's per-repo count. */
export function importedFrameCount(canvas: { frames: Frame[] }, connectionId: string): number {
  return canvas.frames.filter((f) => githubFrameMarker(f.html)?.connectionId === connectionId).length
}
