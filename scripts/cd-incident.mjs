// One GitHub issue for the deploy train's open incidents (RC-258). The CD freshness watch failed 187 of 200 runs, every
// 15 min, on one unchanged alarm. Now an incident fails its watch once and is filed on one open issue labelled
// `cd-incident`; the same incident again keeps the run green, a changed one fails it again and comments, and the issue
// closes when no source has an incident left. Sources: `freshness` (cd-watch.mjs) and `main:<workflow>` (`main-red`
// below: cheese/main CI or Image failing 2 times in a row). The issue body holds the state; the workflow token writes it
// (issues: write), no other secret. Any read or write that fails throws, so the watch fails closed.
//   node scripts/cd-incident.mjs main-red   (main-red-issue.yml, on a finished CI or Image run of cheese/main)
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const LABEL = 'cd-incident'
const TITLE = 'Deploy train incident (cd-incident)'
const STATE = /<!-- cd-incident-state (\{[\s\S]*?\}) -->/

// The same incident whatever its age: the alarm's minute counts change every run.
export function incidentKey(out) {
  const reason = String(out.reason ?? '').replace(/, (?:still unfinished )?\d+ min after the slot \(limit \d+\)/g, '')
  return `${out.diagnosis?.step ?? 'watch'}: ${reason}`
}

export const parseState = (body) => {
  const m = STATE.exec(body ?? '')
  return m ? JSON.parse(m[1]) : { entries: {} }
}

export function renderBody(state) {
  const lines = Object.entries(state.entries).map(
    ([source, e]) =>
      `- **${source}** since ${e.since}${e.owner ? `, owner: ${e.owner}` : ''}\n  ${e.detail}\n  last seen ${e.lastSeen}: ${e.lastRun}`,
  )
  return [
    'Open incidents of the doop deploy train. Each one failed its watch once; repeats keep the runs green and update',
    'this list. The issue closes by itself when every incident clears (`scripts/cd-incident.mjs`, RC-258).',
    '',
    ...lines,
    '',
    `<!-- cd-incident-state ${JSON.stringify(state)} -->`,
  ].join('\n')
}

// Files `entry` (`{ key, detail, owner? }`) for `source`, or clears it when `entry` is null. Returns whether the incident
// is new (no open issue, or another key for this source) and the issue number (null when nothing is open).
export function reportIncident({ gh, repo, source, entry, runUrl, nowIso = new Date().toISOString() }) {
  const json = (args, input) => JSON.parse(gh(args, input))
  const send = (method, route, body) =>
    json(['api', '-X', method, `repos/${repo}/${route}`, '--input', '-'], JSON.stringify(body))
  const open = json(['api', `repos/${repo}/issues?state=open&labels=${LABEL}&per_page=10`])
    .filter((i) => !i.pull_request)
    .sort((a, b) => a.number - b.number)[0]
  const state = open ? parseState(open.body) : { entries: {} }
  const before = state.entries[source]
  if (!entry) {
    if (!open || !before) return { isNew: false, issue: open?.number ?? null }
    delete state.entries[source]
    const done = Object.keys(state.entries).length === 0
    send('PATCH', `issues/${open.number}`, { body: renderBody(state), ...(done ? { state: 'closed' } : {}) })
    return { isNew: false, issue: done ? null : open.number }
  }
  const isNew = before?.key !== entry.key
  state.entries[source] = {
    ...entry,
    since: isNew ? nowIso : before.since,
    lastSeen: nowIso,
    lastRun: runUrl ?? 'local run',
  }
  if (!open) {
    const made = send('POST', 'issues', { title: TITLE, body: renderBody(state), labels: [LABEL] })
    return { isNew: true, issue: made.number }
  }
  send('PATCH', `issues/${open.number}`, { body: renderBody(state) })
  if (isNew) send('POST', `issues/${open.number}/comments`, { body: `New incident, **${source}**: ${entry.detail}` })
  return { isNew, issue: open.number }
}

// The freshness watch's alarm, filed: `loud` (fail the run) only for a new incident.
export function incidentAlarm({ gh, repo, source, out, runUrl, nowIso }) {
  const d = out.diagnosis
  const detail = d ? `${out.reason} (stuck at ${d.step}: ${d.reason})` : out.reason
  const entry = { key: incidentKey(out), detail, ...(d?.owner ? { owner: d.owner } : {}) }
  const { isNew, issue } = reportIncident({ gh, repo, source, entry, runUrl, nowIso })
  return { loud: isNew, issue }
}

// `runs`: the workflow's push runs on cheese/main, newest first. Cancelled and skipped runs say nothing.
export function mainRedVerdict(workflow, runs) {
  const done = runs.filter((r) => !['cancelled', 'skipped', null, undefined].includes(r.conclusion))
  const [last, prev] = done
  if (!last) return { action: 'wait' }
  if (last.conclusion === 'success') return { action: 'clear' }
  if (last.conclusion !== 'failure' || prev?.conclusion !== 'failure') return { action: 'wait' }
  const detail = `${workflow} failed 2 times in a row on cheese/main: ${last.head_sha.slice(0, 7)} ${last.html_url}, ${prev.head_sha.slice(0, 7)} ${prev.html_url}`
  return { action: 'file', entry: { key: `main:${workflow}`, detail } }
}

const gh = (args, input) => {
  const r = spawnSync('gh', args, { encoding: 'utf8', env: process.env, input, maxBuffer: 16 * 1024 * 1024 })
  if (r.error || r.status !== 0)
    throw new Error(`gh ${args.slice(0, 4).join(' ')} failed: ${r.stderr?.trim() || r.error}`)
  return r.stdout
}

function cli(argv, env) {
  if (argv[0] !== 'main-red') throw new Error(`unknown command '${argv[0]}'`)
  const repo = env.REPO
  const workflow = env.WORKFLOW_NAME
  const id = env.WORKFLOW_ID
  const branch = encodeURIComponent(env.MAIN_BRANCH)
  const route = `repos/${repo}/actions/workflows/${id}/runs?branch=${branch}&event=push&status=completed&per_page=10`
  const runs = JSON.parse(gh(['api', route])).workflow_runs
  const verdict = mainRedVerdict(workflow, runs)
  console.log(`cd-incident main-red: ${workflow}: ${verdict.action}`)
  if (verdict.action === 'wait') return
  const runUrl = `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`
  const out = reportIncident({ gh, repo, source: `main:${workflow}`, entry: verdict.entry ?? null, runUrl })
  console.log(`cd-incident main-red: issue ${out.issue ?? 'none open'}${out.isNew ? ' (new incident)' : ''}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    cli(process.argv.slice(2), process.env)
  } catch (err) {
    console.log(`::error::cd-incident failed: ${err.message}`)
    process.exit(1)
  }
}
