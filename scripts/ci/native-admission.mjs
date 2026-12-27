// Required `tests` admission: native evidence is always bound to the live PR head.
// No write token or status API is used. Unreadable/incomplete evidence fails closed.
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export const nativeCoverage = {
  desktop: {
    prefixes: ['desktop/', '.github/actions/setup-desktop/', '.github/actions/native-proof/'],
    jobs: ['build-macos', 'build-windows', 'build-linux'],
  },
  ios: { prefixes: ['ios/', '.github/actions/native-proof/'], jobs: ['build'] },
  android: { prefixes: ['android/', 'ios/BlitzKit/', '.github/actions/native-proof/'], jobs: ['build'] },
  'desktop-release': {
    prefixes: ['.github/actions/setup-desktop/', '.github/actions/native-proof/'],
    jobs: ['dmg-macos', 'nsis-windows', 'linux'],
  },
  'ios-release': { prefixes: ['.github/actions/native-proof/'], jobs: ['archive'] },
}
const sha = /^[0-9a-f]{40}$/
const fail = (message) => {
  throw new Error('native-admission: ' + message)
}
const pathFor = (name) => `.github/workflows/${name}.yml`
export function nativeWorkflows(paths) {
  if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string' || !p || p.includes('..'))) fail('invalid paths')
  return Object.entries(nativeCoverage)
    .filter(([name, rule]) =>
      paths.some((p) => p === pathFor(name) || rule.prefixes.some((prefix) => p.startsWith(prefix))),
    )
    .map(([name]) => name)
}
function identity(pr) {
  if (
    !pr ||
    pr.state !== 'open' ||
    typeof pr.draft !== 'boolean' ||
    !sha.test(pr.head?.sha ?? '') ||
    !sha.test(pr.base?.sha ?? '') ||
    !pr.head?.repo?.full_name ||
    !Number.isInteger(pr.changed_files) ||
    pr.changed_files < 0 ||
    !Array.isArray(pr.labels)
  )
    fail('invalid PR identity')
  return JSON.stringify([
    pr.head.sha,
    pr.base.sha,
    pr.head.repo.full_name,
    pr.changed_files,
    pr.draft,
    pr.labels.map((l) => l.name).sort((a, b) => a.localeCompare(b)),
  ])
}
async function changedPaths(api, count) {
  if (count >= 3000) fail('file list may be truncated at GitHub limit')
  const files = []
  for (let page = 1; ; page++) {
    const batch = await api.files(page)
    if (!Array.isArray(batch) || batch.length > 100) fail('unreadable file list')
    files.push(...batch)
    if (files.length > count) fail('file list changed')
    if (batch.length < 100) break
  }
  if (files.length !== count) fail('truncated file list')
  return files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename]))
}
async function proof(api, name, pr) {
  const data = await api.runs(name, pr.head.sha)
  if (!Array.isArray(data?.workflow_runs)) fail('unreadable runs')
  const runs = data.workflow_runs
    .filter(
      (r) =>
        r.path === pathFor(name) &&
        r.event === 'pull_request' &&
        r.head_sha === pr.head.sha &&
        r.head_repository?.full_name === pr.head.repo.full_name,
    )
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)
  const run = runs[0]
  if (!run) return null
  if (!Number.isInteger(run.id) || !Number.isInteger(run.run_attempt) || run.run_attempt < 1 || !run.created_at)
    fail('invalid run identity')
  if (run.status !== 'completed') return null
  if (run.conclusion !== 'success') fail(`${name} ${run.conclusion}`)
  const dataJobs = await api.jobs(run)
  if (!Array.isArray(dataJobs?.jobs) || dataJobs.jobs.length >= 100) fail('unreadable jobs')
  for (const expected of nativeCoverage[name].jobs) {
    const jobs = dataJobs.jobs.filter((j) => j.name === expected)
    if (jobs.length !== 1 || jobs[0].conclusion !== 'success' || jobs[0].run_attempt !== run.run_attempt)
      fail(`${name}/${expected}: missing, skipped, failed or partial-rerun proof`)
    const markers = jobs[0].steps?.filter((s) => s.name === `Native proof ${pr.base.sha} ${pr.head.sha}`)
    if (markers?.length !== 1 || markers[0].conclusion !== 'success')
      fail(`${name}/${expected}: missing checkout proof`)
  }
  return { workflow: name, run: run.id, attempt: run.run_attempt, head: run.head_sha }
}
export async function admitNative({
  api,
  head,
  base,
  timeout = 45 * 60 * 1000,
  pause = () => new Promise((resolve) => setTimeout(resolve, 30000)),
}) {
  const initial = await api.pr()
  const startIdentity = identity(initial)
  if (!sha.test(head ?? '') || !sha.test(base ?? '') || initial.head.sha !== head || initial.base.sha !== base)
    fail('event identity is stale')
  const required = nativeWorkflows(await changedPaths(api, initial.changed_files))
  if (required.length && initial.draft && !initial.labels.some((l) => l.name === 'native-validation'))
    fail('native draft needs the native-validation label before final proof')
  const deadline = Date.now() + timeout
  let results
  do {
    if (identity(await api.pr()) !== startIdentity) fail('PR identity changed during admission')
    results = await Promise.all(required.map((name) => proof(api, name, initial)))
    if (results.every(Boolean)) break
    if (Date.now() >= deadline) fail('timeout waiting for exact-head native proof')
    await pause()
  } while (results.some((result) => !result))
  if (identity(await api.pr()) !== startIdentity) fail('PR identity changed during admission')
  return results
}

// A normal CI job uses its existing read token. HTTP failures never become success.
export function githubApi({ repository, number, token, request = fetch }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !Number.isInteger(number) || number < 1 || !token)
    fail('invalid GitHub read context')
  const get = async (path) => {
    const response = await request(`https://api.github.com/repos/${repository}/${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(30000),
    })
    if (!response.ok) fail(`GitHub read HTTP ${response.status}`)
    return response.json()
  }
  return {
    pr: () => get(`pulls/${number}`),
    files: (page) => get(`pulls/${number}/files?per_page=100&page=${page}`),
    runs: (name, head) => get(`actions/workflows/${name}.yml/runs?event=pull_request&head_sha=${head}&per_page=100`),
    jobs: (run) => get(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`),
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.env.GITHUB_EVENT_NAME !== 'pull_request') fail('expected pull_request event')
    const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'))
    const api = githubApi({
      repository: process.env.GITHUB_REPOSITORY,
      number: event.number,
      token: process.env.GH_TOKEN,
    })
    const proof = await admitNative({ api, head: event.pull_request.head.sha, base: event.pull_request.base.sha })
    console.log('native-admission PASS ' + JSON.stringify(proof))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
