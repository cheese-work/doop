// CHE-11272: the owner-command wrapper (scripts/doop-branch-unify.mjs) against an in-memory GitHub and Multica
// (tests/support/fakeGithub.ts). Nothing here runs a real `gh` or `multica` write; the two executor tests use fake
// scripts. Proof level: the real wrapper code, run through its `run()` entry, over a fake service.
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// Each test runs the whole wrapper over a fake service; a loaded X99 can pass the 5 s default.
vi.setConfig({ testTimeout: 30_000 })
import {
  fakeGh,
  fakeMultica,
  makeWorld,
  baseConfig,
  writesOf,
  type Call,
  M,
  U,
  V,
  STRANGER,
  OLD_TIP_A,
  REPO,
} from './support/fakeGithub'
// @ts-expect-error plain .mjs script, no type declarations
import { OwnerError, redact, realGh, realMultica, run, validateConfig } from '../scripts/doop-branch-unify.mjs'

type World = ReturnType<typeof makeWorld>
type Cfg = ReturnType<typeof baseConfig>
type Check = { name: string; ok: boolean; code?: string }
type Result = { ok?: boolean; checks: Check[]; writes: string[]; notes: string[]; applied?: boolean; retired?: boolean }

const MAIN_RS = 26093168
const OLD_RS = 27606881
const NOW = () => '2026-12-07T00:00:00.000Z'

class Rig {
  w: World = makeWorld()
  cfg: Cfg = baseConfig()
  dir = mkdtempSync(join(tmpdir(), 'unify-'))
  gh = fakeGh(this.w)
  multica = fakeMultica(this.w)
  stateDir = join(this.dir, 'state')

  async run(
    mode: string,
    extra: string[] = [],
    over: { cfg?: Cfg; state?: string; multica?: (a: string[]) => unknown } = {},
  ): Promise<Result> {
    const file = join(this.dir, 'approval.json')
    writeFileSync(file, JSON.stringify(over.cfg ?? this.cfg))
    return run([mode, '--config', file, '--state-dir', over.state ?? this.stateDir, ...extra], {
      gh: this.gh,
      multica: over.multica ?? this.multica,
      now: NOW,
    })
  }
  gets = () => this.w.calls.filter((c: Call) => c.method === 'GET').length
  ghWrites = () => writesOf(this.w).map((c) => `${c.method} ${c.path}`)
  resourceUpdates = () => this.w.mcalls.filter((a: string[]) => a[2] === 'update')
  noWrites() {
    expect(writesOf(this.w)).toEqual([])
    expect(this.resourceUpdates()).toEqual([])
  }
  file = (n: string) => join(this.stateDir, n)
}

const failed = (r: Result) => r.checks.filter((c) => !c.ok).map((c) => c.name)
const rig = () => new Rig()
const R = `repos/${REPO}`

// The writes a clean Step 5 makes, in the order the plan fixes. The default flips and the lock follows at once.
const APPLY_WRITES = [
  `PATCH ${R}/actions/variables/DOOP_DEPLOY_TRAIN`,
  `POST ${R}/git/refs`,
  'PATCH orgs/cheese-work/actions/runner-groups/11',
  `POST ${R}/environments/c00-doop/deployment-branch-policies`,
  `POST ${R}/environments/ghcr/deployment-branch-policies`,
  `PUT ${R}/rulesets/${MAIN_RS}`,
  `PATCH ${R}/git/refs/heads/main`,
  `PATCH ${R}`,
  `PUT ${R}/rulesets/${OLD_RS}`,
]

describe('validateConfig', () => {
  const bad: Array<[string, (c: Cfg) => void]> = [
    ['repo is not owner/name', (c) => (c.repo = 'doop')],
    ['old branch has refs/ prefix', (c) => (c.oldBranch = 'refs/heads/cheese/main')],
    ['new branch is empty', (c) => (c.newBranch = '')],
    ['both branches are the same', (c) => (c.newBranch = c.oldBranch)],
    ['U is short', (c) => (c.u = 'abc')],
    ['M is not hex', (c) => (c.m = 'z'.repeat(40))],
    ['old tips omit M', (c) => (c.oldTips = [OLD_TIP_A])],
    ['archive tag is outside archive/', (c) => (c.archiveTag = 'v1')],
    ['runner group id is a string', (c) => (c.runnerGroupId = '11' as unknown as number)],
    ['no environments', (c) => (c.environments = [])],
    ['ruleset ids missing', (c) => (c.rulesets = { main: 1 } as unknown as Cfg['rulesets'])],
    ['no project resource', (c) => (c.project = { id: 'x' } as unknown as Cfg['project'])],
    ['no parent issue', (c) => (c.parentIssue = '')],
    ['no approvals', (c) => (c.approvals = { cheeseFinalReview: 'x' } as unknown as Cfg['approvals'])],
    ['bots are not a list', (c) => (c.mergeBotActorIds = 'x' as unknown as string[])],
  ]
  it.each(bad)('refuses: %s', (_name, mutate) => {
    const c = baseConfig()
    mutate(c)
    expect(() => validateConfig(c)).toThrow(OwnerError)
  })
  it('accepts the reviewed shape', () => {
    expect(validateConfig(baseConfig()).repo).toBe(REPO)
  })
})

describe('preflight', () => {
  it('passes on the plan state and writes nothing', async () => {
    const r = rig()
    const out = await r.run('preflight')
    expect(failed(out)).toEqual([])
    expect(out.ok).toBe(true)
    expect(out.checks.map((c) => c.name)).toEqual([
      'access',
      'refs',
      'ancestry',
      'archive',
      'd1-receipt',
      'd2-receipt',
      'recorded-health-digest-marker',
      'delivery_stop',
      'train-switch',
      'd2-idle',
      'settings-shape',
    ])
    r.noWrites()
    expect(existsSync(r.stateDir)).toBe(false)
  })

  const cases: Array<[string, string, (r: Rig) => void]> = [
    ['cheese/main moved off U', 'refs', (r) => (r.w.refs['heads/cheese/main'] = V)],
    ['main is not the audited M', 'refs', (r) => (r.w.refs['heads/main'] = STRANGER)],
    ['an old tip is not an ancestor of U', 'ancestry', (r) => (r.cfg.oldTips = [M, STRANGER])],
    ['the archive tag points elsewhere', 'archive', (r) => (r.w.tags[r.cfg.archiveTag] = V)],
    ['no D1 run for U', 'd1-receipt', (r) => (r.w.runs.image = [])],
    [
      'the D1 run was on another branch',
      'd1-receipt',
      (r) => (r.w.runs.image = [{ id: 1, head_sha: U, head_branch: 'feature', conclusion: 'success' }]),
    ],
    ['D1 did not conclude success', 'd1-receipt', (r) => (r.w.runs.image[0].conclusion = 'failure')],
    ['no D2 deployment record', 'd2-receipt', (r) => (r.w.deployments = [])],
    ['the D2 deployment is not success', 'd2-receipt', (r) => (r.w.deploymentState = 'failure')],
    ['the recorded health is false', 'recorded-health-digest-marker', (r) => (r.cfg.receipt.health = false)],
    ['the recorded digest is malformed', 'recorded-health-digest-marker', (r) => (r.cfg.receipt.digest = 'sha256:abc')],
    ['the marker receipt is missing', 'recorded-health-digest-marker', (r) => (r.cfg.receipt.marker = false)],
    [
      'delivery_stop is set on the parent',
      'delivery_stop',
      (r) => (r.w.parentIssue.metadata.delivery_stop = 'stopped by CHE-1'),
    ],
    ['the train switch is unreadable', 'train-switch', (r) => (r.w.variable.value = 'maybe')],
    ['a D2 run is queued', 'd2-idle', (r) => (r.w.d2Counts.queued = 1)],
    ['a D2 run is waiting', 'd2-idle', (r) => (r.w.d2Counts.waiting = 2)],
    ['the D2 count is missing', 'd2-idle', (r) => (r.w.d2Counts.pending = undefined)],
    ['the token is not an admin', 'access', (r) => (r.w.repo.permissions.admin = false)],
    ['the default branch is already main', 'access', (r) => (r.w.repo.default_branch = 'main')],
    [
      'the merge bot may bypass the old-branch lock',
      'settings-shape',
      (r) => (r.w.rulesets[OLD_RS].bypass_actors = [{ actor_id: 999, actor_type: 'Integration' }]),
    ],
    [
      'the main ruleset lost its pull_request rule',
      'settings-shape',
      (r) =>
        (r.w.rulesets[MAIN_RS].rules = r.w.rulesets[MAIN_RS].rules.filter(
          (x: { type: string }) => x.type !== 'pull_request',
        )),
    ],
    ['the runner group is not restricted', 'settings-shape', (r) => (r.w.group.restricted_to_workflows = false)],
    ['an environment has no old-branch policy', 'settings-shape', (r) => (r.w.envs.ghcr = [])],
  ]
  it.each(cases)('fails when %s', async (_n, check, mutate) => {
    const r = rig()
    mutate(r)
    const out = await r.run('preflight')
    expect(out.ok).toBe(false)
    expect(failed(out)).toContain(check)
    r.noWrites()
  })

  it('fails on an inaccessible read (403) instead of passing', async () => {
    const r = rig()
    r.w.fail.push((c: Call) => (c.path.includes('/deployments') ? { status: 403, body: { message: 'no' } } : undefined))
    const out = await r.run('preflight')
    expect(failed(out)).toContain('d2-receipt')
    r.noWrites()
  })

  it('fails on an empty read body', async () => {
    const r = rig()
    r.w.fail.push((c: Call) => (c.path.endsWith('/DOOP_DEPLOY_TRAIN') ? { status: 200, body: null } : undefined))
    const out = await r.run('preflight')
    expect(out.checks.find((c) => c.name === 'train-switch')).toMatchObject({ ok: false, code: 'empty-read' })
  })

  it('fails on an empty resource list', async () => {
    const r = rig()
    const out = await r.run('preflight', [], { multica: (a) => (a[0] === 'project' ? [] : r.multica(a)) })
    expect(out.checks.find((c) => c.name === 'settings-shape')).toMatchObject({ ok: false, code: 'empty-read' })
  })
})

describe('apply', () => {
  it('writes in the plan order, forward only, and reads everything back', async () => {
    const r = rig()
    const out = await r.run('apply')
    expect(failed(out)).toEqual([])
    expect(out.ok).toBe(true)
    expect(out.applied).toBe(true)
    expect(r.ghWrites()).toEqual(APPLY_WRITES)
    // main is fast-forwarded without force, never reset
    const ff = writesOf(r.w).find((c) => c.path.endsWith('/git/refs/heads/main'))
    expect(ff?.body).toEqual({ sha: U, force: false })
    expect(r.resourceUpdates()).toEqual([
      [
        'project',
        'resource',
        'update',
        r.cfg.project.id,
        r.cfg.project.resourceId,
        '--ref',
        'main',
        '--default-branch-hint',
        'main',
        '--output',
        'json',
      ],
    ])
    // end state
    expect(r.w.repo.default_branch).toBe('main')
    expect(r.w.refs['heads/main']).toBe(U)
    expect(r.w.refs['heads/cheese/main']).toBe(U)
    expect(r.w.tags[r.cfg.archiveTag]).toBe(M)
    expect(r.w.variable.value).toBe('off')
    expect(r.w.resource.ref).toBe('main')
    expect(r.w.rulesets[OLD_RS].rules.map((x: { type: string }) => x.type)).toEqual([
      'deletion',
      'non_fast_forward',
      'update',
    ])
    const main = r.w.rulesets[MAIN_RS]
    expect(main.enforcement).toBe('active')
    expect(main.conditions.ref_name.include).toEqual(['refs/heads/cheese/main', 'refs/heads/main'])
    const ctxs = main.rules
      .find((x: { type: string }) => x.type === 'required_status_checks')
      .parameters.required_status_checks.map((x: { context: string }) => x.context)
    expect(ctxs).toEqual(['commit-message', 'typecheck', 'lint', 'build', 'tests'])
    expect(main.rules.map((x: { type: string }) => x.type)).toEqual(
      expect.arrayContaining(['deletion', 'non_fast_forward', 'pull_request']),
    )
    for (const env of r.cfg.environments)
      expect(r.w.envs[env].map((p: { name: string }) => p.name)).toEqual(['cheese/main', 'main'])
  })

  it('keeps legacy runner entries and other repositories untouched', async () => {
    const r = rig()
    const before = [...r.w.group.selected_workflows]
    await r.run('apply')
    const after: string[] = r.w.group.selected_workflows
    for (const e of before) expect(after).toContain(e)
    expect(after).toContain(`${REPO}/.github/workflows/cd-deploy.yml@refs/heads/main`)
    expect(after).toContain(`${REPO}/.github/workflows/image.yml@refs/heads/main`)
    expect(after.filter((e) => e.endsWith('@refs/heads/main'))).toHaveLength(2)
    expect(after).not.toContain('other-org/other-repo/.github/workflows/deploy.yml@refs/heads/main')
    expect(after).not.toContain(`${REPO}-sibling/.github/workflows/x.yml@refs/heads/main`)
  })

  it('saves a private snapshot first and a journal, with no secret in either', async () => {
    const r = rig()
    const out = await r.run('apply')
    const snap = r.file('snapshot-before.json')
    expect(statSync(snap).mode & 0o777).toBe(0o600)
    const text = readFileSync(snap, 'utf8')
    expect(JSON.parse(text).rulesets.old.rules.map((x: { type: string }) => x.type)).toEqual([
      'deletion',
      'non_fast_forward',
    ])
    expect(JSON.parse(text).refs).toEqual({ 'cheese/main': U, main: M })
    const journal = readFileSync(r.file('journal.jsonl'), 'utf8')
    expect(journal.trim().split('\n').length).toBeGreaterThanOrEqual(2 * APPLY_WRITES.length)
    for (const blob of [text, journal, JSON.stringify(out)]) {
      expect(blob).not.toMatch(/ghp_[A-Za-z0-9]+/)
    }
    // the snapshot predates every write: its train value is the original one
    expect(JSON.parse(text).train).toBe('on')
  })

  it('is idempotent: a second run writes nothing', async () => {
    const r = rig()
    await r.run('apply')
    const writes = writesOf(r.w).length
    const out = await r.run('apply')
    expect(out.ok).toBe(true)
    expect(writesOf(r.w).length).toBe(writes)
    expect(out.writes).toEqual([])
    expect(r.resourceUpdates()).toHaveLength(1)
  })

  it('stops with zero writes when preflight fails', async () => {
    const r = rig()
    r.w.deploymentState = 'failure'
    const out = await r.run('apply')
    expect(out).toMatchObject({ ok: false, applied: false })
    r.noWrites()
    expect(existsSync(r.file('snapshot-before.json'))).toBe(false)
  })

  it('refuses a prior state the journal never recorded, with zero writes, until it is adopted', async () => {
    const r = rig()
    const rs = r.w.rulesets[MAIN_RS]
    rs.enforcement = 'active'
    rs.conditions.ref_name.include.push('refs/heads/main')
    rs.rules.find((x: { type: string }) => x.type === 'required_status_checks').parameters.required_status_checks = [
      'commit-message',
      'typecheck',
      'lint',
      'build',
      'tests',
    ].map((context) => ({ context }))
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'unrecorded-prior-state' })
    r.noWrites()
    const out = await r.run('apply', ['--adopt', 'ruleset-main'])
    expect(out.ok).toBe(true)
    expect(r.ghWrites()).not.toContain(`PUT ${R}/rulesets/${MAIN_RS}`)
    expect(r.ghWrites()).toContain(`PUT ${R}/rulesets/${OLD_RS}`)
  })

  it('refuses a partial prior state (neither snapshot nor target) with zero writes', async () => {
    const r = rig()
    let down = true
    r.w.fail.push((c: Call) =>
      down && c.method === 'PUT' && c.path === `${R}/rulesets/${MAIN_RS}`
        ? { status: 500, body: { message: 'boom' } }
        : undefined,
    )
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'write-failed' })
    down = false
    // someone removes one of the two entries the first run added: neither the snapshot nor the target
    r.w.group.selected_workflows = r.w.group.selected_workflows.filter(
      (e: string) => !e.endsWith('image.yml@refs/heads/main'),
    )
    const before = writesOf(r.w).length
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'partial-prior-state' })
    expect(writesOf(r.w).length).toBe(before)
  })

  it('resumes after an injected write failure and writes only what is left', async () => {
    const r = rig()
    let down = true
    r.w.fail.push((c: Call) =>
      down && c.method === 'PATCH' && c.path === R ? { status: 500, body: { message: 'boom' } } : undefined,
    )
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'write-failed' })
    expect(r.ghWrites()).toEqual(APPLY_WRITES.slice(0, 8))
    expect(r.w.repo.default_branch).toBe('cheese/main')
    down = false
    const before = writesOf(r.w).length
    const out = await r.run('apply')
    expect(out.ok).toBe(true)
    expect(out.writes).toEqual([`PATCH ${R}`, `PUT ${R}/rulesets/${OLD_RS}`, 'multica project resource update'])
    expect(writesOf(r.w).length - before).toBe(2)
    expect(r.w.repo.default_branch).toBe('main')
  })

  it('refuses to resume over an external change to a step it already wrote', async () => {
    const r = rig()
    r.w.fail.push((c: Call) => (c.method === 'PATCH' && c.path === R ? { status: 500, body: null } : undefined))
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'write-failed' })
    r.w.fail.length = 0
    // someone drops two of the five required contexts by hand
    const rs = r.w.rulesets[MAIN_RS]
    rs.rules.find((x: { type: string }) => x.type === 'required_status_checks').parameters.required_status_checks = [
      { context: 'tests' },
    ]
    const before = writesOf(r.w).length
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'partial-prior-state' })
    expect(writesOf(r.w).length).toBe(before)
  })

  it('aborts when D2 becomes busy right after the first write', async () => {
    const r = rig()
    r.w.afterWrite = (n: number, w: World) => {
      if (n === 1) w.d2Counts.queued = 1
    }
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'd2-busy' })
    expect(r.ghWrites()).toEqual(APPLY_WRITES.slice(0, 1))
  })

  it('aborts and re-pins when cheese/main moves between the writes', async () => {
    const r = rig()
    r.w.afterWrite = (n: number, w: World) => {
      if (n === 6) w.refs['heads/cheese/main'] = V
    }
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'ref-moved' })
    expect(r.w.refs['heads/main']).toBe(M)
    expect(r.w.repo.default_branch).toBe('cheese/main')
    expect(r.ghWrites()).toEqual(APPLY_WRITES.slice(0, 6))
  })

  it('aborts when main moves between the writes', async () => {
    const r = rig()
    r.w.afterWrite = (n: number, w: World) => {
      if (n === 6) w.refs['heads/main'] = STRANGER
    }
    await expect(r.run('apply')).rejects.toThrow(OwnerError)
    expect(r.w.refs['heads/main']).toBe(STRANGER)
    expect(r.ghWrites()).toEqual(APPLY_WRITES.slice(0, 6))
  })

  it('fails on a write that does not read back', async () => {
    const r = rig()
    r.w.ignore.push((c: Call) => c.method === 'PATCH' && c.path.endsWith('/git/refs/heads/main'))
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'readback-mismatch' })
    expect(r.w.repo.default_branch).toBe('cheese/main')
  })

  it('never moves main to a non-fast-forward target', async () => {
    const r = rig()
    r.w.refs['heads/main'] = STRANGER
    r.w.parent[STRANGER] = M
    const out = await r.run('apply')
    expect(out).toMatchObject({ ok: false, applied: false })
    expect(failed(out)).toContain('refs')
    r.noWrites()
  })

  it('reports inactive org protection after a clean apply', async () => {
    const r = rig()
    r.w.orgRulesets = [{ id: 5, enforcement: 'evaluate', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'] } } }]
    const out = await r.run('apply')
    expect(out.ok).toBe(false)
    expect(failed(out)).toEqual(['org-default-branch-protection'])
  })

  it('fails when the lock does not take, and when it has no update rule', async () => {
    const r = rig()
    r.w.ignore.push((c: Call) => c.method === 'PUT' && c.path.endsWith(`/rulesets/${OLD_RS}`))
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'readback-mismatch' })
    const v = await r.run('verify')
    expect(failed(v)).toEqual(expect.arrayContaining(['old-branch-lock', 'project-resource']))
  })

  it('holds at a partial state when the resource update fails, then rolls back to the snapshot', async () => {
    const r = rig()
    r.w.multicaFail = (a: string[]) => (a[2] === 'update' ? new OwnerError('multica-failed', 'exit 1') : undefined)
    await expect(r.run('apply')).rejects.toMatchObject({ code: 'multica-failed' })
    expect(r.w.repo.default_branch).toBe('main')
    expect(r.w.rulesets[OLD_RS].rules.some((x: { type: string }) => x.type === 'update')).toBe(true)

    const original = makeWorld()
    const before = writesOf(r.w).length
    const out = await r.run('rollback')
    expect(out.ok).toBe(true)
    expect(r.w.repo.default_branch).toBe('cheese/main')
    expect(r.w.rulesets[OLD_RS].rules).toEqual(original.rulesets[OLD_RS].rules)
    expect(r.w.rulesets[MAIN_RS].enforcement).toBe('evaluate')
    expect(r.w.rulesets[MAIN_RS].conditions).toEqual(original.rulesets[MAIN_RS].conditions)
    // never resets a ref, never touches the train without the flag
    expect(
      writesOf(r.w)
        .slice(before)
        .some((c) => c.path.includes('/git/refs')),
    ).toBe(false)
    expect(r.w.refs['heads/main']).toBe(U)
    expect(r.w.variable.value).toBe('off')
    expect(out.notes.join(' ')).toMatch(/--restore-train/)
  })
})

describe('rollback', () => {
  it('restores the train only when asked', async () => {
    const r = rig()
    await r.run('apply')
    const out = await r.run('rollback', ['--restore-train'])
    expect(out.ok).toBe(true)
    expect(r.w.variable.value).toBe('on')
    expect(r.w.repo.default_branch).toBe('cheese/main')
    expect(r.w.resource.ref).toBe('cheese/main')
    expect(r.w.resource.default_branch_hint).toBe('cheese/main')
    // additive entries stay
    expect(r.w.tags[r.cfg.archiveTag]).toBe(M)
    expect(r.w.envs.ghcr.map((p: { name: string }) => p.name)).toContain('main')
  })

  it('is forward only once main has moved past U: zero writes', async () => {
    const r = rig()
    await r.run('apply')
    r.w.refs['heads/main'] = V
    const before = writesOf(r.w).length
    await expect(r.run('rollback')).rejects.toMatchObject({ code: 'forward-only' })
    expect(writesOf(r.w).length).toBe(before)
    expect(r.w.repo.default_branch).toBe('main')
  })

  it('refuses without a snapshot, and under a different approval file', async () => {
    const r = rig()
    await expect(r.run('rollback')).rejects.toMatchObject({ code: 'no-snapshot' })
    await r.run('apply')
    const other = { ...r.cfg, environments: ['c00-doop'] }
    await expect(r.run('rollback', [], { cfg: other })).rejects.toMatchObject({ code: 'config-changed' })
  })

  it('does not write a ref and leaves the old lock alone if rolled back twice', async () => {
    const r = rig()
    await r.run('apply')
    await r.run('rollback')
    const before = writesOf(r.w).length
    const again = await r.run('rollback')
    expect(again.ok).toBe(true)
    expect(writesOf(r.w).length).toBe(before)
  })
})

describe('verify', () => {
  it('passes after apply and writes nothing', async () => {
    const r = rig()
    await r.run('apply')
    const before = writesOf(r.w).length
    const out = await r.run('verify')
    expect(failed(out)).toEqual([])
    expect(writesOf(r.w).length).toBe(before)
  })

  it('names every unmet readback before apply', async () => {
    const r = rig()
    const out = await r.run('verify')
    expect(failed(out)).toEqual(
      expect.arrayContaining([
        'default-branch',
        'main==U',
        'old-branch-lock',
        'main-ruleset',
        'runner-group-both-branches',
        'project-resource',
        'archive-tag',
        'train-off',
      ]),
    )
    r.noWrites()
  })

  it('fails visibly on an unreadable setting', async () => {
    const r = rig()
    r.w.fail.push((c: Call) => (c.path.includes('/runner-groups/') ? { status: 403, body: null } : undefined))
    const out = await r.run('verify')
    expect(out.checks).toEqual([expect.objectContaining({ name: 'settings-read', ok: false })])
  })
})

// ---- retire-branch (Step 9) -----------------------------------------------------------------------------------------
async function merged(): Promise<Rig> {
  const r = rig()
  await r.run('apply')
  // V merged into main; the old branch stays locked at U
  r.w.refs['heads/main'] = V
  r.cfg = { ...r.cfg, retire: { oldTip: U, mainTip: V, approval: 'comment-9' } } as Cfg
  r.stateDir = join(r.dir, 'retire-state')
  return r
}

describe('retire-branch', () => {
  it('proves, opens the final window, deletes, removes only obsolete entries and reads back', async () => {
    const r = await merged()
    const before = writesOf(r.w).length
    const out = await r.run('retire-branch')
    expect(failed(out)).toEqual([])
    expect(out.retired).toBe(true)
    expect(r.w.refs['heads/cheese/main']).toBeUndefined()
    expect(r.w.refs['heads/main']).toBe(V)
    expect(r.w.refs['heads/upstream-main']).toBeDefined()
    expect(r.w.tags[r.cfg.archiveTag]).toBe(M)
    expect(
      writesOf(r.w)
        .slice(before)
        .map((c) => `${c.method} ${c.path}`),
    ).toEqual([
      `PUT ${R}/rulesets/${OLD_RS}`,
      `PUT ${R}/rulesets/${MAIN_RS}`,
      `DELETE ${R}/git/refs/heads/cheese/main`,
      'PATCH orgs/cheese-work/actions/runner-groups/11',
      `DELETE ${R}/environments/c00-doop/deployment-branch-policies/1`,
      `DELETE ${R}/environments/ghcr/deployment-branch-policies/2`,
      `DELETE ${R}/rulesets/${OLD_RS}`,
    ])
    const group: string[] = r.w.group.selected_workflows
    expect(group.filter((e) => e.startsWith(`${REPO}/`) && e.endsWith('@refs/heads/cheese/main'))).toEqual([])
    expect(group).toContain('other-org/other-repo/.github/workflows/deploy.yml@refs/heads/cheese/main')
    expect(group).toContain(`${REPO}-sibling/.github/workflows/x.yml@refs/heads/cheese/main`)
    expect(group).toContain(`${REPO}/.github/workflows/cd-deploy.yml@refs/heads/main`)
    expect(r.w.rulesets[MAIN_RS].enforcement).toBe('active')
  })

  const refusals: Array<[string, string, (r: Rig) => void]> = [
    [
      'the old branch holds an old-only commit',
      'old-tip-is-ancestor-of-main',
      (r) => {
        const x = 'c'.repeat(40)
        r.w.parent[x] = U
        r.w.refs['heads/cheese/main'] = x
        r.cfg.retire = { oldTip: x, mainTip: V, approval: 'a' }
      },
    ],
    ['the update lock is missing', 'old-branch-lock', (r) => (r.w.rulesets[OLD_RS].rules = [{ type: 'deletion' }])],
    ['the update lock is inactive', 'old-branch-lock', (r) => (r.w.rulesets[OLD_RS].enforcement = 'evaluate')],
    ['an open PR still targets the old branch', 'no-open-prs', (r) => (r.w.pulls = [{ number: 7 }])],
    ['the archive tag is not at M', 'archive-reaches-M', (r) => (r.w.tags[r.cfg.archiveTag] = V)],
    ['the old tip moved after approval', 'tips', (r) => (r.w.refs['heads/cheese/main'] = V)],
    ['main moved after approval', 'tips', (r) => (r.w.refs['heads/main'] = STRANGER)],
    ['main is not the default', 'default-branch', (r) => (r.w.repo.default_branch = 'cheese/main')],
    ['upstream-main is gone', 'upstream-branch', (r) => delete r.w.refs['heads/upstream-main']],
  ]
  it.each(refusals)('refuses with zero writes when %s', async (_n, check, mutate) => {
    const r = await merged()
    mutate(r)
    const before = writesOf(r.w).length
    const out = await r.run('retire-branch')
    expect(out.retired).toBe(false)
    expect(failed(out)).toContain(check)
    expect(writesOf(r.w).length).toBe(before)
    expect(r.w.refs['heads/main']).toBeDefined()
  })

  it('fails on a failed pull-request read instead of treating it as empty', async () => {
    const r = await merged()
    r.w.fail.push((c: Call) => (c.path.includes('/pulls') ? { status: 500, body: null } : undefined))
    const out = await r.run('retire-branch')
    expect(failed(out)).toContain('no-open-prs')
  })

  it('needs an approved retire block', async () => {
    const r = await merged()
    r.cfg = { ...r.cfg, retire: { oldTip: 'x', mainTip: V, approval: '' } } as unknown as Cfg
    await expect(r.run('retire-branch')).rejects.toMatchObject({ code: 'config' })
  })

  it('--dry true proves and writes nothing', async () => {
    const r = await merged()
    const before = writesOf(r.w).length
    const out = await r.run('retire-branch', ['--dry', 'true'])
    expect(out.ok).toBe(true)
    expect(writesOf(r.w).length).toBe(before)
    expect(r.w.refs['heads/cheese/main']).toBe(U)
    expect(existsSync(r.file('retire-before.json'))).toBe(false)
  })

  it('puts the deletion rule back when the delete fails, and keeps the branch', async () => {
    const r = await merged()
    r.w.fail.push((c: Call) =>
      c.method === 'DELETE' && c.path.endsWith('/git/refs/heads/cheese/main') ? { status: 500, body: null } : undefined,
    )
    await expect(r.run('retire-branch')).rejects.toThrow(/deletion protection restored/)
    expect(r.w.refs['heads/cheese/main']).toBe(U)
    expect(r.w.rulesets[OLD_RS].rules.map((x: { type: string }) => x.type)).toEqual([
      'deletion',
      'non_fast_forward',
      'update',
    ])
  })

  it('says so when the deletion rule could not be put back', async () => {
    const r = await merged()
    let n = 0
    r.w.fail.push((c: Call) => {
      if (c.method === 'DELETE' && c.path.endsWith('/git/refs/heads/cheese/main')) return { status: 500, body: null }
      if (c.method === 'PUT' && c.path.endsWith(`/rulesets/${OLD_RS}`) && ++n === 2) return { status: 500, body: null }
      return undefined
    })
    await expect(r.run('retire-branch')).rejects.toThrow(/NOT restored/)
  })

  it('resumes after the ref is gone without redoing the delete or the proofs', async () => {
    const r = await merged()
    let down = true
    r.w.fail.push((c: Call) =>
      down && c.method === 'DELETE' && c.path.endsWith(`/rulesets/${OLD_RS}`) ? { status: 500, body: null } : undefined,
    )
    await expect(r.run('retire-branch')).rejects.toMatchObject({ code: 'write-failed' })
    expect(r.w.refs['heads/cheese/main']).toBeUndefined()
    down = false
    const before = writesOf(r.w).length
    const out = await r.run('retire-branch')
    expect(out.retired).toBe(true)
    expect(
      writesOf(r.w)
        .slice(before)
        .map((c) => `${c.method} ${c.path}`),
    ).toEqual([`DELETE ${R}/rulesets/${OLD_RS}`])
  })
})

describe('redaction', () => {
  it('masks sensitive keys and token-shaped strings', () => {
    const out = redact({
      note: 'see ghp_abcdefghijklmnop and Bearer abc.def',
      nested: [{ api_token: 'x', password: 'y', Authorization: 'z', ok: 'fine' }],
      pat: 'github_pat_11AAAA_bbbb',
    })
    expect(JSON.stringify(out)).not.toMatch(/ghp_|abc\.def|github_pat_|"x"|"y"|"z"/)
    expect(out.nested[0].ok).toBe('fine')
  })
})

// ---- real executors, against fake binaries ---------------------------------------------------------------------------
function script(dir: string, name: string, body: string): string {
  const file = join(dir, name)
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

describe('real executors', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unify-bin-'))

  it('realGh sends method, accept header and a JSON body on stdin, and parses status and body', () => {
    const log = join(dir, 'gh.log')
    const bin = script(
      dir,
      'gh-ok',
      `printf '%s\\n' "$@" > '${log}'\ncat > '${log}.stdin'\nprintf 'HTTP/2.0 201 Created\\r\\nContent-Type: application/json\\r\\n\\r\\n{"id":7}'`,
    )
    const out = realGh(bin)({ method: 'POST', path: 'repos/o/r/git/refs', body: { ref: 'refs/tags/x', sha: M } })
    expect(out).toEqual({ status: 201, body: { id: 7 } })
    expect(readFileSync(log, 'utf8').split('\n')).toEqual(
      expect.arrayContaining(['api', '-i', '-X', 'POST', 'repos/o/r/git/refs', '--input', '-']),
    )
    expect(JSON.parse(readFileSync(`${log}.stdin`, 'utf8'))).toEqual({ ref: 'refs/tags/x', sha: M })
  })

  it('realGh keeps a non-2xx status and does not throw', () => {
    const bin = script(dir, 'gh-404', `printf 'HTTP/2.0 404 Not Found\\r\\n\\r\\n{"message":"Not Found"}'`)
    expect(realGh(bin)({ method: 'GET', path: 'repos/o/r/git/ref/tags/none' })).toEqual({
      status: 404,
      body: { message: 'Not Found' },
    })
  })

  it('realGh answers status 0 when the binary cannot start, and null for an unparseable body', () => {
    expect(realGh(join(dir, 'missing'))({ method: 'GET', path: 'x' })).toEqual({ status: 0, body: null })
    const bin = script(dir, 'gh-html', `printf 'HTTP/2.0 200 OK\\r\\n\\r\\n<html>'`)
    expect(realGh(bin)({ method: 'GET', path: 'x' })).toEqual({ status: 200, body: null })
  })

  it('realMultica parses JSON, and refuses a failed or empty answer', () => {
    expect(realMultica(script(dir, 'm-ok', `printf '{"id":"p"}'`))(['issue', 'get', 'x'])).toEqual({ id: 'p' })
    expect(() => realMultica(script(dir, 'm-fail', 'exit 3'))(['issue', 'get', 'x'])).toThrow(/exited 3/)
    expect(() => realMultica(script(dir, 'm-empty', 'printf ""'))(['issue', 'get', 'x'])).toThrow(/no JSON/)
  })
})

describe('command line', () => {
  it('rejects a missing mode, a missing config and a missing state dir with the usage code', async () => {
    await expect(run([])).rejects.toMatchObject({ code: 'usage' })
    await expect(run(['apply'])).rejects.toMatchObject({ code: 'usage' })
    await expect(run(['nope', '--config', 'x'])).rejects.toMatchObject({ code: 'usage' })
    const r = rig()
    const file = join(r.dir, 'approval.json')
    writeFileSync(file, JSON.stringify(r.cfg))
    await expect(run(['apply', '--config', file], { gh: r.gh, multica: r.multica })).rejects.toMatchObject({
      code: 'usage',
    })
  })

  it('exits 64 on a usage error and prints no secret', () => {
    const res = spawnSync(process.execPath, ['scripts/doop-branch-unify.mjs'], { encoding: 'utf8' })
    expect(res.status).toBe(64)
    expect(res.stderr).toMatch(/usage/)
  })

  it('exits 1 with a redacted message on a refused config', () => {
    const dir = mkdtempSync(join(tmpdir(), 'unify-cli-'))
    const cfg = join(dir, 'a.json')
    writeFileSync(cfg, JSON.stringify({ ...baseConfig(), u: 'ghp_notasha' }))
    const res = spawnSync(process.execPath, ['scripts/doop-branch-unify.mjs', 'preflight', '--config', cfg], {
      encoding: 'utf8',
    })
    expect(res.status).toBe(1)
    expect(res.stderr).not.toMatch(/ghp_/)
  })
})
