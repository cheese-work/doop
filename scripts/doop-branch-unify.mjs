#!/usr/bin/env node
// doop-branch-unify.mjs (CHE-11272, plan CHE-11243 r2 steps 5 and 9): the owner-command wrapper that moves
// cheese-work/doop from `cheese/main` to `main` and later retires the old branch.
//
//   preflight       read only: every Step 5 proof (refs, ancestry, receipts, approvals, stop, switch, idle D2).
//   apply           preflight, then an immutable snapshot, then the ordered writes, each read back.
//   verify          read only: every Step 5 readback.
//   rollback        restores the snapshot, only while main == U (V has not merged). It never resets main.
//   retire-branch   Step 9: proves the old branch holds nothing main lacks, then deletes it.
//
//   node scripts/doop-branch-unify.mjs <mode> --config <approval.json> --state-dir <dir> [--adopt a,b] [--restore-train]
//
// Nothing here runs by itself: the commands that write exist so a reviewed owner can run them after Cheese's final
// review. Only documented `gh api` and `multica` commands are used. The snapshot is written once (never replaced),
// the journal is append-only and an interrupted run resumes from it. Every write is read back, a ref that moves
// aborts the run, an empty or failed read is a refusal, and no token or secret is printed or stored.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { assertBranch } from './deploy-gate.mjs'

export class OwnerError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const SHA = /^[0-9a-f]{40}$/
export const CONTEXTS = ['commit-message', 'typecheck', 'lint', 'build', 'tests']
const WRITABLE = ['name', 'target', 'enforcement', 'bypass_actors', 'conditions', 'rules']
const KEEP_RULES = ['deletion', 'non_fast_forward', 'pull_request']

const fail = (code, message) => {
  throw new OwnerError(code, message)
}
const clone = (v) => JSON.parse(JSON.stringify(v))
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b))
function canon(v) {
  if (Array.isArray(v)) return v.map(canon)
  if (v && typeof v === 'object') {
    const o = {}
    for (const k of Object.keys(v).sort())
      if (!['updated_at', 'created_at', '_links', 'node_id'].includes(k)) o[k] = canon(v[k])
    return o
  }
  return v
}

/** Secrets never reach a log, the journal or the snapshot: sensitive keys and token-shaped strings are masked. */
export function redact(value) {
  if (typeof value === 'string')
    return value
      .replace(/\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, '[redacted]')
      .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
  if (Array.isArray(value)) return value.map(redact)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        /token|secret|password|authorization/i.test(k) ? '[redacted]' : redact(v),
      ]),
    )
  return value
}

export function validateConfig(c) {
  if (!c || typeof c !== 'object') fail('config', 'the approval file is not an object')
  if (typeof c.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(c.repo))
    fail('config', `repo must be owner/name, got ${JSON.stringify(c.repo)}`)
  for (const k of ['oldBranch', 'newBranch', 'upstreamBranch']) {
    try {
      assertBranch(c[k], k)
    } catch (e) {
      fail('config', e.message)
    }
  }
  if (c.oldBranch === c.newBranch) fail('config', 'oldBranch and newBranch are the same')
  for (const k of ['u', 'm']) if (!SHA.test(c[k] ?? '')) fail('config', `${k} must be a full 40-hex SHA`)
  if (!Array.isArray(c.oldTips) || !c.oldTips.length || !c.oldTips.every((s) => SHA.test(s)))
    fail('config', 'oldTips must be full SHAs')
  if (!c.oldTips.includes(c.m)) fail('config', 'oldTips must include the audited old main M')
  if (typeof c.archiveTag !== 'string' || !c.archiveTag.startsWith('archive/'))
    fail('config', 'archiveTag must start with archive/')
  if (!Number.isInteger(c.runnerGroupId)) fail('config', 'runnerGroupId must be an integer')
  if (!Array.isArray(c.environments) || !c.environments.length)
    fail('config', 'environments must list the environments that gain the new branch')
  if (!Number.isInteger(c.rulesets?.main) || !Number.isInteger(c.rulesets?.old))
    fail('config', 'rulesets.main and rulesets.old must be ids')
  if (typeof c.project?.id !== 'string' || typeof c.project?.resourceId !== 'string')
    fail('config', 'project.id and project.resourceId are required')
  if (typeof c.parentIssue !== 'string' || !c.parentIssue)
    fail('config', 'parentIssue is required (delivery_stop is read from it)')
  if (
    !c.approvals ||
    typeof c.approvals.cheeseFinalReview !== 'string' ||
    typeof c.approvals.independentReview !== 'string'
  )
    fail('config', 'approvals.cheeseFinalReview and approvals.independentReview are required')
  if (!Array.isArray(c.mergeBotActorIds)) fail('config', 'mergeBotActorIds must be a list (empty is allowed)')
  return c
}

export function validateRetire(c) {
  const r = c.retire
  if (!r || !SHA.test(r.oldTip ?? '') || !SHA.test(r.mainTip ?? '') || typeof r.approval !== 'string' || !r.approval)
    fail('config', 'retire needs oldTip, mainTip (full SHAs) and approval')
}

export const configDigest = (c) =>
  createHash('sha256')
    .update(JSON.stringify(canon(c)))
    .digest('hex')

// ---------------------------------------------------------------------------------------------------------------
// Real executors. A `gh` executor takes { method, path, body } and returns { status, body }; it never throws on a
// non-2xx status, so the caller decides what a 404 means.
export function realGh(bin = process.env.GH_BIN || 'gh') {
  return ({ method, path, body }) => {
    const args = ['api', '-i', '-X', method, '-H', 'Accept: application/vnd.github+json', path]
    if (body !== undefined) args.push('--input', '-')
    const r = spawnSync(bin, args, {
      encoding: 'utf8',
      input: body === undefined ? undefined : JSON.stringify(body),
      maxBuffer: 64 << 20,
    })
    if (r.error) return { status: 0, body: null }
    const text = (r.stdout ?? '').replace(/\r/g, '')
    const split = text.indexOf('\n\n')
    const head = split < 0 ? text : text.slice(0, split)
    const raw = split < 0 ? '' : text.slice(split + 2)
    const status = Number(/^HTTP\/[\d.]+ (\d{3})/.exec(head)?.[1] ?? 0)
    let parsed = null
    try {
      parsed = raw.trim() ? JSON.parse(raw) : null
    } catch {
      parsed = null
    }
    return { status, body: parsed }
  }
}

export function realMultica(bin = process.env.MULTICA_CLI_PATH || 'multica') {
  return (args) => {
    const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 64 << 20 })
    if (r.status !== 0) fail('multica-failed', redact(`multica ${args.slice(0, 3).join(' ')} exited ${r.status}`))
    try {
      return JSON.parse(r.stdout)
    } catch {
      return fail('empty-read', `multica ${args.slice(0, 3).join(' ')} printed no JSON`)
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
function makeCtx({ config, gh, multica, stateDir, readonly, flags = {}, now = () => new Date().toISOString() }) {
  const ctx = { config, gh, multica, stateDir, readonly, flags, now, writes: [], checks: [], notes: [] }
  ctx.repoPath = `repos/${config.repo}`
  ctx.org = config.repo.split('/')[0]
  ctx.journalFile = stateDir ? join(stateDir, 'journal.jsonl') : null
  return ctx
}

async function get(ctx, path, { missingOk = false } = {}) {
  const r = await ctx.gh({ method: 'GET', path })
  if (r.status === 404 && missingOk) return null
  if (r.status < 200 || r.status >= 300) fail('read-failed', `GET ${path} answered ${r.status}`)
  if (r.body === null || r.body === undefined || r.body === '') fail('empty-read', `GET ${path} returned nothing`)
  return r.body
}
async function put(ctx, method, path, body) {
  if (ctx.readonly) fail('readonly', `${method} ${path} refused: this mode never writes`)
  const r = await ctx.gh({ method, path, body })
  if (r.status < 200 || r.status >= 300) fail('write-failed', `${method} ${path} answered ${r.status}`)
  ctx.writes.push(`${method} ${path}`)
  return r.body
}

const refSha = async (ctx, ref) =>
  (await get(ctx, `${ctx.repoPath}/git/ref/${ref}`, { missingOk: true }))?.object?.sha ?? null
async function compare(ctx, base, head) {
  const c = await get(ctx, `${ctx.repoPath}/compare/${base}...${head}`)
  if (typeof c.status !== 'string' || typeof c.ahead_by !== 'number')
    fail('empty-read', `compare ${base}...${head} has no status`)
  return c
}
const reaches = async (ctx, tip, head) => ['ahead', 'identical'].includes((await compare(ctx, tip, head)).status)

// ---- journal and snapshot --------------------------------------------------------------------------------------
function readJournal(ctx) {
  if (!ctx.journalFile || !existsSync(ctx.journalFile)) return []
  return readFileSync(ctx.journalFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
}
function journal(ctx, entry) {
  if (ctx.readonly) return
  appendFileSync(ctx.journalFile, JSON.stringify(redact({ at: ctx.now(), digest: ctx.digest, ...entry })) + '\n')
}
function writeOnce(ctx, name, value) {
  const file = join(ctx.stateDir, name)
  if (existsSync(file)) {
    const old = JSON.parse(readFileSync(file, 'utf8'))
    if (old.digest !== ctx.digest) fail('config-changed', `${name} was taken under a different approval file`)
    return old
  }
  const doc = { digest: ctx.digest, ...redact(value) }
  writeFileSync(file, JSON.stringify(doc, null, 2), { flag: 'wx', mode: 0o600 })
  return doc
}

// ---- reads of the settings the plan names ----------------------------------------------------------------------
async function readSettings(ctx, { oldRulesetMayBeGone = false } = {}) {
  const { config } = ctx
  const repo = await get(ctx, ctx.repoPath)
  const group = await get(ctx, `orgs/${ctx.org}/actions/runner-groups/${config.runnerGroupId}`)
  const envs = {}
  for (const name of config.environments) {
    const e = await get(ctx, `${ctx.repoPath}/environments/${name}/deployment-branch-policies`)
    if (!Array.isArray(e.branch_policies)) fail('empty-read', `environment ${name} returned no branch policies`)
    envs[name] = e.branch_policies
  }
  const main = await get(ctx, `${ctx.repoPath}/rulesets/${config.rulesets.main}`)
  const old = await get(ctx, `${ctx.repoPath}/rulesets/${config.rulesets.old}`, { missingOk: oldRulesetMayBeGone })
  const train = await get(ctx, `${ctx.repoPath}/actions/variables/DOOP_DEPLOY_TRAIN`)
  const resource = await readResource(ctx)
  return { repo, group, envs, rulesets: { main, old }, train: train.value, resource }
}

function resourceShape(r) {
  const nested = r?.resource_ref ?? r?.ref_config ?? {}
  return {
    id: r?.id,
    ref: r?.ref ?? r?.checkout_ref ?? nested.ref ?? nested.checkout_ref ?? null,
    hint: r?.default_branch_hint ?? nested.default_branch_hint ?? null,
  }
}
async function readResource(ctx) {
  const list = ctx.multica(['project', 'resource', 'list', ctx.config.project.id, '--output', 'json'])
  const arr = Array.isArray(list) ? list : list?.resources
  if (!Array.isArray(arr) || !arr.length) fail('empty-read', 'project resource list is empty')
  const hit = arr.find((r) => r.id === ctx.config.project.resourceId)
  if (!hit) fail('partial-state', `project resource ${ctx.config.project.resourceId} is not in the list`)
  return { raw: hit, ...resourceShape(hit) }
}

const legacyEntries = (group, repo, branch) =>
  (group.selected_workflows ?? []).filter((e) => e.startsWith(`${repo}/`) && e.endsWith(`@refs/heads/${branch}`))
const mirrorEntry = (entry, from, to) =>
  entry.slice(0, entry.length - `@refs/heads/${from}`.length) + `@refs/heads/${to}`

function ruleTypes(rs) {
  return new Set((rs.rules ?? []).map((r) => r.type))
}
const contextsOf = (rs) => {
  const rule = (rs.rules ?? []).find((r) => r.type === 'required_status_checks')
  return (rule?.parameters?.required_status_checks ?? []).map((c) => c.context)
}
const includes = (rs) => rs.conditions?.ref_name?.include ?? []
const writable = (rs) => Object.fromEntries(WRITABLE.filter((k) => rs[k] !== undefined).map((k) => [k, clone(rs[k])]))

function mainRulesetDesired(ctx, snap) {
  const need = ruleTypes(snap)
  for (const t of KEEP_RULES)
    if (!need.has(t)) fail('baseline-missing', `ruleset ${ctx.config.rulesets.main} has no ${t} rule to preserve`)
  const d = writable(snap)
  const ref = `refs/heads/${ctx.config.newBranch}`
  d.conditions.ref_name.include = [...new Set([...includes(snap), ref])]
  d.enforcement = 'active'
  const have = new Map(
    (d.rules.find((r) => r.type === 'required_status_checks')?.parameters?.required_status_checks ?? []).map((c) => [
      c.context,
      c,
    ]),
  )
  const checks = CONTEXTS.map((c) => have.get(c) ?? { context: c })
  const rule = d.rules.find((r) => r.type === 'required_status_checks')
  if (rule) rule.parameters.required_status_checks = checks
  else
    d.rules.push({
      type: 'required_status_checks',
      parameters: { strict_required_status_checks_policy: false, required_status_checks: checks },
    })
  return d
}
const mainRulesetOk = (ctx, rs) =>
  includes(rs).includes(`refs/heads/${ctx.config.newBranch}`) &&
  rs.enforcement === 'active' &&
  same(
    [...contextsOf(rs)].sort((a, b) => a.localeCompare(b)),
    [...CONTEXTS].sort((a, b) => a.localeCompare(b)),
  ) &&
  KEEP_RULES.every((t) => ruleTypes(rs).has(t))

function lockDesired(ctx, snap) {
  const bots = new Set(ctx.config.mergeBotActorIds.map(String))
  if ((snap.bypass_actors ?? []).some((a) => bots.has(String(a.actor_id))))
    fail('bypass', 'the old-branch ruleset lets the merge bot bypass; the lock needs no bypass')
  for (const t of ['deletion', 'non_fast_forward'])
    if (!ruleTypes(snap).has(t))
      fail('baseline-missing', `ruleset ${ctx.config.rulesets.old} has no ${t} rule to preserve`)
  const d = writable(snap)
  d.enforcement = 'active'
  if (!ruleTypes(d).has('update')) d.rules.push({ type: 'update' })
  return d
}
const lockOk = (ctx, rs) =>
  rs.enforcement === 'active' &&
  includes(rs).includes(`refs/heads/${ctx.config.oldBranch}`) &&
  ['update', 'deletion', 'non_fast_forward'].every((t) => ruleTypes(rs).has(t)) &&
  !(rs.bypass_actors ?? []).some((a) => ctx.config.mergeBotActorIds.map(String).includes(String(a.actor_id)))

// ---- preflight ----------------------------------------------------------------------------------------------------
async function check(ctx, name, fn) {
  try {
    const detail = await fn()
    ctx.checks.push({ name, ok: true, detail: detail ?? '' })
  } catch (e) {
    if (!(e instanceof OwnerError)) throw e
    ctx.checks.push({ name, ok: false, code: e.code, detail: redact(e.message) })
  }
}
const finish = (ctx, extra = {}) => ({
  ok: ctx.checks.every((c) => c.ok),
  checks: ctx.checks,
  writes: ctx.writes,
  notes: ctx.notes,
  ...extra,
})

async function pinned(ctx, { old, main }) {
  const [o, m] = [
    await refSha(ctx, `heads/${ctx.config.oldBranch}`),
    await refSha(ctx, `heads/${ctx.config.newBranch}`),
  ]
  if (o !== old || m !== main)
    fail(
      'ref-moved',
      `a ref moved: ${ctx.config.oldBranch}=${o} (pinned ${old}), ${ctx.config.newBranch}=${m} (pinned ${main}); stop and re-pin`,
    )
}

async function idleD2(ctx) {
  for (const status of ['queued', 'in_progress', 'waiting', 'pending', 'requested']) {
    const r = await get(ctx, `${ctx.repoPath}/actions/workflows/cd-deploy.yml/runs?status=${status}&per_page=1`)
    if (typeof r.total_count !== 'number') fail('empty-read', `D2 runs (${status}) has no total_count`)
    if (r.total_count > 0) fail('d2-busy', `${r.total_count} D2 run(s) are ${status}`)
  }
  return 'no unfinished D2'
}

function stopped(issue) {
  const v = issue?.metadata?.delivery_stop
  if (v === undefined || v === null || v === '') return false
  const s = typeof v === 'string' ? v : (v.state ?? v.status ?? JSON.stringify(v))
  return String(s).toLowerCase() !== 'cleared' ? true : false
}

export async function preflight(ctx, { resume = false } = {}) {
  const c = ctx.config
  await check(ctx, 'access', async () => {
    const repo = await get(ctx, ctx.repoPath)
    if (repo.permissions?.admin !== true) fail('permission', 'the token has no admin permission on the repository')
    const want = resume ? [c.oldBranch, c.newBranch] : [c.oldBranch]
    if (!want.includes(repo.default_branch))
      fail('state', `default branch is ${repo.default_branch}, expected ${want.join(' or ')}`)
  })
  await check(ctx, 'refs', async () => {
    const o = await refSha(ctx, `heads/${c.oldBranch}`)
    const m = await refSha(ctx, `heads/${c.newBranch}`)
    if (o !== c.u) fail('ref-moved', `${c.oldBranch} is ${o}, expected U ${c.u}`)
    if (m !== c.m && !(resume && m === c.u)) fail('ref-moved', `${c.newBranch} is ${m}, expected audited M ${c.m}`)
    return `${c.oldBranch}=${o} ${c.newBranch}=${m}`
  })
  await check(ctx, 'ancestry', async () => {
    for (const tip of c.oldTips)
      if (!(await reaches(ctx, tip, c.u))) fail('not-descendant', `U does not reach old tip ${tip}`)
  })
  await check(ctx, 'archive', async () => {
    const t = await get(ctx, `${ctx.repoPath}/git/ref/tags/${c.archiveTag}`, { missingOk: true })
    if (t && (t.object?.sha !== c.m || t.object?.type !== 'commit'))
      fail('archive-mismatch', `${c.archiveTag} exists at ${t.object?.sha}, not M`)
    return t ? 'exists at M' : 'absent (apply creates it at M)'
  })
  await check(ctx, 'd1-receipt', async () => {
    const r = await get(
      ctx,
      `${ctx.repoPath}/actions/workflows/image.yml/runs?head_sha=${c.u}&event=push&status=success&per_page=5`,
    )
    const run = (r.workflow_runs ?? []).find(
      (x) => x.head_sha === c.u && x.head_branch === c.oldBranch && x.conclusion === 'success',
    )
    if (!run) fail('receipt', `no successful D1 push run for U on ${c.oldBranch}`)
    return `D1 run ${run.id}`
  })
  await check(ctx, 'd2-receipt', async () => {
    const d = await get(ctx, `${ctx.repoPath}/deployments?sha=${c.u}&environment=c00-doop&per_page=5`)
    if (!Array.isArray(d) || !d.length) fail('receipt', 'no c00-doop deployment record for U')
    const s = await get(ctx, `${ctx.repoPath}/deployments/${d[0].id}/statuses?per_page=1`)
    if (s[0]?.state !== 'success') fail('receipt', `deployment ${d[0].id} for U is ${s[0]?.state}`)
    return `deployment ${d[0].id}`
  })
  await check(ctx, 'recorded-health-digest-marker', async () => {
    const r = c.receipt
    if (!r || !/^sha256:[0-9a-f]{64}$/.test(r.digest ?? '') || r.health !== true || r.marker !== true)
      fail('receipt', 'receipt needs the sha256 digest, health:true and marker:true recorded from the D2 evidence')
    ctx.notes.push(
      'digest, health and marker are the recorded receipt values; this wrapper does not re-read the C00 host',
    )
  })
  await check(ctx, 'delivery_stop', async () => {
    const issue = ctx.multica(['issue', 'get', c.parentIssue, '--output', 'json'])
    if (!issue || typeof issue !== 'object') fail('empty-read', 'parent issue read returned nothing')
    if (stopped(issue)) fail('stopped', 'delivery_stop is set on the parent')
  })
  await check(ctx, 'train-switch', async () => {
    const t = await get(ctx, `${ctx.repoPath}/actions/variables/DOOP_DEPLOY_TRAIN`)
    if (!['on', 'off'].includes(t.value)) fail('state', `DOOP_DEPLOY_TRAIN is ${JSON.stringify(t.value)}`)
    return `DOOP_DEPLOY_TRAIN=${t.value} (apply pauses it and reads it back)`
  })
  await check(ctx, 'd2-idle', () => idleD2(ctx))
  await check(ctx, 'settings-shape', async () => {
    const s = await readSettings(ctx)
    if (s.group.restricted_to_workflows !== true)
      fail('state', 'the runner group is not restricted to selected workflows')
    if (!legacyEntries(s.group, c.repo, c.oldBranch).length)
      fail('state', `runner group has no ${c.repo} entry on ${c.oldBranch} to mirror`)
    for (const [n, pol] of Object.entries(s.envs))
      if (!pol.some((p) => p.name === c.oldBranch)) fail('state', `environment ${n} has no ${c.oldBranch} policy`)
    mainRulesetDesired(ctx, s.rulesets.main)
    lockDesired(ctx, s.rulesets.old)
    if (s.resource.ref === null && s.resource.hint === null)
      fail('state', 'the project resource shows neither ref nor default branch hint')
  })
  return finish(ctx)
}

// ---- resumable steps ---------------------------------------------------------------------------------------------
// Every step is classified before any step writes, so an unrecorded or partial prior state is refused with zero
// writes. `read` returns the live state, `satisfied` says it is at the target, `untouched` says it is still at the
// snapshot, `write` changes it. A state that is neither satisfied nor untouched is a partial prior run.
async function plan(ctx, id, spec) {
  const key = `${ctx.mode}:${id}`
  const done = ctx.journalEntries.filter((e) => e.step === key)
  const state = await spec.read()
  if (spec.satisfied(state)) {
    const known = done.length > 0 || spec.free || ctx.flags.adopt?.includes(id)
    if (!known)
      fail(
        'unrecorded-prior-state',
        `${id} already holds the target state but the journal never recorded it; review it and pass --adopt ${id}`,
      )
    return { id, key, spec, already: true, journaled: done.length > 0 }
  }
  if (!spec.untouched(state))
    fail('partial-prior-state', `${id} is neither at the snapshot nor at the target; stop for owner recovery`)
  return { id, key, spec, already: false }
}

async function exec(ctx, p) {
  const { key, spec } = p
  const record = (status) => {
    journal(ctx, { step: key, status })
    ctx.journalEntries.push({ step: key, status })
  }
  if (p.already) {
    if (!ctx.journalEntries.some((e) => e.step === key && e.status === 'done')) record(p.journaled ? 'done' : 'adopted')
    return 'already'
  }
  const state = await spec.read()
  if (!spec.untouched(state))
    fail('partial-prior-state', `${p.id} changed while the run was waiting; stop for owner recovery`)
  await ctx.beforeWrite?.()
  record('begin')
  await spec.write(state)
  if (!spec.satisfied(await spec.read()))
    fail('readback-mismatch', `${p.id} did not read back at the target after the write`)
  record('done')
  spec.after?.()
  return 'written'
}

async function runSteps(ctx, specs, { afterFirst } = {}) {
  const plans = []
  for (const [id, spec] of specs) plans.push(await plan(ctx, id, spec))
  const out = {}
  for (const [i, p] of plans.entries()) {
    out[p.id] = await exec(ctx, p)
    if (p.already) p.spec.after?.()
    if (i === 0) await afterFirst?.()
  }
  return out
}

function openState(ctx) {
  ctx.digest = configDigest(ctx.config)
  if (ctx.readonly || !ctx.stateDir) {
    ctx.journalEntries = []
    return
  }
  mkdirSync(ctx.stateDir, { recursive: true })
  ctx.journalEntries = readJournal(ctx)
  if (ctx.journalEntries.some((e) => e.digest !== ctx.digest))
    fail('config-changed', 'the journal belongs to a different approval file')
}

async function takeSnapshot(ctx) {
  const s = await readSettings(ctx)
  const refs = {
    [ctx.config.oldBranch]: await refSha(ctx, `heads/${ctx.config.oldBranch}`),
    [ctx.config.newBranch]: await refSha(ctx, `heads/${ctx.config.newBranch}`),
  }
  return writeOnce(ctx, 'snapshot-before.json', { repo: ctx.config.repo, refs, ...s })
}

// ---- apply -----------------------------------------------------------------------------------------------------------
export async function apply(ctx) {
  const c = ctx.config
  openState(ctx)
  const resume = ctx.journalEntries.length > 0
  const pre = await preflight(ctx, { resume })
  if (!pre.ok) return { ...pre, applied: false }
  const snap = await takeSnapshot(ctx)
  const pin = { old: c.u, main: resume && (await refSha(ctx, `heads/${c.newBranch}`)) === c.u ? c.u : c.m }
  ctx.beforeWrite = () => pinned(ctx, pin)
  ctx.mode = 'apply'
  const vars = `${ctx.repoPath}/actions/variables/DOOP_DEPLOY_TRAIN`
  const group = `orgs/${ctx.org}/actions/runner-groups/${c.runnerGroupId}`
  const wanted = legacyEntries(snap.group, c.repo, c.oldBranch).map((e) => mirrorEntry(e, c.oldBranch, c.newBranch))
  const specs = [
    [
      'train-off',
      {
        free: true,
        read: async () => (await get(ctx, vars)).value,
        satisfied: (v) => v === 'off',
        untouched: (v) => v === snap.train,
        write: () => put(ctx, 'PATCH', vars, { name: 'DOOP_DEPLOY_TRAIN', value: 'off' }),
      },
    ],
    [
      'archive',
      {
        free: true,
        read: async () =>
          (await get(ctx, `${ctx.repoPath}/git/ref/tags/${c.archiveTag}`, { missingOk: true }))?.object?.sha ?? null,
        satisfied: (sha) => sha === c.m,
        untouched: (sha) => sha === null,
        write: () => put(ctx, 'POST', `${ctx.repoPath}/git/refs`, { ref: `refs/tags/${c.archiveTag}`, sha: c.m }),
      },
    ],
    [
      'runner-group',
      {
        read: async () => (await get(ctx, group)).selected_workflows ?? [],
        satisfied: (list) => wanted.every((e) => list.includes(e)),
        untouched: (list) =>
          same(
            [...list].sort((a, b) => a.localeCompare(b)),
            [...snap.group.selected_workflows].sort((a, b) => a.localeCompare(b)),
          ),
        write: (list) =>
          put(ctx, 'PATCH', group, {
            restricted_to_workflows: true,
            selected_workflows: [...new Set([...list, ...wanted])],
          }),
      },
    ],
    ...c.environments.map((env) => [
      `env-policy:${env}`,
      {
        read: async () =>
          (await get(ctx, `${ctx.repoPath}/environments/${env}/deployment-branch-policies`)).branch_policies,
        satisfied: (p) => p.some((x) => x.name === c.newBranch),
        untouched: (p) => same(p, snap.envs[env]),
        write: () =>
          put(ctx, 'POST', `${ctx.repoPath}/environments/${env}/deployment-branch-policies`, {
            name: c.newBranch,
            type: 'branch',
          }),
      },
    ]),
    [
      'ruleset-main',
      {
        read: () => get(ctx, `${ctx.repoPath}/rulesets/${c.rulesets.main}`),
        satisfied: (rs) => mainRulesetOk(ctx, rs),
        untouched: (rs) => same(rs, snap.rulesets.main),
        write: () =>
          put(ctx, 'PUT', `${ctx.repoPath}/rulesets/${c.rulesets.main}`, mainRulesetDesired(ctx, snap.rulesets.main)),
      },
    ],
    [
      'ff-main',
      {
        read: () => refSha(ctx, `heads/${c.newBranch}`),
        satisfied: (sha) => sha === c.u,
        untouched: (sha) => sha === c.m,
        write: () => put(ctx, 'PATCH', `${ctx.repoPath}/git/refs/heads/${c.newBranch}`, { sha: c.u, force: false }),
        after: () => (pin.main = c.u),
      },
    ],
    [
      'default-branch',
      {
        read: async () => (await get(ctx, ctx.repoPath)).default_branch,
        satisfied: (b) => b === c.newBranch,
        untouched: (b) => b === c.oldBranch,
        write: () => put(ctx, 'PATCH', ctx.repoPath, { default_branch: c.newBranch }),
      },
    ],
    [
      'lock-old-branch',
      {
        read: () => get(ctx, `${ctx.repoPath}/rulesets/${c.rulesets.old}`),
        satisfied: (rs) => lockOk(ctx, rs),
        untouched: (rs) => same(rs, snap.rulesets.old),
        write: () => put(ctx, 'PUT', `${ctx.repoPath}/rulesets/${c.rulesets.old}`, lockDesired(ctx, snap.rulesets.old)),
      },
    ],
    [
      'project-resource',
      {
        read: () => readResource(ctx),
        satisfied: (r) => r.ref === c.newBranch && r.hint === c.newBranch,
        untouched: (r) => r.ref === snap.resource.ref && r.hint === snap.resource.hint,
        write: () => {
          ctx.multica([
            'project',
            'resource',
            'update',
            c.project.id,
            c.project.resourceId,
            '--ref',
            c.newBranch,
            '--default-branch-hint',
            c.newBranch,
            '--output',
            'json',
          ])
          ctx.writes.push('multica project resource update')
        },
      },
    ],
  ]
  const results = await runSteps(ctx, specs, { afterFirst: () => idleD2(ctx) })
  const v = await verify({ ...ctx, readonly: true, checks: [], writes: [], notes: [] })
  return {
    ...v,
    applied: true,
    steps: results,
    writes: ctx.writes,
    snapshot: join(ctx.stateDir, 'snapshot-before.json'),
  }
}

// ---- verify ----------------------------------------------------------------------------------------------------------
export async function verify(ctx) {
  const c = ctx.config
  const s = await readSettings(ctx).catch((e) => {
    if (!(e instanceof OwnerError)) throw e
    ctx.checks.push({ name: 'settings-read', ok: false, code: e.code, detail: redact(e.message) })
    return null
  })
  if (!s) return finish(ctx)
  const must = (name, ok, detail) => ctx.checks.push({ name, ok: Boolean(ok), detail: ok ? '' : detail })
  const [o, m] = [await refSha(ctx, `heads/${c.oldBranch}`), await refSha(ctx, `heads/${c.newBranch}`)]
  must('default-branch', s.repo.default_branch === c.newBranch, `default is ${s.repo.default_branch}`)
  must('main==U', m === c.u, `${c.newBranch} is ${m}`)
  must('old==U', o === c.u, `${c.oldBranch} is ${o}`)
  must(
    'old-branch-lock',
    lockOk(ctx, s.rulesets.old),
    'the old-branch ruleset has no active update lock with deletion and non-FF rules',
  )
  must(
    'main-ruleset',
    mainRulesetOk(ctx, s.rulesets.main),
    'ruleset on main is not active with exactly the five contexts and the baseline rules',
  )
  const org = await get(ctx, `orgs/${ctx.org}/rulesets?per_page=100`)
  must(
    'org-default-branch-protection',
    Array.isArray(org) &&
      org.some(
        (r) => r.enforcement === 'active' && (r.conditions?.ref_name?.include ?? []).includes('~DEFAULT_BRANCH'),
      ),
    'no active org ruleset covers ~DEFAULT_BRANCH',
  )
  const legacy = legacyEntries(s.group, c.repo, c.oldBranch)
  must(
    'runner-group-both-branches',
    legacy.length > 0 &&
      legacy.every((e) => s.group.selected_workflows.includes(mirrorEntry(e, c.oldBranch, c.newBranch))),
    `runner group ${c.runnerGroupId} lacks a ${c.newBranch} entry for each ${c.oldBranch} entry`,
  )
  for (const [n, pol] of Object.entries(s.envs))
    must(
      `env-policy:${n}`,
      pol.some((p) => p.name === c.oldBranch) && pol.some((p) => p.name === c.newBranch),
      `${n} lacks a policy for both branches`,
    )
  must(
    'project-resource',
    s.resource.ref === c.newBranch && s.resource.hint === c.newBranch,
    `resource ref=${s.resource.ref} hint=${s.resource.hint}`,
  )
  const tag = await get(ctx, `${ctx.repoPath}/git/ref/tags/${c.archiveTag}`, { missingOk: true })
  must('archive-tag', tag?.object?.sha === c.m, `${c.archiveTag} is ${tag?.object?.sha ?? 'missing'}`)
  must('train-off', s.train === 'off', `DOOP_DEPLOY_TRAIN is ${s.train}; it stays off until Step 8`)
  return finish(ctx)
}

// ---- rollback --------------------------------------------------------------------------------------------------------
export async function rollback(ctx) {
  const c = ctx.config
  openState(ctx)
  const snapFile = join(ctx.stateDir, 'snapshot-before.json')
  if (!existsSync(snapFile)) fail('no-snapshot', 'there is no snapshot to restore')
  const snap = JSON.parse(readFileSync(snapFile, 'utf8'))
  if (snap.digest !== ctx.digest) fail('config-changed', 'the snapshot belongs to a different approval file')
  const [o, m] = [await refSha(ctx, `heads/${c.oldBranch}`), await refSha(ctx, `heads/${c.newBranch}`)]
  if (m !== c.u || o !== c.u)
    fail(
      'forward-only',
      `${c.newBranch}=${m} and ${c.oldBranch}=${o}, not both U: V may have merged. Keep ${c.newBranch} the default and repair forward; this command never resets a branch`,
    )
  const pin = { old: c.u, main: c.u }
  ctx.beforeWrite = () => pinned(ctx, pin)
  ctx.mode = 'rollback'
  const vars = `${ctx.repoPath}/actions/variables/DOOP_DEPLOY_TRAIN`
  const specs = [
    [
      'default-branch',
      {
        free: true,
        read: async () => (await get(ctx, ctx.repoPath)).default_branch,
        satisfied: (b) => b === snap.repo.default_branch,
        untouched: () => true,
        write: () => put(ctx, 'PATCH', ctx.repoPath, { default_branch: snap.repo.default_branch }),
      },
    ],
    [
      'project-resource',
      {
        free: true,
        read: () => readResource(ctx),
        satisfied: (r) => r.ref === snap.resource.ref && r.hint === snap.resource.hint,
        untouched: () => true,
        write: () => {
          const args = ['project', 'resource', 'update', c.project.id, c.project.resourceId]
          if (snap.resource.ref) args.push('--ref', snap.resource.ref)
          if (snap.resource.hint) args.push('--default-branch-hint', snap.resource.hint)
          ctx.multica([...args, '--output', 'json'])
          ctx.writes.push('multica project resource update')
        },
      },
    ],
    ...[
      ['ruleset-old', 'old'],
      ['ruleset-main', 'main'],
    ].map(([id, key]) => [
      id,
      {
        free: true,
        read: () => get(ctx, `${ctx.repoPath}/rulesets/${c.rulesets[key]}`),
        satisfied: (rs) => same(writable(rs), writable(snap.rulesets[key])),
        untouched: () => true,
        write: () => put(ctx, 'PUT', `${ctx.repoPath}/rulesets/${c.rulesets[key]}`, writable(snap.rulesets[key])),
      },
    ]),
  ]
  if (ctx.flags.restoreTrain)
    specs.push([
      'train',
      {
        free: true,
        read: async () => (await get(ctx, vars)).value,
        satisfied: (v) => v === snap.train,
        untouched: () => true,
        write: () => put(ctx, 'PATCH', vars, { name: 'DOOP_DEPLOY_TRAIN', value: snap.train }),
      },
    ])
  else ctx.notes.push(`the deploy train stays off (snapshot value ${snap.train}); pass --restore-train to restore it`)
  const out = await runSteps(ctx, specs)
  ctx.notes.push('the archive tag, runner entries and environment policies are kept: they are additive and harmless')
  return { ok: true, checks: ctx.checks, steps: out, writes: ctx.writes, notes: ctx.notes }
}

// ---- retire-branch (Step 9) ------------------------------------------------------------------------------------------
export async function retireBranch(ctx) {
  const c = ctx.config
  validateRetire(c)
  const r = c.retire
  openState(ctx)
  const proofs = async () => {
    ctx.checks = []
    await check(ctx, 'default-branch', async () => {
      const repo = await get(ctx, ctx.repoPath)
      if (repo.default_branch !== c.newBranch) fail('state', `default is ${repo.default_branch}`)
      if (repo.permissions?.admin !== true) fail('permission', 'no admin permission')
    })
    await check(ctx, 'tips', async () => {
      const [o, m] = [await refSha(ctx, `heads/${c.oldBranch}`), await refSha(ctx, `heads/${c.newBranch}`)]
      if (o === null) fail('state', `${c.oldBranch} is already gone`)
      if (o !== r.oldTip) fail('ref-moved', `${c.oldBranch} is ${o}, approved ${r.oldTip}`)
      if (m !== r.mainTip) fail('ref-moved', `${c.newBranch} is ${m}, approved ${r.mainTip}`)
    })
    await check(ctx, 'old-branch-lock', async () => {
      if (!lockOk(ctx, await get(ctx, `${ctx.repoPath}/rulesets/${c.rulesets.old}`)))
        fail('lock', 'the old-branch update lock is not active')
    })
    await check(ctx, 'no-open-prs', async () => {
      const prs = await get(ctx, `${ctx.repoPath}/pulls?state=open&base=${c.oldBranch}&per_page=100`)
      if (!Array.isArray(prs)) fail('empty-read', 'pull list is not a list')
      if (prs.length) fail('open-prs', `${prs.length} open PR(s) target ${c.oldBranch}`)
    })
    await check(ctx, 'archive-reaches-M', async () => {
      const t = await get(ctx, `${ctx.repoPath}/git/ref/tags/${c.archiveTag}`, { missingOk: true })
      if (t?.object?.sha !== c.m) fail('archive-mismatch', `${c.archiveTag} is ${t?.object?.sha ?? 'missing'}`)
    })
    await check(ctx, 'old-tip-is-ancestor-of-main', async () => {
      if (!(await reaches(ctx, r.oldTip, r.mainTip)))
        fail('old-only-commit', 'the old tip is not an ancestor of the main tip (is-ancestor)')
      const cmp = await compare(ctx, c.newBranch, c.oldBranch)
      if (cmp.ahead_by !== 0) fail('old-only-commit', `${c.oldBranch} is ahead of ${c.newBranch} by ${cmp.ahead_by}`)
    })
    await check(ctx, 'upstream-branch', async () => {
      if ((await refSha(ctx, `heads/${c.upstreamBranch}`)) === null) fail('state', `${c.upstreamBranch} is missing`)
    })
    return ctx.checks.every((x) => x.ok)
  }
  if (ctx.readonly) return { ok: await proofs(), checks: ctx.checks, writes: [], notes: ctx.notes }
  const resumed = ctx.journalEntries.some((e) => e.step === 'retire:delete-ref' && e.status === 'done')
  // After the ref is gone the old-tip proofs cannot hold any more; the journal and the saved snapshot carry on.
  if (!resumed && !(await proofs())) return finish(ctx, { retired: false })
  const snapFile = join(ctx.stateDir, 'retire-before.json')
  const snap = existsSync(snapFile)
    ? writeOnce(ctx, 'retire-before.json', null)
    : writeOnce(ctx, 'retire-before.json', {
        repo: c.repo,
        refs: { old: r.oldTip, main: r.mainTip },
        ...(await readSettings(ctx)),
      })
  const pin = { old: r.oldTip, main: r.mainTip }
  ctx.mode = 'retire'
  const done = (id) => ctx.journalEntries.some((e) => e.step === `retire:${id}` && e.status === 'done')
  const mark = (id, status) => {
    journal(ctx, { step: `retire:${id}`, status })
    ctx.journalEntries.push({ step: `retire:${id}`, status })
  }
  const lockBody = writable(snap.rulesets.old)
  // The main ruleset still lists the old branch, with its own deletion rule: that must open for the window too.
  const oldRef = `refs/heads/${c.oldBranch}`
  const mainBody = writable(snap.rulesets.main)
  const mainCoversOld = includes(mainBody).includes(oldRef)
  if (!done('delete-ref')) {
    if (!done('final-window')) {
      await pinned(ctx, pin)
      mark('final-window', 'begin')
      const noDelete = { ...lockBody, rules: lockBody.rules.filter((x) => x.type !== 'deletion') }
      await put(ctx, 'PUT', `${ctx.repoPath}/rulesets/${c.rulesets.old}`, noDelete)
      if (mainCoversOld) {
        const open = clone(mainBody)
        open.conditions.ref_name.include = includes(mainBody).filter((x) => x !== oldRef)
        await put(ctx, 'PUT', `${ctx.repoPath}/rulesets/${c.rulesets.main}`, open)
      }
      mark('final-window', 'done')
    }
    try {
      await pinned(ctx, pin)
      await put(ctx, 'DELETE', `${ctx.repoPath}/git/refs/heads/${c.oldBranch}`)
      if ((await refSha(ctx, `heads/${c.oldBranch}`)) !== null)
        fail('readback-mismatch', `${c.oldBranch} still exists after the delete`)
      mark('delete-ref', 'done')
    } catch (e) {
      // The ref is intact: put the deletion rule back so no window stays open, then hold for the owner.
      let restored = 'restored'
      try {
        await put(ctx, 'PUT', `${ctx.repoPath}/rulesets/${c.rulesets.old}`, lockBody)
        if (mainCoversOld) await put(ctx, 'PUT', `${ctx.repoPath}/rulesets/${c.rulesets.main}`, mainBody)
        journal(ctx, { step: 'retire:final-window', status: 'restored' })
      } catch {
        restored = 'NOT restored: the deletion rule is still off, owner recovery needed'
      }
      throw new OwnerError(e.code ?? 'retire-failed', `${redact(e.message)}; deletion protection ${restored}`)
    }
  }
  // Only the obsolete entries go. Everything else in the group, the environments and the rulesets stays.
  const group = await get(ctx, `orgs/${ctx.org}/actions/runner-groups/${c.runnerGroupId}`)
  const gone = legacyEntries(group, c.repo, c.oldBranch)
  const keep = group.selected_workflows.filter((e) => !gone.includes(e))
  if (gone.length) {
    await put(ctx, 'PATCH', `orgs/${ctx.org}/actions/runner-groups/${c.runnerGroupId}`, {
      restricted_to_workflows: true,
      selected_workflows: keep,
    })
  }
  if (!done('runner-entries')) mark('runner-entries', 'done')
  for (const env of c.environments) {
    const pol = (await get(ctx, `${ctx.repoPath}/environments/${env}/deployment-branch-policies`)).branch_policies
    for (const p of pol.filter((x) => x.name === c.oldBranch))
      await put(ctx, 'DELETE', `${ctx.repoPath}/environments/${env}/deployment-branch-policies/${p.id}`)
  }
  if (!done('env-policies')) mark('env-policies', 'done')
  if ((await get(ctx, `${ctx.repoPath}/rulesets/${c.rulesets.old}`, { missingOk: true })) !== null)
    await put(ctx, 'DELETE', `${ctx.repoPath}/rulesets/${c.rulesets.old}`)
  if (!done('ruleset-old')) mark('ruleset-old', 'done')
  ctx.checks = []
  await check(ctx, 'old-ref-404', async () => {
    if ((await refSha(ctx, `heads/${c.oldBranch}`)) !== null) fail('readback-mismatch', 'old ref still resolves')
  })
  await check(ctx, 'main-default-protected', async () => {
    const s = await readSettings(ctx, { oldRulesetMayBeGone: true }).catch(() =>
      fail('read-failed', 'settings read failed after retirement'),
    )
    if (s.repo.default_branch !== c.newBranch) fail('state', 'main is not the default')
    if (!mainRulesetOk(ctx, s.rulesets.main)) fail('state', 'the main ruleset is not active with the five contexts')
    if (s.group.selected_workflows.some((e) => e.endsWith(`@refs/heads/${c.oldBranch}`) && e.startsWith(`${c.repo}/`)))
      fail('state', 'an obsolete runner entry remains')
    const others = snap.group.selected_workflows.filter(
      (e) => !(e.startsWith(`${c.repo}/`) && e.endsWith(`@refs/heads/${c.oldBranch}`)),
    )
    if (!others.every((e) => s.group.selected_workflows.includes(e)))
      fail('state', 'an unrelated runner entry was lost')
  })
  await check(ctx, 'upstream-and-archive', async () => {
    if ((await refSha(ctx, `heads/${c.upstreamBranch}`)) === null) fail('state', `${c.upstreamBranch} is missing`)
    const t = await get(ctx, `${ctx.repoPath}/git/ref/tags/${c.archiveTag}`)
    if (t.object?.sha !== c.m) fail('archive-mismatch', 'the archive tag moved')
  })
  return finish(ctx, { retired: ctx.checks.every((x) => x.ok) })
}

// ---- CLI ---------------------------------------------------------------------------------------------------------------
export async function run(argv, deps = {}) {
  const [mode, ...rest] = argv
  const opt = {}
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--restore-train') opt.restoreTrain = true
    else if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[++i]
  }
  const modes = { preflight, apply, verify, rollback, 'retire-branch': retireBranch }
  if (!modes[mode] || !opt.config)
    throw new OwnerError(
      'usage',
      'usage: doop-branch-unify.mjs <preflight|apply|verify|rollback|retire-branch> --config <file> --state-dir <dir> [--adopt a,b] [--restore-train]',
    )
  const config = validateConfig(JSON.parse(readFileSync(opt.config, 'utf8')))
  const readonly = ['preflight', 'verify'].includes(mode)
  if (!readonly && !opt['state-dir']) throw new OwnerError('usage', `${mode} needs --state-dir`)
  const ctx = makeCtx({
    config,
    gh: deps.gh ?? realGh(),
    multica: deps.multica ?? realMultica(),
    stateDir: opt['state-dir'],
    readonly: readonly || (mode === 'retire-branch' && opt.dry === 'true'),
    flags: { adopt: opt.adopt?.split(',') ?? [], restoreTrain: opt.restoreTrain === true },
    now: deps.now,
  })
  ctx.digest = configDigest(config)
  ctx.mode = mode
  if (!readonly && !ctx.readonly) openState(ctx)
  return modes[mode](ctx, {})
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  run(process.argv.slice(2))
    .then((r) => {
      process.stdout.write(JSON.stringify(redact(r), null, 2) + '\n')
      process.exit(r.ok === false ? 1 : 0)
    })
    .catch((e) => {
      process.stderr.write(`doop-branch-unify: ${e instanceof OwnerError ? `${e.code}: ` : ''}${redact(e.message)}\n`)
      process.exit(e.code === 'usage' ? 64 : 1)
    })
}
