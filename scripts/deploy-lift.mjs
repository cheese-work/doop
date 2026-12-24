// The audited lift (CHE-5551, train S3b, plan CHE-5474 C-10.6 and C-10.7; owner authorization by RC-339): the only way
// from `suspended:*` or `armed:*` back to `clear:*`. Only the repository owner (`congvc-dev`) can dispatch it: the jobs of
// `cd-deploy.yml` (mode lift) run in order, `lift-request` admits the owner before anything else, `lift-marker`
// captures the marker on C00 and shows it in the run summary, `lift-admit` refuses while an older CD deploy run is
// unfinished, and `lift` runs on the C00 runner under the host lock and refuses unless the marker that stands is
// exactly the captured one and C00 is quiescent and healthy. Nothing is parsed from free text, and no Multica server
// takes part.
//
// RC-339: no GitHub Environment approval and no call to GitHub's approvals API. `cheese-work/doop` is a private
// repository on GitHub Team, where an Environment's required reviewers are not enforced (the old lift environment had no
// protection rules), so the run never waited and the approvals read refused every lift (run 50966756828). Multica
// V1's `cd-deploy.yml` authorizes on who dispatched the run, and so does this.
//
//   admit    both `github.actor` and `github.triggering_actor` are the owner (a rerun keeps the first actor, so the
//            triggering login is checked too). Any other login, and any bot, is refused.
//   capture  (C00, read only) the standing armed or suspended marker goes to $GITHUB_OUTPUT as `marker`
//   lift     (C00) the actor and the lifter are the owner again (the job runs on a runner of its own); decide on the
//            marker (equal to the captured one) and the C00 facts; read the marker again right before the write; write
//            `clear:<nonce>:<lift run id>`, read it back; record the evidence
//
// A refusal leaves the marker unchanged. The evidence (`lift-evidence.json`, the run summary) is written for a
// refusal too: outcome `lifted`, `refused` (nothing written) or `failed` (a write that could not be read back; the
// marker must be checked by hand).
//
// CLI: node scripts/deploy-lift.mjs admit | capture | lift
// Env (admit):   ACTOR, TRIGGER
// Env (capture): C00_MARKER_FILE or C00_STATE_DIR
// Env (lift):    C00_MARKER_FILE or C00_STATE_DIR (the host marker file, CHE-9877; no GitHub token), REPO, RUN_ID,
//                ACTOR, LIFTER (the logins that dispatched it), EXPECTED_MARKER (the value `capture` handed on),
//                HEALTHZ_URL, and the C00 facts c00.sh lift proved under the lock: LIFT_QUIESCENT (true), LIFT_DIGEST,
//                LIFT_REVISION, LIFT_CONTAINER_HEALTH.
import { appendFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { fileStore, kindOf, lift as writeLift, markerFile, readMarker } from './deploy-marker.mjs'

/** The one login that may lift: the repository owner. Fixed here, never read from a variable, so a settings change cannot widen it. */
export const LIFT_OWNER = 'congvc-dev'
const DIGEST = /^sha256:[0-9a-f]{64}$/
const SHA40 = /^[0-9a-f]{40}$/
const READ_MS = 15_000

class Refusal extends Error {}
const refuse = (why) => new Refusal(why)

const isOwner = (login, owner) =>
  typeof login === 'string' && login !== '' && login.toLowerCase() === owner.toLowerCase()

/** Why this actor and triggering login are not the owner, or null. A bot (`name[bot]`) is another login, never the owner. */
function ownerRefusal({ actor, triggering, owner = LIFT_OWNER }) {
  for (const login of [actor, triggering])
    if (!isOwner(login, owner))
      return `dispatcher '${login ?? ''}' is not the repository owner (${owner}); only the owner lifts`
  return null
}

/** Both the actor and the login that triggered this attempt must be the owner (a rerun keeps the original actor). */
export function admitOwner(o) {
  const why = ownerRefusal(o)
  if (why) throw new Error(`refused: ${why}`)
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
 * lift-marker, before the busy check: the marker the owner is shown and the lift is bound to. Never throws:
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
    actor: o.actor ?? '',
    owner: LIFT_OWNER,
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

    // 1. Only the owner lifts: the actor and the lifter (the triggering login) are checked again on this runner, so
    //    the C00 job does not rest on the hosted admission alone. Then the marker the owner was shown, and C00. The
    //    lift binds to the exact marker lift-marker captured; any other value (even one an older run wrote) was never
    //    shown to the owner and needs a new lift.
    const why = ownerRefusal({ actor: ev.actor, triggering: ev.lifter })
    if (why) throw refuse(why)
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
    ['Actor', ev.actor],
    ['Authorized as', `repository owner ${ev.owner}`],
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
    admitOwner({ actor: env.ACTOR, triggering: env.TRIGGER })
    console.log(`deploy lift: owner ${env.ACTOR} admitted`)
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
        `## Deploy lift marker\n\nThis run lifts exactly \`${r.marker}\`; any other marker is refused.\n`,
      )
    console.log(`deploy lift: this run lifts ${r.marker}`)
    return 0
  }
  if (command !== 'lift') throw new Error(`unknown command '${command}'`)
  const ev = await lift({
    store: fileStore(markerFile(env)),
    fetchImpl: fetch,
    repo: env.REPO ?? '',
    runId: env.RUN_ID,
    actor: env.ACTOR,
    lifter: env.LIFTER,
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
