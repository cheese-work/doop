// One DM to Cheese per deploy incident (CHE-9959, plan CHE-9850 S5). The body and the dedup key are pure functions; the
// CLI reads the red run that woke `cd-alarm.yml` and delivers one decision card.
//
// Incidents: `slot-late` (the slot is not delivered at slot + 90 min; the S2 alarm of `cd-watch.mjs freshness`) and
// `preflight-red` (S6 `cd-preflight.yml` failed). S8 adds `merge-late` by calling `deliver` with its own incident.
//
// Delivery is the multica fork's route (`deploy/cd/notify-approval.sh`, CHE-4879): one card POSTed to
// `/api/decisions/ci`, the one route a scoped PAT (`decisions:ci_request`) may call. The server dedups by the card's
// candidate SHA, so the dedup key (kind, SHA or PR, step) is hashed into one: the same incident again returns the open
// card (200), a card that a newer one superseded answers 409; both mean "already sent". Anything else fails the job,
// and GitHub's email on the red job is the fallback. The Multica server is tailnet-only, so the job runs on the gate runner.
// ponytail: one anchor issue for every kind. The server withdraws an older open card when a newer candidate arrives on
// the same issue, so a newer incident can withdraw an older unanswered one. One issue per kind if that ever matters.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const RUNNER_OWNER = 'c00-hermes-devops'
const CD_LANE = 'CD lane'

export const incidentKey = ({ kind, ref, step }) => `${kind}:${ref}:${step}`
// The server takes a 7 to 64 hex "candidate SHA" as the card's identity: the hash of the key.
export const dedupSha = (incident) => createHash('sha256').update(incidentKey(incident)).digest('hex').slice(0, 40)

const NEXT = {
  D1: 'Fix the D1 image build, then let the next slot deploy.',
  marker: 'Lift the deploy marker with cd-lift.yml, then let the next slot deploy.',
  c00: 'Check the C00 deploy runner and the X99 gate runner, then re-run the red job.',
}
const nextAction = (step) => NEXT[step] ?? 'Read the red run, fix the failing step, then re-run it.'

// The S2 alarm (`freshness()` output) as an incident, or null when nothing is overdue.
export function slotIncident({ out, candidate, slotMs, runUrl }) {
  if (!out?.alarm) return null
  const step = out.diagnosis?.step ?? 'D2'
  return {
    kind: 'slot-late',
    ref: candidate?.sha ?? 'none',
    step,
    owner: out.diagnosis?.owner ?? CD_LANE,
    behind: `${out.reason} (slot ${new Date(slotMs).toISOString().replace(/\.\d{3}Z$/, 'Z')})`,
    next: nextAction(step),
    run_url: runUrl,
  }
}

// A red `CD preflight` run as an incident: the first failed job (the `report` job last) names the step.
export function preflightIncident({ run, jobs }) {
  const failed = jobs.filter((j) => j.conclusion === 'failure')
  const job = failed.find((j) => j.name !== 'report') ?? failed[0]
  if (!job) return null
  const pr = run.pull_requests?.[0]?.number
  const owner = job.name === 'c00' ? RUNNER_OWNER : pr ? 'PR author' : CD_LANE
  return {
    kind: 'preflight-red',
    ref: pr ? `pr:${pr}` : String(run.head_sha),
    step: job.name,
    owner,
    behind: `the CD preflight is red at step ${job.name} (${pr ? `PR #${pr}` : `${String(run.event)} run`})`,
    next: nextAction(job.name),
    run_url: run.html_url,
  }
}

const short = (ref) => (/^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref)

// The card the server takes (`POST /api/decisions/ci`), in the shape of the fork's `notify-approval.sh`.
export function incidentBody(incident, { issue, member, comment }, nowMs = Date.now()) {
  const { kind, ref, step, owner, behind, next, run_url: url } = incident
  const option = (label, what, pro, con, cost) => ({
    label,
    what_happens: what,
    pros: [pro],
    cons: [con],
    cost_or_time: cost,
  })
  return {
    issue_id: issue,
    for: member,
    candidate_sha: dedupSha(incident),
    candidate_at: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ask: {
      context_eli10: `Deploy incident ${kind} on ${short(ref)}: ${behind}.`,
      agent_did: `The CD alarm found it. Failing step: ${step}. Owner: ${owner}. Run: ${url}`,
      decision: `Who handles the ${kind} incident at step ${step}?`,
      stakes_if_wrong: 'The doop deploy train stays stuck: C00 runs older code until someone acts.',
      options: [
        option(
          `Owner handles it`,
          `${owner} does this: ${next}`,
          'No work for you',
          'Waits on the owner',
          'About 1 hour',
        ),
        option(
          'I handle it',
          `You do this yourself: ${next}`,
          'Fastest if you are free',
          'Takes your time',
          'About 30 minutes',
        ),
      ],
      recommendation: `Owner handles it: ${owner} knows step ${step}.`,
      recommended_option: 'Owner handles it',
      default_if_no_reply: `${owner} handles it; the alarm sends no second DM for this incident.`,
      source_issue_id: issue,
      source_comment_id: comment,
    },
  }
}

const NEED = [
  'MULTICA_SERVER_URL',
  'MULTICA_TOKEN',
  'MULTICA_WORKSPACE_ID',
  'CD_ALARM_ISSUE',
  'CD_ALARM_MEMBER_ID',
  'CD_ALARM_SOURCE_COMMENT',
]

// One POST. 201 a new card, 200 the same incident again, 409 the incident already had a card that a newer one superseded.
export async function deliver({ incident, env, fetchImpl = fetch, nowMs = Date.now() }) {
  const missing = NEED.filter((k) => !env[k]?.trim())
  if (missing.length > 0) throw new Error(`cd-alarm: not configured, missing ${missing.join(', ')}`)
  const body = incidentBody(
    incident,
    { issue: env.CD_ALARM_ISSUE, member: env.CD_ALARM_MEMBER_ID, comment: env.CD_ALARM_SOURCE_COMMENT },
    nowMs,
  )
  const res = await fetchImpl(`${env.MULTICA_SERVER_URL.replace(/\/+$/, '')}/api/decisions/ci`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.MULTICA_TOKEN}`,
      'X-Workspace-ID': env.MULTICA_WORKSPACE_ID,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  })
  const key = incidentKey(incident)
  if (res.status === 201) return `cd-alarm: delivered one DM for ${key}`
  if (res.status === 200 || res.status === 409) return `cd-alarm: ${key} already has its DM (${res.status}); sent none`
  throw new Error(`cd-alarm: the Multica server refused the card for ${key}: ${res.status}`)
}

// ---------------------------------------------------------------------------------------------
// CLI: node scripts/cd-alarm.mjs, with env REPO, RUN_ID and GH_TOKEN naming the red run, plus the delivery env.
const gh = (args) => {
  const r = spawnSync('gh', args, { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`gh ${args.join(' ')} failed: ${r.stderr.trim()}`)
  return r.stdout
}
const api = (repo, route) => JSON.parse(gh(['api', `repos/${repo}/${route}`]))

// The `cd-incident.json` the freshness watcher wrote, or null when its run wrote none (no alarm).
function watcherIncident(repo, id) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cd-alarm-'))
  try {
    const r = spawnSync('gh', ['run', 'download', String(id), '--repo', repo, '--name', 'cd-incident', '--dir', dir], {
      encoding: 'utf8',
    })
    if (r.status !== 0) {
      if (/no artifact|not found|expired|no valid artifacts/i.test(r.stderr)) return null
      throw new Error(`gh run download ${id} failed: ${r.stderr.trim()}`)
    }
    return JSON.parse(readFileSync(path.join(dir, 'cd-incident.json'), 'utf8'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function main(env = process.env) {
  const { REPO: repo, RUN_ID: id } = env
  const run = api(repo, `actions/runs/${id}`)
  let incident = null
  if (run.name === 'CD preflight') {
    incident = preflightIncident({ run, jobs: api(repo, `actions/runs/${id}/jobs?per_page=100`).jobs })
  } else if (run.name === 'CD freshness watch') {
    incident = watcherIncident(repo, id)
  }
  if (!incident) return console.log(`cd-alarm: run ${id} (${run.name}) is not an incident; sent none`)
  console.log(await deliver({ incident, env }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.log(`::error::${err.message}`)
    process.exit(1)
  })
}
