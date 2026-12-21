// The audited lift (CHE-5551, train S3b, plan CHE-5474 C-10.6 and C-10.7; approval moved to GitHub by RC-273): the only
// way from `suspended:*` or `armed:*` back to `clear:*`. Cheese approves it with one native Approve click. The jobs of
// `cd-deploy.yml` (mode lift) run in order: `lift-request` admits the dispatcher before anything waits, `lift-marker`
// captures the marker on C00 and shows it in the run summary, `lift-admit` waits in the GitHub environment doop-lift
// (Cheese is its required reviewer) and `approve` reads the approval back, and `lift` runs on the C00 runner under the
// host lock and refuses unless the marker that stands is exactly the captured one (the value the approval was given
// for) and C00 is quiescent and healthy. Nothing is parsed from free text, and no Multica server takes part.
//
//   admit    the dispatcher (and the login that triggered the run) is in the allowlist
//   capture  (C00, read only) the standing armed or suspended marker goes to $GITHUB_OUTPUT as `marker`
//   approve  (hosted) this run's approvals hold an approval of doop-lift by the configured approver and no rejection;
//            the approver's login goes to $GITHUB_OUTPUT as `approver`. The protection rule already holds the job until
//            it is approved; reading the approval back makes a missing or loosened rule a refusal, never a pass.
//   lift     (C00) decide on the marker (equal to the captured one) and the C00 facts; read the marker again right
//            before the write; write `clear:<nonce>:<lift run id>`, read it back; record the evidence
//
// The approval read is `GET {api}/repos/{repo}/actions/runs/{run id}/approvals` with the workflow token (actions: read):
// a list of { state, comment, environments[{ name }], user { login } }. A missing or malformed field is a refusal.
// A refusal leaves the marker unchanged. The evidence (`lift-evidence.json`, the run summary) is written for a
// refusal too: outcome `lifted`, `refused` (nothing written) or `failed` (a write that could not be read back; the
// marker must be checked by hand).
//
// CLI: node scripts/deploy-lift.mjs admit | capture | approve | lift
// Env (admit):   ACTOR, TRIGGER, DISPATCHERS
// Env (capture): C00_MARKER_FILE or C00_STATE_DIR
// Env (approve): REPO, RUN_ID, APPROVER, APPROVALS_TOKEN (read only), GITHUB_API_URL
// Env (lift):    C00_MARKER_FILE or C00_STATE_DIR (the host marker file, CHE-9877; no GitHub token), REPO, RUN_ID,
//                LIFTER, APPROVER (the login `approve` read back), EXPECTED_MARKER (the value `capture` handed on),
//                HEALTHZ_URL, and the C00 facts c00.sh lift proved under the lock: LIFT_QUIESCENT (true), LIFT_DIGEST,
//                LIFT_REVISION, LIFT_CONTAINER_HEALTH.
import { appendFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { fileStore, kindOf, lift as writeLift, markerFile, readMarker } from './deploy-marker.mjs'

const ENVIRONMENT = 'doop-lift'
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/
const DIGEST = /^sha256:[0-9a-f]{64}$/
const SHA40 = /^[0-9a-f]{40}$/
const READ_MS = 15_000

class Refusal extends Error {}
const refuse = (why) => new Refusal(why)

export const parseList = (text) =>
  String(text ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)

/** Both the actor and the login that triggered this attempt must be allowlisted (a rerun keeps the original actor). */
export function admitDispatcher({ actor, triggering, allowed }) {
  const list = parseList(allowed).map((x) => x.toLowerCase())
  for (const login of [actor, triggering]) {
    if (!login || !list.includes(String(login).toLowerCase()))
      throw new Error(`refused: dispatcher '${login ?? ''}' is not in DOOP_LIFT_DISPATCHERS`)
  }
}

const pad = (n) => String(n).padStart(2, '0')
/** `YYYY-MM-DD HH:MM:SS ICT` (UTC+7, no daylight saving). */
export function ictTime(date) {
  const d = new Date(date.getTime() + 7 * 3600_000)
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ICT`
  )
}

/** This run's approvals, as the GitHub API answers them. Refuses (throws) when they cannot be read; no token in any error. */
export async function readApprovals({ fetchImpl = fetch, api, repo, runId, token }) {
  if (!/^https?:\/\/[^\s/]+/.test(api ?? '')) throw refuse('unreadable approvals: the GitHub API URL is not http(s)')
  if (!REPO.test(repo ?? '')) throw refuse('unreadable approvals: the repo is not owner/name')
  if (!/^\d+$/.test(String(runId ?? ''))) throw refuse('unreadable approvals: the run id is not a number')
  if (!token) throw refuse('unreadable approvals: no read token')
  let res
  try {
    res = await fetchImpl(`${api.replace(/\/+$/, '')}/repos/${repo}/actions/runs/${runId}/approvals`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(READ_MS),
    })
  } catch (err) {
    throw refuse(`unreadable approvals: the GitHub API did not answer (${String(err?.message ?? err).split('\n')[0]})`)
  }
  if (res.status === 404) throw refuse('no such run (404)')
  if (!res.ok) throw refuse(`unreadable approvals: the GitHub API answered ${res.status}`)
  let body
  try {
    body = JSON.parse(await res.text())
  } catch {
    throw refuse('unreadable approvals: the answer is not JSON')
  }
  if (!Array.isArray(body)) throw refuse('unreadable approvals: not a list')
  return body
}

const str = (v) => typeof v === 'string' && v !== ''
const login = (a) => (str(a?.user?.login) ? a.user.login : '')
/** The approvals list entries that are about the doop-lift environment. */
const forLift = (approvals) =>
  approvals.filter((a) => Array.isArray(a?.environments) && a.environments.some((e) => e?.name === ENVIRONMENT))
/** The approver's approval of doop-lift, or undefined. */
const approvalBy = (approvals, approver) =>
  forLift(approvals).find((a) => a.state === 'approved' && login(a).toLowerCase() === approver.toLowerCase())

/** Why these approvals do not admit the lift, or null when the approver approved doop-lift. Pure: no I/O. */
export function approvalRefusal(approvals, approver) {
  if (!Array.isArray(approvals)) return 'unreadable approvals'
  if (!str(approver)) return 'no approver is configured (DOOP_LIFT_APPROVER)'
  const lifts = forLift(approvals)
  const rejected = lifts.find((a) => a.state === 'rejected')
  if (rejected) return `the ${ENVIRONMENT} approval was rejected by '${login(rejected)}'`
  if (approvalBy(approvals, approver)) return null
  const other = lifts.find((a) => a.state === 'approved' && login(a))
  return other
    ? `approved by '${login(other)}', who is not the configured approver '${approver}'`
    : `no approval of environment ${ENVIRONMENT} on this run (does it require a reviewer?)`
}

/** Read this run's approvals back and judge them. Never throws: `{ approver, comment }` or `{ reason }`. */
export async function approve(o) {
  try {
    const approvals = await readApprovals(o)
    const why = approvalRefusal(approvals, o.approver)
    if (why) return { reason: why }
    const a = approvalBy(approvals, o.approver)
    return { approver: login(a), comment: str(a.comment) ? a.comment : '' }
  } catch (err) {
    return {
      reason: err instanceof Refusal ? err.message : `unexpected: ${String(err?.message ?? err).split('\n')[0]}`,
    }
  }
}

/** The marker that stands, as something a lift may replace; refuses for absent, unreadable, clear or unknown. */
async function standingMarker(store) {
  let marker
  try {
    marker = await readMarker(store)
  } catch (err) {
    throw refuse(`the marker cannot be read (${String(err?.message ?? err).split('\n')[0]})`)
  }
  if (marker === null) throw refuse('the marker is absent; there is nothing to lift')
  const kind = kindOf(marker)
  if (kind === 'clear') throw refuse('the marker is already clear; there is nothing to lift')
  if (kind === null) throw refuse('the marker is not a marker value; it is not lifted')
  return marker
}

/**
 * lift-marker, before the approval wait: the marker the approver is shown and approves. Never throws:
 * `{ marker }` (armed or suspended, as it stands) or `{ reason }`. Writes nothing.
 */
export async function captureMarker({ store }) {
  try {
    return { marker: await standingMarker(store) }
  } catch (err) {
    return {
      reason: err instanceof Refusal ? err.message : `unexpected: ${String(err?.message ?? err).split('\n')[0]}`,
    }
  }
}

const liftable = (m) => typeof m === 'string' && (kindOf(m) === 'armed' || kindOf(m) === 'suspended')

async function checkHealth({ fetchImpl, healthzUrl, containerHealth }) {
  if (containerHealth !== 'healthy') throw refuse(`C00 health: the container is ${containerHealth || 'unknown'}`)
  let res
  try {
    res = await fetchImpl(healthzUrl, { redirect: 'manual', signal: AbortSignal.timeout(READ_MS) })
  } catch (err) {
    throw refuse(`C00 health: ${healthzUrl} did not answer (${String(err?.message ?? err).split('\n')[0]})`)
  }
  if (res.status !== 200) throw refuse(`C00 health: ${healthzUrl} answered ${res.status}, not 200`)
  return { status: 200, url: healthzUrl }
}

/**
 * Run the lift. Always returns the evidence; `outcome` is `lifted`, `refused` (nothing was written) or `failed`.
 * The caller holds the C00 lock; `facts` are what it proved under that lock.
 */
export async function lift(o) {
  const clock = o.now ?? (() => new Date())
  const started = clock()
  const ev = {
    outcome: 'refused',
    reason: '',
    lifter: o.lifter ?? '',
    approver: o.approver ?? '',
    approval_environment: ENVIRONMENT,
    lift_run_id: String(o.runId ?? ''),
    repo: o.repo ?? '',
    marker_approved: o.expected ?? null,
    marker_before: null,
    marker_after: null,
    health: null,
    quiescence: o.facts?.quiescent === true ? 'proven' : 'not proven',
    digest: o.facts?.digest ?? '',
    revision: o.facts?.revision ?? '',
    started_ict: ictTime(started),
    finished_ict: '',
  }
  try {
    if (!/^\d+$/.test(ev.lift_run_id)) throw refuse('the lift run id is not a number')
    if (!str(ev.lifter)) throw refuse('no lifter login')

    // 1. Decide on the approval lift-admit read back, the marker it was given for, and C00. The approval binds to
    //    the exact marker lift-marker captured before the wait; any other value (even one an older run wrote) was
    //    never approved and needs a new lift.
    if (!LOGIN.test(ev.approver)) throw refuse('no approval read back by lift-admit (APPROVER)')
    if (!liftable(o.expected)) throw refuse('no captured marker handed on by lift-marker (EXPECTED_MARKER)')
    const marker = await standingMarker(o.store)
    ev.marker_before = marker
    if (marker !== o.expected)
      throw refuse('the marker is not the marker that was approved (it changed after lift-marker); dispatch a new lift')
    if (o.facts?.quiescent !== true) throw refuse('migration quiescence is not proven (C-8.8)')
    if (!DIGEST.test(o.facts?.digest ?? '')) throw refuse('no readable running digest')
    if (!SHA40.test(o.facts?.revision ?? '')) throw refuse('no readable revision label')
    ev.health = await checkHealth({
      fetchImpl: o.fetchImpl,
      healthzUrl: o.healthzUrl,
      containerHealth: o.facts.containerHealth,
    })

    // 2. Immediately before the write: the marker again, still the one approved.
    if ((await standingMarker(o.store)) !== marker)
      throw refuse('changed during the lift: the marker is no longer the one that was judged')

    // 3. writeMarker reads the marker once more, writes, and reads it back.
    try {
      ev.marker_after = await writeLift({ store: o.store, runId: ev.lift_run_id, expected: marker })
    } catch (err) {
      const msg = String(err?.message ?? err)
      if (/nothing was written/.test(msg)) throw refuse(`the marker changed during the lift: ${msg}`)
      ev.outcome = 'failed'
      ev.reason = `the marker write failed: ${msg}; check the deploy marker file on C00 by hand`
      return finish(ev, clock)
    }
    ev.outcome = 'lifted'
    ev.reason = ''
  } catch (err) {
    if (!(err instanceof Refusal)) ev.reason = `refused (unexpected): ${String(err?.message ?? err).split('\n')[0]}`
    else ev.reason = err.message
    ev.outcome = 'refused'
  }
  return finish(ev, clock)
}

const finish = (ev, clock) => ({ ...ev, finished_ict: ictTime(clock()) })

function summary(ev) {
  const rows = [
    ['Outcome', ev.outcome === 'lifted' ? 'lifted (marker is clear)' : `${ev.outcome}: ${ev.reason}`],
    ['Lifter', ev.lifter],
    ['Approver', ev.approver],
    ['Approval', `environment ${ev.approval_environment}`],
    ['Lift run', ev.lift_run_id],
    ['Marker approved', `\`${ev.marker_approved ?? ''}\``],
    ['Marker before', `\`${ev.marker_before ?? ''}\``],
    ['Marker after', `\`${ev.marker_after ?? ''}\``],
    ['Health', ev.health ? `${ev.health.status} from ${ev.health.url}` : 'not checked'],
    ['Migration quiescence', ev.quiescence],
    ['Running digest', ev.digest],
    ['Revision label', ev.revision],
    ['Started', ev.started_ict],
    ['Finished', ev.finished_ict],
  ]
  return `## Deploy lift\n\n| | |\n| --- | --- |\n${rows.map(([k, v]) => `| ${k} | ${String(v).replace(/\|/g, '\\|')} |`).join('\n')}\n`
}

function record(ev, env) {
  writeFileSync('lift-evidence.json', `${JSON.stringify(ev, null, 2)}\n`)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary(ev))
  console.log(`deploy lift: ${ev.outcome}${ev.reason ? ` (${ev.reason})` : ''}`)
}

// ---------------------------------------------------------------------------------------------
async function cli(argv, env) {
  const [command] = argv
  if (command === 'admit') {
    admitDispatcher({ actor: env.ACTOR, triggering: env.TRIGGER, allowed: env.DISPATCHERS })
    console.log(`deploy lift: dispatcher ${env.ACTOR} admitted`)
    return 0
  }
  if (command === 'approve') {
    const r = await approve({
      fetchImpl: fetch,
      api: env.GITHUB_API_URL || 'https://api.github.com',
      repo: env.REPO,
      runId: env.RUN_ID,
      token: env.APPROVALS_TOKEN,
      approver: env.APPROVER,
    })
    if (r.reason) {
      console.error(`deploy lift: refused: ${r.reason}`)
      if (env.GITHUB_STEP_SUMMARY)
        appendFileSync(env.GITHUB_STEP_SUMMARY, `## Deploy lift approval\n\nrefused: ${r.reason}\n`)
      return 1
    }
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `approver=${r.approver}\n`)
    if (env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `## Deploy lift approval\n\napproved in ${ENVIRONMENT} by ${r.approver}\n`,
      )
    console.log(`deploy lift: approved in ${ENVIRONMENT} by ${r.approver}`)
    return 0
  }
  if (command === 'capture') {
    const r = await captureMarker({ store: fileStore(markerFile(env)) })
    if (r.reason) {
      console.error(`deploy lift: refused: ${r.reason}`)
      if (env.GITHUB_STEP_SUMMARY)
        appendFileSync(env.GITHUB_STEP_SUMMARY, `## Deploy lift marker\n\nrefused: ${r.reason}\n`)
      return 1
    }
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `marker=${r.marker}\n`)
    if (env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `## Deploy lift marker\n\nApproving this run lifts exactly \`${r.marker}\`; any other marker is refused.\n`,
      )
    console.log(`deploy lift: the approval is for ${r.marker}`)
    return 0
  }
  if (command !== 'lift') throw new Error(`unknown command '${command}'`)
  const ev = await lift({
    store: fileStore(markerFile(env)),
    fetchImpl: fetch,
    repo: env.REPO ?? '',
    runId: env.RUN_ID,
    lifter: env.LIFTER,
    approver: env.APPROVER,
    expected: env.EXPECTED_MARKER,
    healthzUrl: env.HEALTHZ_URL,
    facts: {
      quiescent: env.LIFT_QUIESCENT === 'true',
      digest: env.LIFT_DIGEST,
      revision: env.LIFT_REVISION,
      containerHealth: env.LIFT_CONTAINER_HEALTH,
    },
  })
  record(ev, env)
  return ev.outcome === 'lifted' ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  cli(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`deploy lift failed closed: ${err.message}`)
      process.exit(1)
    },
  )
}
