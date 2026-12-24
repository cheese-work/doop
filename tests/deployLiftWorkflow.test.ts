import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/* Text assertions on the `lift` job of `cd-deploy.yml` (CHE-5551, train S3b, plan CHE-5474 C-10.7; folded into the one
   workflow the C00 runner group allows, CHE-10091): dispatch only, one C00 job under the deploy lock, authorized by the
   dispatcher being the repository owner (RC-339: no GitHub Environment approval, which a private repo on GitHub Team
   cannot enforce, and no approvals API), no human-typed command, no value inlined into a script. */
const deploy = readFileSync('.github/workflows/cd-deploy.yml', 'utf8')

/* The text of one top-level job, up to the next job or end of file. */
function job(wf: string, name: string): string {
  const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z0-9-]*:\\n|(?![\\s\\S]))`, 'm').exec(wf)
  if (!m?.[1]) throw new Error(`no job ${name}`)
  return m[1]
}
const lift = job(deploy, 'lift')
const admit = job(deploy, 'lift-admit')
const on = /^on:\n([\s\S]*?)(?=^\S)/m.exec(deploy)?.[1] ?? ''

/* The text of one step, by its `name:`, up to the next step. */
function step(name: string): string {
  const parts = lift.split(/^ {6}- /m)
  const hit = parts.find((p) => p.startsWith(`name: ${name}\n`) || p.includes(`\n          name: ${name}\n`))
  if (!hit) throw new Error(`no step ${name}`)
  return hit
}
const stepNames = [...lift.matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1] ?? '')

describe('cd-deploy.yml lift mode: triggers', () => {
  it('is reached by manual dispatch with mode lift, never by the schedule', () => {
    expect(deploy).toMatch(/^# ci-policy: class=deploy$/m)
    expect(on).toMatch(/^ {6}mode:[\s\S]*?^ {10}- lift$/m)
    expect(lift).toMatch(/^ {4}if: .*github\.event_name == 'workflow_dispatch'.*inputs\.mode == 'lift'/m)
  })

  it('takes no lift input: the owner dispatching the run is the authorization, not an id typed into the dispatch (RC-339)', () => {
    expect(on).not.toMatch(/decision|approval/i)
  })

  it('reads contents only at workflow level', () => {
    expect(deploy).toMatch(/^permissions:\n {2}contents: read\n/m)
  })

  it('no other job runs in lift mode: the train jobs are skipped, so one dispatch is one lift', () => {
    for (const name of ['resolve', 'evidence']) expect(job(deploy, name)).toMatch(/^ {4}if: .*inputs\.mode != 'lift'/m)
    // admit, deploy, readback-delay, readback-confirm and rollback follow resolve through `needs`.
    expect(job(deploy, 'resolve')).toContain("github.repository == 'cheese-work/doop'")
  })
})

describe('cd-deploy.yml lift job', () => {
  it('runs on the C00 deploy runner, in the deploy lock group that is never cancelled', () => {
    expect(lift).toContain('runs-on: [self-hosted, cheese-c00-deploy]')
    expect(lift).toMatch(/concurrency:\n {6}group: c00-deploy-doop\n {6}cancel-in-progress: false/)
  })

  it('is one job, and it runs only in this repository, from the default branch', () => {
    const jobs = [...deploy.matchAll(/^ {2}([a-z][a-z0-9-]*):\n/gm)].map((m) => m[1])
    expect(jobs.filter((j) => j === 'lift')).toEqual(['lift'])
    expect(lift).toContain("github.repository == 'cheese-work/doop'")
    // A dispatch from a branch would run that branch's lift script: only the default branch lifts.
    expect(lift).toContain("github.ref == format('refs/heads/{0}', github.event.repository.default_branch)")
  })

  it('reads no secret, needs no environment of its own, and holds a contents-read token only', () => {
    expect(lift).not.toContain('secrets.')
    expect(lift).not.toMatch(/^ {4}environment:/m)
    expect(lift).toMatch(/^ {4}permissions:\n {6}contents: read\n(?! {6})/m)
  })

  it('is authorized by the owner alone: no dispatcher variable, no approver, no environment (RC-339)', () => {
    const code = lift.replace(/^\s*#.*$/gm, '')
    expect(code).not.toMatch(/DOOP_LIFT_DISPATCHERS|DOOP_LIFT_APPROVER|APPROVER|needs\.lift-admit\.outputs|doop-lift/)
    expect(deploy.replace(/^\s*#.*$/gm, '')).not.toMatch(
      /DOOP_LIFT_DISPATCHERS|DOOP_LIFT_APPROVER|APPROVALS_TOKEN|doop-lift/,
    )
  })

  it('never inlines an input, a variable or a secret into a script: values go through env', () => {
    for (const line of lift.split('\n').filter((l) => /^\s+run:/.test(l))) expect(line).not.toContain('${{')
    // A multi-line run block is checked as a whole.
    for (const m of lift.matchAll(/^\s+run: \|\n((?:\s{10,}.*\n?)+)/gm)) expect(m[1]).not.toContain('${{')
  })

  it('has no human-typed command: every action is a script in this repository', () => {
    const runs = [...lift.matchAll(/^\s+run: (.+)$/gm)].map((m) => m[1] ?? '')
    for (const r of runs) expect(r).toMatch(/^(node scripts\/deploy-lift\.mjs |bash deploy\/cd\/c00\.sh |\|)/)
  })

  it('does not build, pull or start anything', () => {
    expect(lift).not.toMatch(/docker (build|pull|run|compose)|npm (ci|install)|bun /)
  })
})

describe('cd-deploy.yml lift job: step order', () => {
  it('admits the dispatcher first, and the lift runs last of the C00 steps', () => {
    const at = (n: string) => stepNames.indexOf(n)
    expect(at('Admit the dispatcher')).toBeGreaterThanOrEqual(0)
    expect(at('Admit the dispatcher')).toBeLessThan(at('Sweep the compat sandboxes'))
    expect(at('Sweep the compat sandboxes')).toBeLessThan(at('Lift on C00'))
    expect(at('Lift on C00')).toBeLessThan(at('Upload the lift evidence'))
  })

  it('checks out the default branch’s code without keeping the token, before anything runs', () => {
    expect(lift).toMatch(/uses: actions\/checkout@v4\n\s+with:\n\s+persist-credentials: false/)
    expect(stepNames.indexOf('Admit the dispatcher')).toBeGreaterThan(-1)
    expect(lift.indexOf('actions/checkout@v4')).toBeLessThan(lift.indexOf('Admit the dispatcher'))
  })

  it('admits by the actor and the triggering login being the owner, before any secret is read', () => {
    const s = step('Admit the dispatcher')
    expect(s).toContain('ACTOR: ${{ github.actor }}')
    expect(s).toContain('TRIGGER: ${{ github.triggering_actor }}')
    expect(s).not.toContain('DISPATCHERS')
    expect(s).toContain('run: node scripts/deploy-lift.mjs admit')
    expect(s).not.toContain('secrets.')
  })

  it('mints no token and holds no App: the marker is a file on the C00 host (CHE-9877)', () => {
    expect(stepNames).not.toContain('Mint the marker token')
    expect(lift).not.toMatch(/create-github-app-token|DOOP_MARKER_APP|permission-actions-variables|steps\.app\./)
    expect(lift).not.toMatch(/GH_TOKEN|VARS_TOKEN|ci-app-token/)
    expect(lift).not.toContain('github.token')
  })

  it('sweeps first (C-5, C-8.5d), then lifts under the host lock with c00.sh', () => {
    expect(step('Sweep the compat sandboxes')).toContain('run: bash deploy/cd/c00.sh sweep')
    expect(step('Lift on C00')).toContain('run: bash deploy/cd/c00.sh lift')
  })

  it('gives the lift every id it checks, and no token', () => {
    const s = step('Lift on C00')
    for (const v of [
      'REPO: ${{ github.repository }}',
      'RUN_ID: ${{ github.run_id }}',
      'ACTOR: ${{ github.actor }}',
      'LIFTER: ${{ github.triggering_actor }}',
      'HEALTHZ_URL:',
    ])
      expect(s).toContain(v)
    expect(s).not.toMatch(/secrets\.|token|MULTICA|DECISION/i)
  })

  it('uploads lift-evidence.json whatever happened, and never the token', () => {
    const s = step('Upload the lift evidence')
    expect(s).toContain('if: ${{ always() }}')
    expect(s).toContain('uses: actions/upload-artifact@')
    expect(s).toContain('lift-evidence.json')
    expect(s).not.toMatch(/secrets\.|token/i)
  })
})

describe('cd-deploy.yml lift job: the train switch stays off', () => {
  it('does not read or write DOOP_DEPLOY_TRAIN, and writes no marker but the lift’s own', () => {
    const code = lift
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n')
    expect(code).not.toContain('DOOP_DEPLOY_TRAIN')
    expect(code).not.toMatch(/deploy-marker\.mjs/)
  })
})

/* RC-339: no Environment approval. `cheese-work/doop` is private on GitHub Team, where required reviewers do not work,
   so the `doop-lift` wait could never hold a run and the approvals read refused every lift (run 50966756828). lift-admit
   is now only the busy check (FP-04), hosted, right before the C00 job is queued. */
describe('cd-deploy.yml lift-admit: the busy check, with no approval wait (RC-339)', () => {
  const body = admit.replace(/^\s*#.*\n/gm, '')

  it('is hosted, never on the C00 runner or in its lock group, and has no environment', () => {
    expect(body).toMatch(/^ {4}runs-on: ubuntu-latest$/m)
    expect(body).not.toMatch(/cheese-c00-deploy|c00-deploy-doop|^ {4}environment:/m)
  })

  it('never calls the approvals API and holds no approver output', () => {
    expect(body).not.toMatch(/approvals|APPROVER|APPROVALS_TOKEN|approver|deploy-lift\.mjs approve|outputs:/)
    expect(body).not.toContain('secrets.')
  })

  it('reads the run list with the read-only workflow token for the busy check, and only that', () => {
    expect(body).toMatch(/^ {4}permissions:\n {6}contents: read\n {6}actions: read\n(?! {6})/m)
    const names = [...body.matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1])
    expect(names).toEqual(['Refuse while an older CD deploy run is unfinished'])
    expect(body).toContain('run: node scripts/deploy-gate.mjs lift-admit')
  })

  it('never inlines a value into a script', () => {
    for (const line of admit.split('\n').filter((l) => /^\s+run:/.test(l))) expect(line).not.toContain('${{')
  })
})

/* RC-273 round 1 (ReviewMan P2 and P1). P2: the dispatcher is admitted before anything waits for approval, so a
   denied dispatch fails at once instead of leaving a lift waiting in doop-lift (a waiting lift is an unfinished CD
   deploy run, and the trains skip as busy behind it). P1: the marker is captured before the approval and the lift is
   bound to that exact value. */
describe('cd-deploy.yml lift-request and lift-marker: admit the owner first, then capture, then check busy (RC-273, RC-339)', () => {
  const request = job(deploy, 'lift-request').replace(/^\s*#.*\n/gm, '')
  const marker = job(deploy, 'lift-marker').replace(/^\s*#.*\n/gm, '')
  const jobNames = [...deploy.matchAll(/^ {2}([a-z][a-z0-9-]*):\n/gm)].map((m) => m[1] ?? '')
  const needsOf = (name: string): string[] => {
    const m = /^ {4}needs: (.+)$/m.exec(job(deploy, name))
    return m?.[1]
      ? m[1]
          .replace(/[[\]\s]/g, '')
          .split(',')
          .filter(Boolean)
      : []
  }
  const ancestors = (name: string, seen = new Set<string>()): Set<string> => {
    for (const n of needsOf(name)) if (!seen.has(n)) ancestors(n, seen.add(n))
    return seen
  }

  it('lift-request admits the owner, hosted, with no environment, no needs and no secret', () => {
    expect(request).toMatch(/^ {4}runs-on: ubuntu-latest$/m)
    expect(request).not.toMatch(/environment:|cheese-c00-deploy|c00-deploy-doop|secrets\.|^ {4}needs:/m)
    expect(request).toMatch(/^ {4}permissions:\n {6}contents: read\n(?! {6})/m)
    for (const v of ['ACTOR: ${{ github.actor }}', 'TRIGGER: ${{ github.triggering_actor }}'])
      expect(request).toContain(v)
    expect(request).not.toContain('DISPATCHERS')
    expect(request).toContain('run: node scripts/deploy-lift.mjs admit')
    expect(request).toMatch(/^ {4}if: .*github\.event_name == 'workflow_dispatch'.*inputs\.mode == 'lift'/m)
  })

  it('no lift job waits on an Environment (only the train readback delay does), and every lift job sits behind the owner admission', () => {
    expect(
      jobNames.filter((n) => /^ {4}environment:/m.test(job(deploy, n))).filter((n) => n !== 'readback-delay'),
    ).toEqual([])
    for (const n of ['lift-marker', 'lift-admit', 'lift']) expect([...ancestors(n)], n).toContain('lift-request')
    expect([...ancestors('lift')]).toEqual(expect.arrayContaining(['lift-request', 'lift-marker', 'lift-admit']))
  })

  it('lift-marker captures the marker read only on C00, outside the lock group, before the busy check', () => {
    expect(needsOf('lift-marker')).toEqual(['lift-request'])
    expect(needsOf('lift-admit')).toEqual(['lift-marker'])
    expect(marker).toMatch(/^ {4}runs-on: \[self-hosted, cheese-c00-deploy\]$/m)
    // No group: a pending capture must never cancel a pending deploy or readback-confirm (FP-04).
    expect(marker).not.toMatch(/concurrency|c00-deploy-doop|environment:|secrets\.|github\.token|deploy-marker\.mjs/)
    expect(marker).toMatch(/^ {4}permissions:\n {6}contents: read\n(?! {6})/m)
    expect(marker).toMatch(/^ {8}id: capture$/m)
    expect(marker).toContain('run: node scripts/deploy-lift.mjs capture')
    expect(marker).toMatch(/^ {4}outputs:\n {6}marker: \$\{\{ steps\.capture\.outputs\.marker \}\}$/m)
  })

  it('the lift job is bound to the captured marker', () => {
    expect(needsOf('lift').sort()).toEqual(['lift-admit', 'lift-marker'])
    expect(step('Lift on C00')).toContain('EXPECTED_MARKER: ${{ needs.lift-marker.outputs.marker }}')
  })
})
