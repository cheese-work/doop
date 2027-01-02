// The two watchers of the doop deploy train (CHE-5550, plan CHE-5474 C-7). The decisions are pure functions;
// the CLI at the bottom reads facts from GitHub and from C00's /healthz and acts on them.
//   freshness  (no workflow runs it: RC-273 removed its watcher)  C-7.1: a slot 45 min old with a qualified candidate
//              ahead of the last successful D2 SHA and no D2 run since: one `schedule_backup` dispatch. At 90 min:
//              fail the run, and still send that one dispatch when no D2 run exists since the slot (CHE-10498). A failed D1 build is rerun once.
//   live       (cd-live-revision.yml, GitHub-hosted)      C-7.2: C00's /healthz revision must not be behind
//              the last successful D2 SHA.
// "Last successful D2 SHA" has four answers: known (a SHA), pending (a young D2 run may still confirm: the SHA comparison waits, the 90 min alarm and the health check do not), none (a proven first deployment: every D2 run is readable
// and none was confirmed) and unknown (the history cannot be read). Unknown fails both watchers visibly; it is never
// read as none. D2's evidence job records every confirmed deploy as a GitHub deployment (`record`), which outlives the
// 90 day artifacts and any number of skipped runs; the deploy-evidence artifacts are the fallback before the first record.
// A D2 run that skips ends green, so a run conclusion says nothing about what was deployed.
// Both watchers do nothing while DOOP_DEPLOY_TRAIN is not `on`: with the train off nothing is due, so an alarm
// would only be noise. They are scheduled before the switch can turn on, so that their first runs are already seen.
// RC-148: repo variable DOOP_CD_WATCH_ALARM=off makes an alarm advisory (see alarmSwitch). Each run writes its states
// to the job summary.
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { recordLive } from './deploy-live-record.mjs'
import { assertBranch, gitIsAncestor, onlyLiveObservationPending, pickCandidate } from './deploy-gate.mjs'

const MIN = 60_000
const RECORD_ENV = 'c00-doop'
const SHA40 = /^[0-9a-f]{40}$/
// D2's slots: cron `17 23,7,15 * * *`, as minutes after midnight UTC (06:17, 14:17 and 22:17 ICT).
const SLOT_MINUTES = [7 * 60 + 17, 15 * 60 + 17, 23 * 60 + 17]
const DISPATCH_AFTER = 45 * MIN
const ALARM_AFTER = 90 * MIN
const SKEW = 5 * MIN // runner clock against GitHub clock
const RERUN_WINDOW = 30 * 24 * 60 * MIN // GitHub allows a rerun up to 30 days after the run
const MAX_LIVE_AGE = 12 * 60 * MIN
const STUCK_AFTER = 3 * 60 * MIN // D2's job timeouts add up to under 2 h
// Where C00 serves doop's /healthz over the tailnet (host[:port], no scheme). Repo variable DOOP_C00_HOST overrides it; a
// missing or blank variable is not a failure (CHE-9479). Documented in deploy/cd/README.md.
const DEFAULT_C00_HOST = 'congvc-c00.taila6fa8a.ts.net:34443'
export const c00Host = (env) => env.DOOP_C00_HOST?.trim() || DEFAULT_C00_HOST
// CHE-11272: the deploy branch is an explicit input (the repository's default branch, DOOP_DEPLOY_BRANCH), never a default.
// D1 runs of that branch's pushes: `query` is '' or an extra `status=success&` filter.
export const d1RunsPath = (branch, query) =>
  `actions/workflows/image.yml/runs?branch=${assertBranch(branch)}&event=push&${query}per_page=50`
// The one backup dispatch of D2, from the bot: ref is the deploy branch.
export const dispatchArgs = (repo, branch) => [
  'api',
  '-X',
  'POST',
  `repos/${repo}/actions/workflows/cd-deploy.yml/dispatches`,
  '-f',
  `ref=${assertBranch(branch)}`,
  '-f',
  'inputs[mode]=train',
  '-f',
  'inputs[schedule_backup]=true',
]
const short = (sha) => String(sha ?? 'none').slice(0, 7)

// The newest D2 slot at or before `nowMs`, as epoch ms.
export function lastSlot(nowMs) {
  const day = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate())
  const slots = [-1, 0].flatMap((d) => SLOT_MINUTES.map((m) => day + d * 24 * 60 * MIN + m * MIN))
  return Math.max(...slots.filter((s) => s <= nowMs))
}

// Why D2's gate skipped its newest run (deploy-evidence `skip_reason`). `suspended` and `unreadable` need Cheese to lift
// the marker, so the watcher alarms and never dispatches. `busy` and `armed` wait for the blocking run, then send one
// dispatch.
const LIFT_SKIPS = ['suspended', 'unreadable']
const WAIT_SKIPS = ['busy', 'armed']
// The alarm's owner: a quiet slot with no live run at all points at the runner (c00-hermes-devops); otherwise the CD lane.
const QUIET_OWNER = { runnerDown: 'c00-hermes-devops', otherwise: 'CD lane' }

// RC-148: the watchers' one advisory switch, repo variable DOOP_CD_WATCH_ALARM. Exactly `off` turns an alarm into a
// warning and a green run. Unset, `on` or any other value keeps the alarm, so a typo never silences it. The switch
// never touches the backup dispatch, the D1 rerun, the live evidence, or the failure of an unreadable history.
export function alarmSwitch(value) {
  if (value === 'off') return { on: false, state: 'off (DOOP_CD_WATCH_ALARM=off): an alarm is a warning' }
  if (value === 'on') return { on: true, state: 'on (DOOP_CD_WATCH_ALARM=on)' }
  if (value === undefined || value === '') return { on: true, state: 'on (DOOP_CD_WATCH_ALARM is unset)' }
  return { on: true, state: `on (DOOP_CD_WATCH_ALARM=${JSON.stringify(String(value).slice(0, 20))} is not on or off)` }
}

// RC-148: the run's states in the job summary, one bullet each: the title and switch states first, before any I/O, then
// the result, and on a failure (a failed dispatch included) its one-line reason. Outside Actions there is no summary.
export function summaryLines(lines, title = null) {
  const bullets = lines.map((l) => `- ${String(l).replace(/\s+/g, ' ').slice(0, 400)}`).join('\n')
  return `${title ? `### ${title}\n\n` : ''}${bullets}\n`
}
function summarize(env, lines, title = null) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summaryLines(lines, title))
}
// Runs `act`; when it throws, the summary names the step and why, and the error still fails the run.
function noted(env, what, act) {
  try {
    return act()
  } catch (err) {
    summarize(env, [`${what}: failed: ${err.message}`])
    throw err
  }
}

// Which step is at fault, and who owns it (plan r5, S2 diagnosis). The first matching fact wins. Facts that the caller
// cannot measure are left null and never match. A confirm that read back `inconclusive` is not here: D2's evidence has no
// such outcome yet, so there is nothing to measure (it belongs to S4, which adds the confirm read-back result).
export function diagnose({ d1Red = false, d1Author = null, markerSuspended = false }) {
  if (d1Red) return { step: 'D1', reason: 'the D1 image build failed', owner: d1Author ?? 'PR author' }
  if (markerSuspended) return { step: 'marker', reason: 'the deploy marker is suspended', owner: 'Cheese' }
  return null
}

// The `live-evidence.json` the live check writes: the full revision C00 served, whether it was healthy, when it was
// observed, and the run that observed it. `body` is /healthz's answer (null when it did not answer).
export function liveEvidence({ body, observedMs, runId, runAttempt }) {
  const revision = typeof body?.revision === 'string' && SHA40.test(body.revision) ? body.revision : null
  return {
    schema: 1,
    revision,
    ok: body?.ok === true && revision !== null,
    observed_at: new Date(observedMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    run_id: /^\d+$/.test(String(runId ?? '')) ? Number(runId) : null,
    run_attempt: /^\d+$/.test(String(runAttempt ?? '')) ? Number(runAttempt) : null,
  }
}

// A deployment of the slot's target since the slot (P1a): a D2 run's `deploy-evidence.json` that confirmed `sha` after the
// slot. A normal slot that deploys, and a busy slot recovered by the one dispatch, are delivered by this fact, not by the
// quiet-slot proof (they have no `current` skip). `evidences` are the evidence of the D2 runs created since the slot.
// Needs outcome `confirmed`, the full `candidate_sha` equal to `sha`, and a confirmation time after the slot.
// RC-268: D2 also starts when an Image (D1) run finishes, and the gate turns that start down (skip reason `upstream`)
// unless the D1 run was a green push to the deploy branch. Such a run was never a deploy attempt, so it is not a D2 run
// for the slot: counted, it hid a missed slot's backup dispatch. The ids of the finished `workflow_run` starts whose own
// evidence says `upstream`; `read(id)` is that run's deploy-evidence (or null). Anything unproven stays counted.
export async function turnedDown(runs, read) {
  const out = new Set()
  for (const r of runs ?? []) {
    if (r.event !== 'workflow_run' || r.status !== 'completed') continue
    if ((await read(r.id))?.skip_reason === 'upstream') out.add(r.id)
  }
  return out
}
// The D2 run list since the slot (`{ total_count, workflow_runs }`) without the runs in `drop`.
export function slotRuns(listed, drop) {
  const runs = (listed?.workflow_runs ?? []).filter((r) => !drop.has(r.id))
  return { total_count: Math.max(0, Number(listed?.total_count ?? 0) - drop.size), workflow_runs: runs }
}

export function confirmedSinceSlot({ evidences, slotMs, sha }) {
  for (const e of evidences ?? []) {
    if (!e || e.schema !== 1 || e.outcome !== 'confirmed' || e.candidate_sha !== sha) continue
    const at = Date.parse(e.times?.confirmed?.utc ?? '')
    if (!Number.isFinite(at) || at <= slotMs) continue
    return { delivered: true, reason: `D2 run ${e.run_id ?? '?'} confirmed ${short(sha)} at ${e.times.confirmed.utc}` }
  }
  return { delivered: false, reason: 'no D2 run since the slot confirmed the candidate' }
}

// Quiet slot (option A, FP-03): when the candidate already equals the deployed SHA, the slot counts as delivered only with
// fresh live evidence. `evidence` is one `live-evidence.json` (from `cd-watch live`), `slotMs` the slot's epoch ms, `sha`
// the candidate. Its observation must be after the slot, name the full target revision, and report healthy. It must also
// be bound: `run` is the live run (`{ id, attempt }`) the artifact was downloaded from, and the evidence must name that
// run and attempt; `slotSkip` is the skip reason of the slot's own D2 run, which must be `current` (the gate found
// nothing to deploy). Nothing else (a green workflow, a head SHA) proves it. Missing facts fail closed.
export function quietSlotProof({ evidence, slotMs, sha, run = null, slotSkip = null }) {
  if (!evidence || evidence.schema !== 1) return { delivered: false, reason: 'no live evidence since the slot' }
  const observed = Date.parse(evidence.observed_at ?? '')
  if (!Number.isFinite(observed) || observed <= slotMs) {
    return { delivered: false, reason: 'the live evidence was observed before the slot' }
  }
  if (evidence.revision !== sha) {
    return {
      delivered: false,
      reason: `the live evidence names ${short(evidence.revision)}, not the slot target ${short(sha)}`,
    }
  }
  if (evidence.ok !== true) return { delivered: false, reason: 'the live evidence is not healthy' }
  if (!Number.isInteger(evidence.run_id) || !Number.isInteger(evidence.run_attempt)) {
    return { delivered: false, reason: 'the live evidence does not name the run and attempt that observed it' }
  }
  if (!run || evidence.run_id !== run.id || evidence.run_attempt !== run.attempt) {
    return {
      delivered: false,
      reason: `the live evidence names run ${evidence.run_id}.${evidence.run_attempt}, not the live run it came from`,
    }
  }
  if (slotSkip !== 'current') {
    return {
      delivered: false,
      reason: `the slot's D2 run did not skip with \`current\` (${slotSkip ?? 'no finished D2 run since the slot'})`,
    }
  }
  return {
    delivered: true,
    reason: `live ${short(sha)} healthy, observed ${evidence.observed_at} (live run ${evidence.run_id}.${evidence.run_attempt})`,
  }
}

// The newest qualified D1 candidate that was on cheese/main, and built, at `slotMs` (CHE-9956, FP-05). `runs` is D1's push runs, newest
// first. A D1 push run is created by the push that put its commit on cheese/main, so `created_at` is the time the commit
// landed. A commit that landed after the slot is not due until the next one: taking the newest run instead would call
// every merge between a slot and slot + 90 min overdue.
// `deployedSha` (optional): when the SHA D2 last confirmed is itself a later candidate (a dispatch delivered it after the
// slot), that later run is returned, so the older slot candidate is not called undelivered.
export function slotCandidate(runs, slotMs, deployedSha = null) {
  const qualified = (r) =>
    r.event === 'push' && r.conclusion === 'success' && Number.isFinite(Date.parse(r.created_at ?? ''))
  const delivered = deployedSha && runs.find((r) => qualified(r) && r.head_sha === deployedSha)
  if (delivered && Date.parse(delivered.created_at) > slotMs) {
    return { sha: delivered.head_sha, runId: delivered.id, createdMs: Date.parse(delivered.created_at) }
  }
  for (const r of runs) {
    const createdMs = Date.parse(r.created_at ?? '')
    if (r.event !== 'push' || r.conclusion !== 'success' || !Number.isFinite(createdMs) || createdMs > slotMs) continue
    // A build that landed before the slot but finished after it was not ready at the slot (CHE-10557): the newest one
    // ready by the slot is the target, so it cannot hide an older undelivered one.
    if (Date.parse(r.updated_at ?? '') > slotMs) continue
    return { sha: r.head_sha, runId: r.id, createdMs }
  }
  return null
}

// C-7.1. Facts: switch, clock, the qualified candidate (or null), the last successful D2 SHA (or null), how many D2
// runs were created since the slot, and the newest D1 run (conclusion null while it runs).
// Optional facts (all default to the pre-S2 behaviour):
//   skipReason     why the newest completed D2 run skipped (deploy-evidence skip_reason), or null;
//   d2RunActive    a D2 run is still queued or running;
//   followUpD2     a D2 run was created after the skipped run (the one dispatch after a busy run already went out);
//   confirmed      confirmedSinceSlot: a D2 run since the slot confirmed the candidate (a real deployment, delivered);
//   quiet          quietSlotProof for the slot, used only when the candidate is already deployed and nothing confirmed it;
//   runnerSeen     a cd-live-revision run exists since the slot (false points the quiet alarm at the runner);
// `candidate.createdMs` (FP-05) is when the candidate landed on cheese/main: one that landed after the slot is not due yet.
// Result: what to do, why, whether to rerun the failed D1 build, and a `diagnosis` on an alarm.
export function freshness({
  trainOn,
  nowMs,
  candidate,
  deployed,
  d2RunsSinceSlot,
  head,
  skipReason = null,
  d2RunActive = false,
  followUpD2 = false,
  confirmed = null,
  quiet = null,
  runnerSeen = true,
}) {
  if (!trainOn)
    return { action: 'none', alarm: false, rerunD1: false, reason: 'DOOP_DEPLOY_TRAIN is not on: nothing is due' }
  const rerunD1 = head?.conclusion === 'failure' && head?.attempt === 1
  const age = nowMs - lastSlot(nowMs)
  const idle = (reason) => ({ action: 'none', alarm: false, rerunD1, reason })
  const alarm = (reason, facts = {}) => ({
    action: 'alarm',
    alarm: true,
    rerunD1,
    reason,
    diagnosis: diagnose({
      d1Red: rerunD1 || head?.conclusion === 'failure',
      markerSuspended: skipReason === 'suspended',
      ...facts,
    }),
  })
  if (!candidate) return idle('no qualified candidate')
  if (deployed.state === 'unknown') {
    return alarm(`the last successful D2 SHA is unknown: ${deployed.reason}`)
  }
  const deployedSha = deployed.state === 'known' ? deployed.sha : null
  const isDeployed = candidate.sha === deployedSha
  // FP-05: a candidate that landed after the slot is due at the next slot. No alarm, no dispatch. One that D2 already
  // deployed is not "not due": its delivery is checked below like any quiet slot.
  if (!isDeployed && Number.isFinite(candidate.createdMs) && candidate.createdMs > nowMs - age) {
    return idle(`candidate ${short(candidate.sha)} merged after the slot; due at the next slot`)
  }
  if (deployed.state === 'pending') {
    // The run may be the deploy, but a queued or stuck one must not hide a missed window: the 90 min alarm still fires.
    if (age >= ALARM_AFTER) {
      const mins = Math.floor(age / MIN)
      return alarm(`${deployed.reason}, still unfinished ${mins} min after the slot (limit ${ALARM_AFTER / MIN})`)
    }
    return idle(deployed.reason)
  }
  if (isDeployed && confirmed?.delivered) {
    return idle(`candidate ${short(candidate.sha)} is deployed: ${confirmed.reason}`)
  }
  if (isDeployed) {
    // Quiet slot: nothing to deliver, but the slot is delivered only with fresh live evidence (S2 option A).
    if (quiet?.delivered) return idle(`candidate ${short(candidate.sha)} is already deployed: ${quiet.reason}`)
    if (age >= ALARM_AFTER) {
      const owner = runnerSeen ? QUIET_OWNER.otherwise : QUIET_OWNER.runnerDown
      const why = quiet?.reason ?? 'no live evidence since the slot'
      return alarm(
        `candidate ${short(candidate.sha)} is already deployed, but the slot has no fresh live evidence: ${why}; owner ${owner}`,
      )
    }
    return idle(`candidate ${short(candidate.sha)} is already deployed; waiting for live evidence`)
  }
  // A candidate whose D1 build finished after the last slot was not due at it (CHE-10557): the next slot takes it.
  if (Number.isFinite(candidate.readyMs) && candidate.readyMs > lastSlot(nowMs)) {
    return idle(`candidate ${short(candidate.sha)} was built after the last slot; the next slot takes it`)
  }
  const behind = `candidate ${short(candidate.sha)} is ahead of the last successful D2 ${short(deployedSha)}`
  const late = age >= ALARM_AFTER
  const lateText = `${behind}, ${Math.floor(age / MIN)} min after the slot (limit ${ALARM_AFTER / MIN})`
  // Suspended or unreadable: Cheese must lift it. Alarm now, dispatch never.
  if (LIFT_SKIPS.includes(skipReason)) {
    return alarm(
      `${late ? lateText : behind}; the D2 gate skipped (${skipReason}): Cheese must lift the marker, no dispatch`,
      {
        markerSuspended: skipReason === 'suspended',
      },
    )
  }
  if (age < DISPATCH_AFTER) return idle('the slot is not 45 min old yet')
  if (WAIT_SKIPS.includes(skipReason)) {
    // The skipped run is finished. Wait while another D2 run is active; once it has ended, send exactly one dispatch,
    // at any age: past 90 min the same tick also alarms, but the dispatch is not lost.
    if (d2RunActive) {
      const why = `${late ? lateText : behind}; a D2 run is still active (${skipReason} skip)`
      return late ? alarm(why) : idle(why)
    }
    if (followUpD2) {
      const why = `${late ? lateText : behind}; the one dispatch after the ${skipReason} skip already went out`
      return late ? alarm(why) : idle(why)
    }
    const why = `${late ? lateText : behind}; the ${skipReason} run has ended and the slot is undelivered`
    return late ? { ...alarm(why), action: 'dispatch' } : { action: 'dispatch', alarm: false, rerunD1, reason: why }
  }
  if (late) {
    // CHE-10498: a missed window must not wait for the next slot. With no D2 run since the slot, send the one backup
    // dispatch as well as the alarm. With a D2 run since the slot (skipped, suspended or forward-only) it is alarm only.
    if (d2RunsSinceSlot === 0) return { ...alarm(`${lateText}; no D2 run since the slot`), action: 'dispatch' }
    return alarm(lateText)
  }
  if (d2RunsSinceSlot > 0) return idle(`${behind}; a D2 run exists since the slot`)
  return { action: 'dispatch', alarm: false, rerunD1, reason: `${behind}; no D2 run since the slot` }
}

// C-7.2. `body` is what /healthz answered (null when it did not answer or was not JSON), `deployed` the last
// successful D2 SHA (known, none or unknown), `isAncestor(a, b)` whether a is an ancestor of b. Fails closed on anything
// unusable: an unknown history, and a /healthz that does not answer, even before any D2 succeeded.
export async function liveVerdict({ body, deployed, isAncestor, observedAt }) {
  if (deployed.state === 'unknown') {
    return { ok: false, reason: `the last successful D2 SHA is unknown: ${deployed.reason}` }
  }
  if (!body || body.ok !== true) return { ok: false, reason: `/healthz did not report ok: ${JSON.stringify(body)}` }
  const live = body.revision
  if (typeof live !== 'string' || !SHA40.test(live)) {
    return { ok: false, reason: `/healthz revision is not a full commit SHA: ${JSON.stringify(live)}` }
  }
  if (deployed.state === 'pending') {
    // Only the SHA comparison waits for the run; the health check above never does.
    return { ok: true, reason: `${deployed.reason}: live ${short(live)} is healthy, the comparison waits for the run` }
  }
  if (deployed.state === 'none') {
    return { ok: true, reason: `no successful D2 yet: nothing to compare live ${short(live)} with` }
  }
  const last = deployed.sha
  if (observedAt < deployed.confirmedAt) {
    return { ok: true, reason: 'healthy observation predates the last confirmed D2; waiting for a newer observation' }
  }
  if (live === last) return { ok: true, reason: `live ${short(live)} is the last successful D2` }
  if (await isAncestor(live, last)) {
    return { ok: false, reason: `live ${short(live)} is behind the last successful D2 ${short(last)}` }
  }
  if (await isAncestor(last, live)) {
    return { ok: true, reason: `live ${short(live)} is ahead of the last successful D2 ${short(last)}` }
  }
  return { ok: false, reason: `live ${short(live)} and the last successful D2 ${short(last)} have diverged` }
}

// The last successful D2 SHA, by CONFIRMATION TIME, never by run ID: runs queue independently, so an older run can
// confirm after a newer one, and a run can be rerun days later. `recorded` is the newest successful deployment
// record `{ sha, runId, confirmedAt (ms) }` (runId may be null), or null. A record alone is not the answer: a
// later confirmed deploy whose record write failed would leave it stale. So every run that could have confirmed at or
// after the record's confirmation is checked (newest created first):
//   - unfinished: `pending` while it is young (it may confirm any minute), `unknown` once it is stuck;
//   - last activity (`updated_at`, which a rerun moves) earlier than the record's confirmation: it finished before, skipped;
//   - no evidence: unknown, whatever its conclusion (a deploy can confirm and then fail before the evidence upload),
//     unless `deploySkipped(id)` proves the `deploy` job was skipped in every attempt: it never touched C00, so it is a clean skip;
//   - confirmed with a different SHA confirmed after the record: unknown (its record write failed); before it: older.
// Runs created more than 30 days (GitHub's rerun limit) before the record's confirmation cannot be active; reaching one
// ends the scan. With no record, the first confirmed evidence found takes the record's place (a later confirmation
// replaces it). With every run readable and none confirmed, and no record, "none" is proven. At most `maxScan`
// evidence reads. `listRuns(page)` gives D2 runs of any status, newest created first, an empty page at the end;
// `read(id)` gives a run's deploy-evidence, or null when it has none. `deploySkipped(id)` (optional) says whether the
// run's `deploy` job was skipped in every attempt.
export async function lastDeployed({
  recorded,
  listRuns,
  read,
  deploySkipped,
  maxScan = 100,
  nowMs = Date.now(),
  deployFinished = async () => false,
}) {
  let best =
    SHA40.test(recorded?.sha ?? '') && Number.isFinite(recorded?.confirmedAt)
      ? {
          sha: recorded.sha,
          confirmedAt: recorded.confirmedAt,
          runId: recorded.runId ?? null,
          source: 'deployment record',
        }
      : null
  const unknown = (reason) => ({ state: 'unknown', reason })
  const answer = () =>
    best
      ? {
          state: 'known',
          sha: best.sha,
          source: best.source,
          confirmedAt: best.confirmedAt,
        }
      : { state: 'none' }
  const when = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  let reads = 0
  for (let page = 1; ; page++) {
    const runs = await listRuns(page)
    if (runs.length === 0) return answer()
    for (const run of runs) {
      if (best && run.id === best.runId) continue
      const created = Date.parse(run.created_at)
      const updated = Date.parse(run.updated_at)
      if (best && created < best.confirmedAt - RERUN_WINDOW) return answer()
      if (run.status && run.status !== 'completed' && !(await deployFinished(run))) {
        if (nowMs - created > STUCK_AFTER) {
          return unknown(
            `D2 run ${run.id} has been ${run.status} for over ${STUCK_AFTER / MIN / 60} h: it could confirm a deploy at any time`,
          )
        }
        return { state: 'pending', reason: `D2 run ${run.id} is ${run.status}: it may confirm a deploy` }
      }
      if (best && updated < best.confirmedAt - SKEW) continue
      if (reads++ >= maxScan) {
        const what = best ? `the record of ${short(best.sha)} is not reached` : 'no deployment record'
        return unknown(`${what}, and the newest ${maxScan} runs were read without proof`)
      }
      const evidence = await read(run.id)
      if (evidence === null || evidence === undefined) {
        // A run whose deploy job never ran touched nothing, so the missing evidence is not a gap (CHE-9479). Any other
        // run without evidence is unproven, whatever its conclusion: a deploy can confirm and then fail (or be
        // cancelled) before the evidence upload.
        if (deploySkipped && (await deploySkipped(run.id))) continue
        return unknown(
          `D2 run ${run.id} (${run.conclusion ?? 'unfinished'}) has no evidence: it could have confirmed a deploy after the last record`,
        )
      }
      if (evidence.outcome !== 'confirmed') continue
      const confirmedAt = Date.parse(evidence.times?.confirmed?.utc ?? '')
      if (!SHA40.test(evidence.candidate_sha ?? '') || !Number.isFinite(confirmedAt)) {
        return unknown(
          `D2 run ${run.id} is confirmed but its evidence has no usable candidate SHA or confirmation time`,
        )
      }
      if (!best) {
        best = { sha: evidence.candidate_sha, confirmedAt, runId: run.id, source: `evidence of D2 run ${run.id}` }
      } else if (evidence.candidate_sha === best.sha) {
        best.confirmedAt = Math.max(best.confirmedAt, confirmedAt)
      } else if (confirmedAt > best.confirmedAt) {
        if (best.source === 'deployment record') {
          return unknown(
            `D2 run ${run.id} confirmed ${short(evidence.candidate_sha)} at ${when(confirmedAt)}, after the newest record ` +
              `(${short(best.sha)}, ${when(best.confirmedAt)}), but there is no deployment record of it: its record write failed`,
          )
        }
        best = { sha: evidence.candidate_sha, confirmedAt, runId: run.id, source: `evidence of D2 run ${run.id}` }
      }
    }
  }
}

// What D2 records durably after a confirmed deploy: a GitHub deployment of the candidate SHA. Null for anything else.
export function deploymentRecord(evidence) {
  if (evidence?.outcome !== 'confirmed' || !SHA40.test(evidence.candidate_sha ?? '')) return null
  const confirmedAt = Date.parse(evidence.times?.confirmed?.utc ?? '')
  return {
    ref: evidence.candidate_sha,
    environment: RECORD_ENV,
    confirmedAt: Number.isFinite(confirmedAt) ? new Date(confirmedAt).toISOString().replace(/\.\d{3}Z$/, 'Z') : null,
  }
}

// ---------------------------------------------------------------------------------------------
// CLI: node scripts/cd-watch.mjs freshness | live | record <deploy-evidence.json> | record-live <live-evidence.json>. Inputs come from env. Any error fails the run.
// RC-147: gh's answer is read whole, and Node's spawnSync default buffer is 1 MiB. One page of 100 D2 runs is about
// 1.06 MB, so gh was killed (ENOBUFS) with no stderr and the run failed with an empty reason. The buffer is now an
// explicit bound, the D2 history list asks gh for only the fields the scans read, and a failure names the limit, exit
// code or signal that ended gh, with its stderr redacted and cut to its tail.
export const GH_MAX_BUFFER = 64 * 1024 * 1024
const STDERR_TAIL = 600
// What a D2 history scan reads of a run (lastDeployed): projected by gh, so a page stays a few KB.
const RUN_FIELDS =
  '{workflow_runs: [.workflow_runs[] | {id, status, conclusion, created_at, updated_at, head_branch, run_attempt}]}'
export const redact = (text) =>
  String(text ?? '')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '[redacted]')
    .replace(/(authorization:\s*(?:bearer|token|basic)\s+)\S+/gi, '$1[redacted]')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[redacted]@')
// Why a gh call failed, for the run log: the command (without its --jq program), what ended it, and its stderr.
export function ghFailure(args, r, maxBuffer = GH_MAX_BUFFER) {
  const shown = args.filter((a, i) => a !== '--jq' && args[i - 1] !== '--jq').join(' ')
  const why =
    r.error?.code === 'ENOBUFS'
      ? `output over the ${maxBuffer} byte limit`
      : r.error
        ? `could not run (${r.error.code ?? r.error.message})`
        : r.signal
          ? `killed by ${r.signal}`
          : `exit ${r.status}`
  const stderr = redact(r.stderr).trim()
  const tail = stderr.length > STDERR_TAIL ? `…${stderr.slice(-STDERR_TAIL)}` : stderr
  return `gh ${redact(shown)} failed: ${why}; ${tail ? `stderr: ${tail}` : 'no stderr'}`
}
const runGh = (args, input) =>
  spawnSync('gh', args, { encoding: 'utf8', env: process.env, input, maxBuffer: GH_MAX_BUFFER })
const gh = (args, input) => {
  const r = runGh(args, input)
  if (r.error || r.status !== 0) throw Object.assign(new Error(ghFailure(args, r)), { r })
  return r.stdout
}
const api = (repo, route, extra = []) => JSON.parse(gh(['api', `repos/${repo}/${route}`, ...extra]))

// deploy-evidence.json of one D2 run, or null when the run has no such artifact.
function evidenceOf(repo, id, name = 'deploy-evidence') {
  const dir = mkdtempSync(path.join(tmpdir(), 'cd-watch-'))
  try {
    const args = ['run', 'download', String(id), '--repo', repo, '--name', name, '--dir', dir]
    const r = runGh(args)
    if (r.error || r.status !== 0) {
      if (!r.error && r.status !== null && /no artifact|not found|expired|no valid artifacts/i.test(r.stderr))
        return null
      throw new Error(ghFailure(args, r))
    }
    return JSON.parse(readFileSync(path.join(dir, `${name}.json`), 'utf8'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function liveObservationError(observation, now) {
  if (!observation || observation.schema !== 1) return 'no C00 observation'
  const observedAt = Date.parse(observation.observed_at)
  if (!(now >= observedAt && now - observedAt <= MAX_LIVE_AGE)) return 'C00 observation is stale or has an invalid time'
  return null
}

function newestLiveObservation(repo, branch, now) {
  const since = new Date(now - MAX_LIVE_AGE).toISOString()
  const runs = api(
    repo,
    `actions/workflows/cd-deploy.yml/runs?branch=${assertBranch(branch)}&created=>=${since}&per_page=100`,
  )
  if (runs.total_count > runs.workflow_runs.length) throw new Error('C00 observation run list exceeds one page')
  let newest = null
  for (const run of runs.workflow_runs) {
    const candidate = evidenceOf(repo, run.id, 'c00-live-observation')
    if (candidate === null) continue
    if (candidate.run_id !== run.id || !Number.isFinite(Date.parse(candidate.observed_at))) {
      throw new Error(`invalid C00 observation from D2 run ${run.id}`)
    }
    if (newest === null || Date.parse(candidate.observed_at) > Date.parse(newest.observed_at)) newest = candidate
  }
  return newest
}

// True when the run has `deploy` jobs and EVERY attempt's `deploy` job was skipped. A deploy may confirm in one attempt,
// lose its evidence and record, and a full rerun may then skip `deploy`: the newest attempt alone would hide that
// confirmation. So the jobs of all attempts are read (`filter=all`); a missing or non-skipped `deploy` job is no proof.
export function deployJobsAllSkipped(jobs) {
  const deploys = (jobs ?? []).filter((j) => j.name === 'deploy')
  return deploys.length > 0 && deploys.every((j) => j.conclusion === 'skipped')
}

// live-evidence.json of one cd-live-revision run, or null when it has none.
function liveEvidenceOf(repo, id) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cd-watch-live-'))
  try {
    const args = ['run', 'download', String(id), '--repo', repo, '--name', 'live-evidence', '--dir', dir]
    const r = runGh(args)
    if (r.error || r.status !== 0) {
      if (!r.error && r.status !== null && /no artifact|not found|expired|no valid artifacts/i.test(r.stderr))
        return null
      throw new Error(ghFailure(args, r))
    }
    return JSON.parse(readFileSync(path.join(dir, 'live-evidence.json'), 'utf8'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const runJobs = (repo, id) => api(repo, `actions/runs/${id}/jobs?per_page=100&filter=all`).jobs
const d2Runs = (repo, page) =>
  api(repo, `actions/workflows/cd-deploy.yml/runs?per_page=100&page=${page}`, ['--jq', RUN_FIELDS]).workflow_runs
const liveRunJobs = (repo, id) =>
  api(repo, `actions/runs/${id}/jobs?per_page=100&filter=all`, ['--paginate', '--slurp']).flatMap((page) => page.jobs)
const deployJobSkipped = (repo, id) => deployJobsAllSkipped(runJobs(repo, id))

// The newest deployment record whose newest status is success, from the newest 30 records, as `{ sha, runId,
// confirmedAt }` (both from the description `... (D2 run <id>, confirmed <UTC time>)`; null when absent); or null.
function recordedSha(repo, environment = RECORD_ENV) {
  const found = api(repo, `deployments?environment=${environment}&per_page=30`)
  for (const d of found) {
    const [status] = api(repo, `deployments/${d.id}/statuses?per_page=1`)
    if (status?.state === 'success') {
      const runId = Number(/D2 run (\d+)/.exec(d.description ?? '')?.[1])
      const confirmedAt = Date.parse(/confirmed (\d{4}-\d\d-\d\dT[\d:]+Z)/.exec(d.description ?? '')?.[1] ?? '')
      return { sha: d.sha, runId: Number.isInteger(runId) ? runId : null, confirmedAt }
    }
  }
  return null
}

const deployedSha = (repo) =>
  lastDeployed({
    recorded: recordedSha(repo),
    listRuns: async (page) => d2Runs(repo, page),
    read: async (id) => evidenceOf(repo, id),
    deploySkipped: async (id) => deployJobSkipped(repo, id),
    deployFinished: async (run) => {
      if (run.status !== 'in_progress' || !Number.isSafeInteger(run.run_attempt)) return false
      const result = api(repo, `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)
      return result.total_count <= result.jobs?.length && onlyLiveObservationPending(result.jobs)
    },
  })

// The picked candidate with the time its D1 run was created (FP-05), or null.
function withCreated(hit, runs) {
  const run = hit && runs.find((r) => r.id === hit.runId)
  return hit && { ...hit, createdMs: Date.parse(run?.created_at ?? '') }
}

// `gh api -X POST` arguments: a string field goes with -f, a boolean with -F so that GitHub gets a JSON boolean.
export function ghPostArgs(repo, route, fields) {
  return [
    'api',
    '-X',
    'POST',
    `repos/${repo}/${route}`,
    ...Object.entries(fields).flatMap(([k, v]) => [typeof v === 'string' ? '-f' : '-F', `${k}=${v}`]),
  ]
}

// `gh api -X POST` with a JSON body on stdin: -f/-F cannot send an empty array.
export const ghPostJsonArgs = (repo, route) => ['api', '-X', 'POST', `repos/${repo}/${route}`, '--input', '-']

// One successful deployment of `ref`. required_contexts: [] (CHE-10262): what C00 serves is a fact. Without it GitHub
// answers 409 "Commit status checks failed" when any check-run of the commit is red, and the record is lost.
function postDeployment({ repo, gh, ref, environment, description }) {
  const body = {
    ref,
    environment,
    description,
    auto_merge: false,
    production_environment: true,
    required_contexts: [],
  }
  const created = JSON.parse(gh(ghPostJsonArgs(repo, 'deployments'), JSON.stringify(body)))
  gh(ghPostArgs(repo, `deployments/${created.id}/statuses`, { state: 'success', environment }))
}

// D2's evidence job: record a confirmed deploy as a successful deployment of the candidate SHA, then read it back.
// Throws when GitHub refuses a write or the record is not what was written, which turns the D2 run red.
export function recordDeployment({ repo, evidence, runId, gh, recordedSha }) {
  const payload = deploymentRecord(evidence)
  if (!payload) return 'cd-watch record: this run did not confirm a deploy; nothing to record'
  // The watchers order deploys by confirmation time: a record without it would be unusable, so the run goes red.
  if (!payload.confirmedAt) throw new Error('the confirmed evidence has no confirmation time; cannot record the deploy')
  postDeployment({
    repo,
    gh,
    ref: payload.ref,
    environment: payload.environment,
    description: `doop deploy train: confirmed on C00 (D2 run ${runId}, confirmed ${payload.confirmedAt})`,
  })
  if (recordedSha()?.sha !== payload.ref) {
    throw new Error(`the deployment record of ${short(payload.ref)} did not read back`)
  }
  return `cd-watch record: recorded ${short(payload.ref)} as a ${payload.environment} deployment`
}

async function cli(argv, env) {
  const [command] = argv
  const repo = env.REPO ?? env.GITHUB_REPOSITORY
  const trainOn = env.DOOP_DEPLOY_TRAIN === 'on'
  const alarms = alarmSwitch(env.DOOP_CD_WATCH_ALARM)
  const states = [
    `trigger: ${env.GITHUB_EVENT_NAME ?? 'local'}`,
    `train: ${trainOn ? 'on' : 'off'} (DOOP_DEPLOY_TRAIN)`,
    `alarm: ${alarms.state}`,
  ]
  if (command === 'record') {
    const evidence = JSON.parse(readFileSync(argv[1], 'utf8'))
    const runId = env.GITHUB_RUN_ID
    return console.log(recordDeployment({ repo, evidence, runId, gh, recordedSha: () => recordedSha(repo) }))
  }
  if (command === 'freshness') {
    summarize(env, states, 'CD freshness watch')
    // First, before the train switch: a watcher that cannot name its branch is a broken caller, not an idle one.
    const branch = assertBranch(env.DOOP_DEPLOY_BRANCH)
    const nowMs = Date.now()
    if (!trainOn) {
      console.log(`cd-watch freshness: ${freshness({ trainOn, nowMs }).reason}`)
      summarize(env, ['result: none: nothing is due'])
      return
    }
    const d1 = (q) => api(repo, d1RunsPath(branch, q)).workflow_runs
    const slotMs = lastSlot(nowMs)
    const d1Success = d1('status=success&')
    const newest = d1('')[0]
    const sinceIso = new Date(slotMs).toISOString().replace(/\.\d{3}Z$/, 'Z')
    const evidences = new Map()
    const evidenceFor = async (id) => {
      if (!evidences.has(id)) evidences.set(id, await evidenceOf(repo, id))
      return evidences.get(id)
    }
    const listed = api(repo, `actions/workflows/cd-deploy.yml/runs?created=>=${sinceIso}&per_page=50`)
    const d2 = slotRuns(listed, await turnedDown(listed.workflow_runs, evidenceFor))
    const deployed = await deployedSha(repo)
    // FP-05: the slot's candidate is the newest one on cheese/main at the slot. With none (a first slot), the newest one
    // stands, and freshness reads it as merged after the slot.
    const slotPick =
      slotCandidate(d1Success, slotMs, deployed.state === 'known' ? deployed.sha : null) ??
      withCreated(pickCandidate(d1Success), d1Success)
    // CHE-10557: when the candidate's D1 build finished (`updated_at`); a build after the slot was not due at it.
    const candidate = slotPick && {
      ...slotPick,
      readyMs: Date.parse(d1Success.find((r) => r.id === slotPick.runId)?.updated_at ?? ''),
    }
    // The newest finished D2 run since the slot is the one that skipped (or deployed); its evidence says why.
    const skipped = d2.workflow_runs.find((r) => r.status === 'completed')
    const skipReason = skipped ? ((await evidenceFor(skipped.id))?.skip_reason ?? null) : null
    // The slot's own D2 run is the first one created since the slot (the list is newest first).
    const slotRun = [...d2.workflow_runs].reverse().find((r) => r.status === 'completed')
    const slotSkip =
      slotRun && slotRun.id === skipped?.id
        ? skipReason
        : slotRun
          ? ((await evidenceFor(slotRun.id))?.skip_reason ?? null)
          : null
    // Candidate already deployed: either a D2 run since the slot confirmed it (delivered), or this is a quiet slot.
    const isDeployed = Boolean(candidate) && deployed.state === 'known' && candidate.sha === deployed.sha
    let confirmed = null
    if (isDeployed) {
      const confirms = []
      for (const r of d2.workflow_runs.filter((r) => r.status === 'completed')) confirms.push(await evidenceFor(r.id))
      confirmed = confirmedSinceSlot({ evidences: confirms, slotMs, sha: candidate.sha })
    }
    // Quiet slot: the live check's evidence since the slot is the only proof.
    let quiet = null
    let runnerSeen = true
    if (isDeployed && !confirmed.delivered) {
      const live = api(repo, `actions/workflows/cd-live-revision.yml/runs?created=>=${sinceIso}&per_page=10`)
      runnerSeen = live.workflow_runs.length > 0
      quiet = { delivered: false, reason: 'no live evidence since the slot' }
      for (const run of live.workflow_runs) {
        const proof = quietSlotProof({
          evidence: await liveEvidenceOf(repo, run.id),
          slotMs,
          sha: candidate.sha,
          run: { id: run.id, attempt: run.run_attempt },
          slotSkip,
        })
        quiet = proof
        if (proof.delivered) break
      }
    }
    const out = freshness({
      trainOn,
      nowMs,
      candidate,
      deployed,
      d2RunsSinceSlot: d2.total_count,
      head: newest && { conclusion: newest.conclusion, attempt: newest.run_attempt },
      skipReason,
      d2RunActive: d2.workflow_runs.some((r) => r.status !== 'completed'),
      followUpD2: Boolean(skipped) && d2.workflow_runs[0]?.id !== skipped.id,
      confirmed,
      quiet,
      runnerSeen,
    })
    if (out.diagnosis) console.log(`diagnosis: ${JSON.stringify(out.diagnosis)}`)
    console.log(`cd-watch freshness: ${out.action}: ${out.reason}`)
    summarize(env, [`result: ${out.action}: ${out.reason}`])
    if (out.rerunD1) {
      console.log(`rerunning the failed D1 run ${newest.id} once`)
      noted(env, 'D1 rerun', () => gh(['run', 'rerun', String(newest.id), '--repo', repo, '--failed']))
    }
    if (out.action === 'dispatch') {
      noted(env, 'backup dispatch', () => gh(dispatchArgs(repo, branch)))
      console.log('sent one schedule_backup dispatch of cd-deploy.yml')
    }
    // An unreadable history is a broken watcher, not an overdue deploy: it fails whatever the switch says.
    const loud = alarms.on || deployed.state === 'unknown'
    summarize(env, [
      `backup dispatch: ${out.action === 'dispatch' ? 'sent' : 'none'}`,
      ...(out.alarm ? [`alarm raised: ${loud ? 'the run fails' : 'warning only, the run stays green'}`] : []),
    ])
    if (out.alarm) {
      console.log(`::${loud ? 'error' : 'warning'}::D2 is overdue: ${out.reason}`)
      if (loud) process.exitCode = 1
    }
    return
  }
  if (command === 'record-live') {
    if (env.CD_RECORD_LIVE !== 'true') return
    const observation = JSON.parse(readFileSync(argv[1], 'utf8'))
    return console.log(
      await recordLive({
        observation,
        runId: env.GITHUB_RUN_ID,
        runAttempt: env.GITHUB_RUN_ATTEMPT,
        now: Date.now(),
        isOnMain: (sha) => gitIsAncestor(sha, 'refs/remotes/origin/cheese/main'),
        current: () => recordedSha(repo, 'live')?.sha,
        listRuns: (page) => d2Runs(repo, page),
        listJobs: (id) => liveRunJobs(repo, id),
        readEvidence: (id) => evidenceOf(repo, id),
        post: (ref, description) => postDeployment({ repo, gh, ref, environment: 'live', description }),
      }),
    )
  }
  if (command === 'observe-live') {
    let body = null
    try {
      const response = await fetch(`https://${c00Host(env)}/healthz`, { signal: AbortSignal.timeout(15_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      body = await response.json()
    } catch (err) {
      console.log(`/healthz could not be read: ${err.message}`)
    }
    const observation = liveEvidence({
      body,
      observedMs: Date.now(),
      runId: env.GITHUB_RUN_ID,
      runAttempt: env.GITHUB_RUN_ATTEMPT,
    })
    writeFileSync('c00-live-observation.json', JSON.stringify(observation))
    console.log(`C00 observation: ok=${observation.ok} revision=${observation.revision}`)
    return
  }
  if (command === 'live') {
    summarize(env, states, 'CD live revision')
    const observation = newestLiveObservation(repo, env.DOOP_DEPLOY_BRANCH, Date.now())
    const invalid = liveObservationError(observation, Date.now())
    if (env.LIVE_EVIDENCE_OUT) {
      // Preserve when C00 actually served the revision; record-live binds the verdict to this watcher attempt.
      const evidence = {
        schema: 1,
        revision: observation?.revision ?? null,
        ok: !invalid && observation.ok === true,
        observed_at: observation?.observed_at ?? null,
        run_id: Number(env.GITHUB_RUN_ID),
        run_attempt: Number(env.GITHUB_RUN_ATTEMPT),
      }
      writeFileSync(env.LIVE_EVIDENCE_OUT, `${JSON.stringify(evidence, null, 2)}\n`)
    }
    if (invalid) throw new Error(invalid)
    console.log(`D2 run ${observation.run_id} observed C00: ok=${observation.ok} revision=${observation.revision}`)
    const deployed = trainOn ? await deployedSha(repo) : { state: 'none' }
    const out = await liveVerdict({
      body: observation,
      deployed,
      isAncestor: gitIsAncestor,
      observedAt: Date.parse(observation.observed_at),
    })
    console.log(`cd-watch live: ${out.ok ? 'ok' : 'fail'}: ${out.reason}`)
    const loud = alarms.on || deployed.state === 'unknown'
    summarize(env, [
      `result: ${out.ok ? 'ok' : 'fail'}: ${out.reason}`,
      ...(out.ok ? [] : [`alarm raised: ${loud ? 'the run fails' : 'warning only, the run stays green'}`]),
    ])
    if (!out.ok) {
      console.log(`::${loud ? 'error' : 'warning'}::C00 live revision check failed: ${out.reason}`)
      if (loud) process.exitCode = 1
    }
    return
  }
  throw new Error(`unknown command '${command}'`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  cli(process.argv.slice(2), process.env).catch((err) => {
    console.log(`::error::cd-watch failed: ${err.message}`)
    // RC-148: the summary already holds the states (written before any I/O); this is why the run stopped.
    try {
      summarize(process.env, [`result: error: ${err.message}`])
    } catch {
      // A summary that cannot be written must not hide the failure above.
    }
    process.exit(1)
  })
}
