import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/* Text assertions (`yaml` is only transitive). CHE-5544 (train S2, plan CHE-5474 C-2, C-3, C-5, C-6):
   D1 (`image.yml`) builds and records the candidate manifest and holds no deploy power; D2
   (`cd-deploy.yml`) is the only workflow that touches C00. */
const d1 = readFileSync('.github/workflows/image.yml', 'utf8')
const d2 = readFileSync('.github/workflows/cd-deploy.yml', 'utf8')
const c00sh = readFileSync('deploy/cd/c00.sh', 'utf8')

/* The text of one top-level job, up to the next job or end of file. */
function job(wf: string, name: string): string {
  const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z0-9-]*:\\n|(?![\\s\\S]))`, 'm').exec(wf)
  if (!m?.[1]) throw new Error(`no job ${name}`)
  return m[1]
}
const hasJob = (wf: string, name: string) => new RegExp(`^  ${name}:\\n`, 'm').test(wf)

describe('D1 image.yml: build and manifest only', () => {
  it('keeps ci and image, and has no gate or deploy job', () => {
    expect(hasJob(d1, 'ci')).toBe(true)
    expect(hasJob(d1, 'image')).toBe(true)
    expect(hasJob(d1, 'gate')).toBe(false)
    expect(hasJob(d1, 'deploy')).toBe(false)
  })

  it('holds no C00 runner and no deploy secret', () => {
    expect(d1).not.toMatch(/self-hosted|cheese-c00-deploy|c00-deploy-doop/)
    expect(d1.replace(/secrets\.GITHUB_TOKEN/g, '')).not.toContain('secrets.')
    expect(d1).not.toMatch(/c00\.sh|deploy-gate/)
  })

  it('records the candidate manifest: SHA, digest, inventory sha and D1 run id', () => {
    const image = job(d1, 'image')
    expect(image).toContain('scripts/migration-inventory.mjs')
    for (const v of ['DIGEST', 'SHA', 'INVENTORY_SHA', 'D1_RUN_ID']) expect(image).toContain(`${v}:`)
    expect(image).toContain('github.run_id')
    expect(image).toMatch(/name: candidate-manifest/)
    expect(image).toContain('retention-days')
  })

  it('still labels the image with the source SHA, which the pin and the readback check', () => {
    expect(job(d1, 'image')).toContain('org.opencontainers.image.revision=${{ github.sha }}')
  })
})

describe('D2 cd-deploy.yml: triggers (C-2, C-3)', () => {
  it('is classed deploy, and runs on a finished Image run, the 8-hour schedule (fallback) and dispatch only', () => {
    expect(d2).toMatch(/^# ci-policy: class=deploy$/m)
    expect(d2).toMatch(/schedule:\s*\n\s*- cron: '17 23,7,15 \* \* \*'/)
    expect(d2).toContain('workflow_dispatch:')
    expect(d2).not.toMatch(/^\s+push:/m)
    expect(d2).not.toContain('pull_request')
  })

  /* RC-268: a green D1 image deploys at once instead of waiting for the next slot. A finished Image run starts D2; the
     gate decides whether it was a green push to the deploy branch (`decideRun`, tests/deployTrain.test.ts). No branch
     filter: the deploy branch is the default branch, never a literal here (CHE-11272, tests/branchAware.test.ts). */
  it('starts when an Image run completes', () => {
    const on = d2.slice(d2.indexOf('\non:\n'), d2.indexOf('\npermissions:'))
    expect(on).toMatch(/^ {2}workflow_run:\n {4}workflows: \['Image'\]\n {4}types: \[completed\]\n {2}schedule:/m)
    expect(d1).toMatch(/^name: Image$/m)
  })

  it('hands the finished D1 run to the gate as data in env, never inlined into a script', () => {
    const decide = job(d2, 'resolve').slice(job(d2, 'resolve').indexOf('- id: decide'))
    const step = decide.slice(0, decide.indexOf('- id: pick'))
    for (const [k, v] of [
      ['UPSTREAM_CONCLUSION', 'github.event.workflow_run.conclusion'],
      ['UPSTREAM_EVENT', 'github.event.workflow_run.event'],
      ['UPSTREAM_BRANCH', 'github.event.workflow_run.head_branch'],
      ['UPSTREAM_REPO', 'github.event.workflow_run.head_repository.full_name'],
    ])
      expect(step).toContain(`${k}: \${{ ${v} }}`)
    expect(step).toContain('run: node scripts/deploy-gate.mjs decide')
    expect(job(d2, 'resolve')).toContain('DOOP_DEPLOY_BRANCH: ${{ github.event.repository.default_branch }}')
    expect(d2).not.toMatch(/run:.*\$\{\{ github\.event\.workflow_run/)
  })

  it('takes mode, candidate_sha, schedule_backup and fault as dispatch inputs', () => {
    const inputs = d2.slice(d2.indexOf('inputs:'), d2.indexOf('\npermissions:'))
    for (const i of ['mode', 'candidate_sha', 'schedule_backup', 'fault'])
      expect(inputs).toMatch(new RegExp(`^ {6}${i}:`, 'm'))
    for (const m of ['train', 'recovery', 'drill']) expect(inputs).toContain(`- ${m}`)
  })

  it('has no workflow-level concurrency; the lock is per C00 job', () => {
    expect(d2).not.toMatch(/^concurrency:/m)
  })
})

describe('D2 hosted jobs: resolve and admit', () => {
  it('run on GitHub runners, read only, with nothing from the deploy host', () => {
    for (const name of ['resolve', 'admit']) {
      const j = job(d2, name)
      expect(j).toContain('runs-on: ubuntu-latest')
      expect(j).not.toMatch(/self-hosted|cheese-c00-deploy/)
      expect(j).not.toMatch(/: write/)
    }
  })

  it('resolve decides with deploy-gate.mjs and downloads the manifest of the chosen D1 run', () => {
    const j = job(d2, 'resolve')
    expect(j).toContain('scripts/deploy-gate.mjs decide')
    expect(j).toContain('scripts/deploy-gate.mjs resolve')
    expect(j).toContain('candidate-manifest')
    expect(j).toMatch(/outputs:[\s\S]*candidate:/)
  })

  it('admit pins manifest, run, image label and inventory to the candidate', () => {
    const j = job(d2, 'admit')
    expect(j).toMatch(/needs: resolve/)
    expect(j).toContain('scripts/deploy-gate.mjs admit')
    expect(j).toContain('scripts/migration-inventory.mjs')
    expect(j).toMatch(/ref: \$\{\{ needs\.resolve\.outputs\.candidate \}\}/)
    expect(j).toMatch(/outputs:[\s\S]*go:[\s\S]*digest:/)
  })

  it('never inlines event data or inputs into a script', () => {
    for (const name of ['resolve', 'admit']) expect(job(d2, name)).not.toMatch(/run:[^\n]*\$\{\{/)
  })
})

describe('D2 C00 jobs: deploy, readback-confirm, rollback', () => {
  const c00jobs = ['deploy', 'readback-confirm', 'rollback']

  it.each(c00jobs)('%s runs on the C00 runner under one non-cancelling lock group', (name) => {
    const j = job(d2, name)
    expect(j).toContain('[self-hosted, cheese-c00-deploy]')
    expect(j).toMatch(/concurrency:\s*\n\s*group: c00-deploy-doop\s*\n\s*cancel-in-progress: false/)
    expect(j).toContain("github.repository == 'cheese-work/doop'")
  })

  it('only the C00 jobs name the C00 runner', () => {
    expect(job(d2, 'resolve')).not.toContain('cheese-c00-deploy')
    expect(job(d2, 'admit')).not.toContain('cheese-c00-deploy')
  })

  it('deploy runs only when admit said go, and deploys the admitted digest, never a tag or a build', () => {
    const j = job(d2, 'deploy')
    expect(j).toContain("needs.admit.outputs.go == 'true'")
    expect(j).toContain('needs.admit.outputs.digest')
    expect(j).toContain('DEPLOY_REF')
    expect(j).not.toMatch(/:latest|docker\/build-push-action|docker build|buildx/)
  })

  it('deploy step 1 is the pre-arm recheck, before login, apply or any docker call', () => {
    const j = job(d2, 'deploy')
    const recheck = j.indexOf('deploy-gate.mjs recheck')
    expect(recheck).toBeGreaterThan(-1)
    expect(j.slice(recheck, recheck + 80)).toContain('--op pre-arm')
    expect(recheck).toBeGreaterThan(j.indexOf('uses: actions/checkout@v4'))
    for (const later of ['docker login', 'c00.sh apply', 'c00.sh readback'])
      expect(j.indexOf(later), later).toBeGreaterThan(recheck)
    expect(j).toMatch(
      /uses: actions\/checkout@v4\s*\n\s*with:\s*\n\s*ref: \$\{\{ needs\.admit\.outputs\.candidate \}\}/,
    )
  })

  it.each(c00jobs)('%s checks out full history, so the ancestry and range checks see the running revision', (name) => {
    expect(job(d2, name)).toMatch(/uses: actions\/checkout@v4\s*\n\s*with:[\s\S]*?fetch-depth: 0/)
  })

  it('deploy passes the entry facts to the pre-arm and pre-apply checks', () => {
    const j = job(d2, 'deploy')
    for (const v of ['EVENT:', 'ACTOR:', 'TRIGGER:', 'ATTEMPT:', 'INPUT_MODE:', 'INPUT_SCHEDULE_BACKUP:'])
      expect(j, v).toContain(v)
  })

  it('apply gets the mode and the run-own marker value, so pre-apply runs inside the flock', () => {
    const j = job(d2, 'deploy')
    expect(j).toContain('DEPLOY_MODE:')
    expect(j).toContain('MARKER_EXPECT:')
  })

  it('the deploy job reports the facts the later jobs need', () => {
    expect(job(d2, 'deploy')).toMatch(/outputs:[\s\S]*predecessor_digest:/)
  })

  it('confirm and rollback decide inside c00.sh, under the lock, not in a step before it (CHE-5549 review)', () => {
    const confirm = job(d2, 'readback-confirm')
    expect(confirm).toMatch(/needs: \[admit, deploy, readback-delay\]/)
    const rb = job(d2, 'rollback')
    // A workflow step before c00.sh would decide before the flock is taken, on a state that can change.
    for (const j of [confirm, rb]) expect(j).not.toContain('deploy-gate.mjs')
    expect(rb).toMatch(/if: \$\{\{ always\(\) && /)
    for (const op of ['confirm', 'rollback']) {
      const body = new RegExp(`^  ${op}\\)\\n([\\s\\S]*?)^    ;;`, 'm').exec(c00sh)?.[1] ?? ''
      expect(body, op).not.toBe('')
      const lock = body.indexOf('take_lock')
      const quiet = body.indexOf('require_quiescent')
      const gate = body.indexOf(`gate_recheck ${op}`)
      expect(lock, `${op} takes the lock`).toBeGreaterThan(-1)
      expect(quiet, `${op} proves quiescence after the lock`).toBeGreaterThan(lock)
      expect(gate, `${op} rechecks after quiescence`).toBeGreaterThan(quiet)
      // Whatever the train switch says: a migration can run with it off, so the proof is never conditional.
      expect(body.slice(lock, gate)).not.toMatch(/train_on/)
      if (op === 'rollback') {
        for (const change of ['compose_up', 'docker image inspect']) expect(body.indexOf(change)).toBeGreaterThan(gate)
      }
    }
  })

  it('set no job-level timeout past the age bound and never swallow a failure', () => {
    for (const name of c00jobs) {
      const j = job(d2, name)
      expect(j).toMatch(/timeout-minutes: (\d|[1-5]\d)\b/)
      // The one allowed exception is the deploy job's snapshot-epoch read: when it fails the epoch stays unset, which
      // train and drill refuse as an unknown age (see the snapshot age test below). Nothing else may swallow a failure.
      const rest =
        name === 'deploy' ? j.replace(/- name: Read when the run was created\n\s+continue-on-error: true\n/, '') : j
      expect(rest).not.toMatch(/continue-on-error|nohup|setsid|disown/)
    }
  })

  it('passes event data through env, and logs out of GHCR even on failure', () => {
    for (const name of c00jobs) expect(job(d2, name)).not.toMatch(/run:[^\n]*\$\{\{/)
    expect(job(d2, 'deploy')).toMatch(/if: always\(\)[\s\S]*docker logout ghcr\.io/)
  })
})

describe('D2 C00 jobs run trusted control scripts, not the candidate (CHE-9877 review P1-1)', () => {
  const c00jobs = ['deploy', 'readback-confirm', 'rollback']
  const steps = (j: string) => j.slice(j.indexOf('    steps:')).split(/\n {6}- /)
  // The scripts a C00 job executes: node <script> or bash <script>, on the step's own run line.
  const invoked = (j: string) => [...j.matchAll(/\b(?:node|bash)\s+(\S+\.(?:mjs|sh))/g)].map((m) => m[1] ?? '')

  it.each(c00jobs)('%s checks out github.sha as control/ and the candidate separately as candidate/', (name) => {
    const j = job(d2, name)
    expect(j).toMatch(/ref: \$\{\{ github\.sha \}\}\s*\n\s*path: control/)
    expect(j).toMatch(
      /ref: \$\{\{ needs\.admit\.outputs\.candidate \}\}\s*\n\s*path: candidate\s*\n[\s\S]*fetch-depth: 0/,
    )
  })

  it.each(c00jobs)('%s runs every script from control/, never from the candidate checkout', (name) => {
    const scripts = invoked(job(d2, name))
    expect(scripts.length).toBeGreaterThan(0)
    for (const s of scripts)
      expect(s, s).toMatch(/^(\.\.\/control\/|control\/scripts\/deploy-gate\.mjs$|scripts\/deploy-marker\.mjs$)/)
    // Marker steps run inside control/; git-history steps run inside candidate/ so ancestry sees the candidate's commits.
    for (const step of steps(job(d2, name))) {
      if (/deploy-marker\.mjs/.test(step)) expect(step).toContain('working-directory: control')
      if (/\.\.\/control\//.test(step)) expect(step).toContain('working-directory: candidate')
    }
  })

  it('a candidate that predates this change cannot supply the gate or the marker script', () => {
    // The only checkout of the candidate is under candidate/; nothing resolves a script path in it.
    for (const name of c00jobs) {
      const j = job(d2, name)
      expect(j).not.toMatch(/(?:node|bash)\s+(?:\.\/)?(?:candidate\/|scripts\/deploy-gate|deploy\/cd\/)/)
      expect(j.match(/uses: actions\/checkout@v4/g)).toHaveLength(2)
    }
  })

  it('the deploy job counts the vars snapshot age from the original run created_at, not from a job record or a runner step clock', () => {
    const j = job(d2, 'deploy')
    const step = j.indexOf('snapshot-epoch')
    expect(step).toBeGreaterThan(-1)
    // Before the pre-arm check, and no step stamps the clock itself after the fact.
    expect(step).toBeLessThan(j.indexOf('--op pre-arm'))
    expect(j).not.toMatch(/VARS_READ_EPOCH=\$\(date/)
    // It runs the trusted control script, with the run's own token and only `actions: read` (never Variables).
    expect(j).toMatch(/run: node control\/scripts\/deploy-gate\.mjs snapshot-epoch/)
    expect(j).toMatch(/permissions:\s*\n\s*contents: read\s*\n\s*actions: read\s*\n\s*packages: read/)
    expect(j).not.toMatch(/variables:/)
    // The epoch is the run record (RUN_ID only): no job name or attempt picks a job record, which a rerun would renew.
    const read = j.slice(j.indexOf('- name: Read when the run was created')).split('\n      - ')[0]
    expect(read).toContain('RUN_ID: ${{ github.run_id }}')
    expect(read).not.toMatch(/JOB_NAME|RUN_ATTEMPT/)
    // A failed read leaves the epoch unset (train and drill refuse an unknown age); recovery is not blocked by it.
    const from = j.indexOf('- name: Read when the run was created')
    expect(j.slice(from).split('\n      - ')[0]).toContain('continue-on-error: true')
  })
})

describe('D2 suspension marker wiring (CHE-5545, C-10.1 to C-10.3)', () => {
  const deploy = job(d2, 'deploy')
  const confirm = job(d2, 'readback-confirm')
  const rollback = job(d2, 'rollback')
  const at = (j: string, needle: string) => {
    const i = j.indexOf(needle)
    expect(i, needle).toBeGreaterThan(-1)
    return i
  }

  it.each([
    ['deploy', deploy],
    ['readback-confirm', confirm],
    ['rollback', rollback],
  ])('%s keeps the marker on the C00 host: no App, no token, no environment, no secret (CHE-9877)', (_n, j) => {
    expect(j).not.toMatch(
      /ci-app-token|create-github-app-token|C00_MULTICADO|DOOP_MARKER_APP|permission-actions-variables/,
    )
    expect(j).not.toMatch(/VARS_TOKEN|steps\.app\.|secrets\./)
    expect(j).not.toMatch(/^\s+environment:/m)
    // GH_TOKEN stays the run's own `github.token` (the gate's other reads); never an App token.
    expect(j).not.toMatch(/GH_TOKEN: \$\{\{ (?!github\.token)/)
    expect(j).not.toContain('DOOP_DEPLOY_SUSPENDED')
  })

  it('the three C00 jobs pass the switch and the pause as env to every step that reads them', () => {
    const steps = [
      [deploy, 'Pre-arm check'],
      [deploy, 'Apply'],
      [confirm, 'Confirm on C00'],
      [rollback, 'Roll back by digest'],
    ] as const
    for (const [j, name] of steps) {
      const from = j.indexOf(`- name: ${name}`)
      expect(from, name).toBeGreaterThan(-1)
      const step = j.slice(from).split('\n      - ')[0] ?? ''
      const env = `${j.slice(0, j.indexOf('    steps:'))}\n${step}`
      expect(env, name).toMatch(/DOOP_DEPLOY_TRAIN: \$\{\{ vars\.DOOP_DEPLOY_TRAIN \}\}/)
      expect(env, name).toMatch(/MAIN_RED_PAUSED: \$\{\{ vars\.MAIN_RED_PAUSED \}\}/)
    }
  })

  it('resolve/decide reads the switches through vars, and no longer the marker, which is on C00 (CHE-9877)', () => {
    const decide = job(d2, 'resolve')
    const step = decide.slice(decide.indexOf('- id: decide'), decide.indexOf('- id: pick'))
    for (const name of ['DOOP_DEPLOY_TRAIN', 'MAIN_RED_PAUSED']) expect(step).toContain(`${name}: \${{ vars.${name} }}`)
    expect(step).not.toContain('DOOP_DEPLOY_SUSPENDED')
    // CHE-9955: the one token decide holds is the run's own `github.token`, for the busy check's list of CD deploy
    // runs (`actions: read`). It reads no variable and no marker.
    expect(step).toContain('GH_TOKEN: ${{ github.token }}')
    expect(step).not.toMatch(/ci-app-token|create-github-app-token|secrets\./)
  })

  it('hosted jobs never get the marker token or the environment', () => {
    for (const name of ['resolve', 'admit']) {
      expect(job(d2, name)).not.toContain('ci-app-token')
      expect(job(d2, name)).not.toContain('create-github-app-token')
    }
  })

  it('arms right after the pre-arm check and before login, apply or any docker call', () => {
    const arm = at(deploy, 'deploy-marker.mjs')
    expect(arm).toBeGreaterThan(at(deploy, '--op pre-arm'))
    for (const later of ['docker login', 'c00.sh apply', 'c00.sh readback']) expect(arm).toBeLessThan(at(deploy, later))
    // A train run arms; recovery and drill suspend. Neither writes clear here: only a passing confirm restores (RC-339).
    expect(deploy).toMatch(/deploy-marker\.mjs arm/)
    expect(deploy).toMatch(/deploy-marker\.mjs suspend/)
    expect(deploy).not.toMatch(/deploy-marker\.mjs restore/)
  })

  it('a failed arm write stops the deploy: login, apply and readback run only after a passing arm', () => {
    const armStep = deploy.slice(at(deploy, 'id: arm'), at(deploy, 'Log in to GHCR'))
    expect(armStep).not.toMatch(/continue-on-error|if: always|if: \$\{\{ (always|failure)/)
    for (const name of ['Apply', 'Read back']) {
      const step = deploy.slice(at(deploy, `- name: ${name}`)).split('\n      - ')[0] ?? ''
      expect(step, name).not.toMatch(/always\(\)|failure\(\)|cancelled\(\)/)
    }
  })

  it('the run-own marker value is the arm step output, not a value computed from the run id', () => {
    for (const j of [deploy, confirm, rollback]) expect(j).not.toMatch(/armed:n\{|format\('armed:/)
    expect(deploy).toMatch(/MARKER_EXPECT: \$\{\{ steps\.arm\.outputs\.marker \}\}/)
    expect(deploy).toMatch(/outputs:[\s\S]*marker: \$\{\{ steps\.arm\.outputs\.marker \}\}/)
    expect(confirm).toMatch(/MARKER_EXPECT: \$\{\{ needs\.deploy\.outputs\.marker \}\}/)
    expect(rollback).toMatch(/MARKER_EXPECT: \$\{\{ needs\.deploy\.outputs\.marker \}\}/)
  })

  it('only a passing confirm of a train or recovery run restores; the restore is its last step and never runs after a failure', () => {
    const restore = at(confirm, 'deploy-marker.mjs restore')
    expect(restore).toBeGreaterThan(at(confirm, 'c00.sh confirm'))
    const step = confirm.slice(confirm.lastIndexOf('- name:', restore))
    // RC-339: a recovery run restores too (its own `suspended:*` with the reason recovery); a drill never does.
    expect(step).toMatch(/if: \$\{\{ env\.DEPLOY_MODE == 'train' \|\| env\.DEPLOY_MODE == 'recovery' \}\}/)
    expect(step).not.toMatch(/drill/)
    expect(step).not.toMatch(/always\(\)|failure\(\)|cancelled\(\)|continue-on-error/)
    expect(step).toContain('MARKER_EXPECT')
    // The recovery restore is bound to this run: the marker script checks the run id inside the suspension.
    expect(step).toContain('RUN_ID: ${{ github.run_id }}')
    expect(confirm.slice(restore + 1)).not.toContain('\n      - name:')
  })

  it('rollback is one c00.sh step that decides under the lock; it suspends over its own arm after it', () => {
    const suspendAt = at(rollback, 'deploy-marker.mjs suspend')
    const rollbackAt = at(rollback, 'c00.sh rollback')
    expect(suspendAt).toBeGreaterThan(rollbackAt)
    expect(rollback.match(/c00\.sh rollback/g)).toHaveLength(1)
    const rbStep = rollback.slice(rollback.lastIndexOf('- name:', rollbackAt), rollbackAt)
    expect(rbStep).toContain('id: rollback')
    expect(rbStep).toMatch(/\n\s+if: \$\{\{ !cancelled\(\) \}\}\n/) // never skipped by a decision made before the lock
    expect(rbStep).toMatch(/MARKER_EXPECT: \$\{\{ needs\.deploy\.outputs\.marker \}\}/)
    expect(rollback).toMatch(/action: \$\{\{ steps\.rollback\.outputs\.action \}\}/)
    expect(rollback).not.toContain('steps.check')
    const step = rollback.slice(rollback.lastIndexOf('- name:', suspendAt))
    expect(step).toMatch(/if: \$\{\{ !cancelled\(\) && steps\.rollback\.outputs\.go == 'true' \}\}/)
    expect(step).toContain('MARKER_EXPECT')
    expect(rollback).not.toMatch(/deploy-marker\.mjs (arm|restore)/)
    // No mint: nothing before the rollback can fail and keep a broken deploy from rolling back.
    expect(rollback).not.toContain('create-github-app-token')
  })

  it('the marker is written by these three C00 jobs only', () => {
    for (const name of ['resolve', 'admit']) expect(job(d2, name)).not.toContain('deploy-marker.mjs')
    expect(d1).not.toContain('deploy-marker.mjs')
  })

  it('passes ids and values through env, never into a script', () => {
    for (const j of [deploy, confirm, rollback]) {
      for (const line of j.split('\n').filter((l) => /^\s+run:/.test(l))) expect(line).not.toContain('${{')
    }
  })
})

describe('D2 S5: readback delay, confirm, rollback, evidence (CHE-5549, C-9, C-12)', () => {
  const deploy = job(d2, 'deploy')
  const delay = job(d2, 'readback-delay')
  const confirm = job(d2, 'readback-confirm')
  const rollback = job(d2, 'rollback')
  const evidence = job(d2, 'evidence')
  const at = (j: string, needle: string) => {
    const i = j.indexOf(needle)
    expect(i, needle).toBeGreaterThan(-1)
    return i
  }

  it('readback-delay waits in the c00-readback-delay environment on a hosted runner, so it holds no C00 runner', () => {
    expect(delay).toMatch(/environment: c00-readback-delay/)
    expect(delay).toMatch(/runs-on: ubuntu-latest/)
    expect(delay).not.toContain('cheese-c00-deploy')
    expect(delay).not.toMatch(/concurrency:/)
    expect(delay).toMatch(/needs: \[admit, deploy\]/)
    expect(delay).toContain("needs.deploy.result == 'success'")
    expect(delay).toContain("needs.deploy.outputs.attempted == 'true'")
    expect(delay).not.toMatch(/ci-app-token|secrets\./)
  })

  it('confirm follows the delay, under the lock group, and runs the checks before the restore', () => {
    expect(confirm).toContain("needs.readback-delay.result == 'success'")
    const cmd = at(confirm, 'c00.sh confirm')
    expect(at(confirm, 'deploy-marker.mjs restore')).toBeGreaterThan(cmd)
    // The in-lock confirm check compares the marker with this run's own value.
    expect(confirm.slice(confirm.lastIndexOf('- name:', cmd), cmd)).toMatch(
      /MARKER_EXPECT: \$\{\{ needs\.deploy\.outputs\.marker \}\}/,
    )
    expect(confirm).toMatch(/RESTART_T0: \$\{\{ needs\.deploy\.outputs\.restart_count \}\}/)
    expect(confirm).toMatch(/T0_EPOCH: \$\{\{ needs\.deploy\.outputs\.t0_epoch \}\}/)
    expect(confirm).toMatch(/outputs:[\s\S]*restart_count_confirm:[\s\S]*confirmed_epoch:/)
  })

  it('the deploy job reports T0, the lock wait and the predecessor for the later jobs and the evidence', () => {
    for (const o of ['restart_count:', 'health:', 't0_epoch:', 'lock_wait_seconds:', 'predecessor_sha:'])
      expect(deploy, o).toMatch(new RegExp(`outputs:[\\s\\S]*${o}`))
    expect(deploy).toMatch(/- name: Read back[\s\S]*id: readback/)
  })

  it('rollback also runs after a failed delay, reads back the predecessor, and fails the run', () => {
    expect(rollback).toMatch(/needs: \[admit, deploy, readback-delay, readback-confirm\]/)
    expect(rollback).toContain("needs.readback-delay.result == 'failure'")
    expect(rollback).toMatch(/PREDECESSOR_SHA: \$\{\{ needs\.deploy\.outputs\.predecessor_sha \}\}/)
    expect(rollback).toMatch(/outputs:[\s\S]*action:[\s\S]*applied:/)
    const suspend = at(rollback, 'deploy-marker.mjs suspend')
    const last = rollback.slice(rollback.lastIndexOf('- name:'))
    expect(rollback.lastIndexOf('- name:')).toBeGreaterThan(suspend)
    expect(last).toMatch(/if: \$\{\{ !cancelled\(\) \}\}/)
    expect(last).toMatch(/exit 1/)
  })

  it('evidence runs on every run, hosted, with no deploy power, and writes deploy-evidence.json and the summary', () => {
    expect(evidence).toMatch(/needs: \[resolve, admit, deploy, readback-delay, readback-confirm, rollback\]/)
    expect(evidence).toMatch(/if: \$\{\{ always\(\) && /)
    expect(evidence).toMatch(/runs-on: ubuntu-latest/)
    expect(evidence).not.toMatch(/cheese-c00-deploy|environment:|secrets\.|create-github-app-token|deploy-marker/)
    expect(evidence).toContain('scripts/deploy-evidence.mjs deploy-evidence.json')
    expect(evidence).toMatch(/actions\/upload-artifact@[0-9a-f]{40}/)
    expect(evidence).toContain('name: deploy-evidence')
    for (const need of ['deploy', 'readback-delay', 'readback-confirm', 'rollback'])
      expect(evidence).toContain(`needs.${need}.result`)
    for (const line of evidence.split('\n').filter((l) => /^\s+run:/.test(l))) expect(line).not.toContain('${{')
  })

  // CHE-9955: the gate's skip reason travels step output -> job output -> evidence env.
  it('skip_reason: decide and pre-arm write it, resolve and deploy expose it, evidence reads either', () => {
    expect(job(d2, 'resolve')).toMatch(/outputs:[\s\S]*skip_reason: \$\{\{ steps\.decide\.outputs\.skip_reason \}\}/)
    expect(deploy).toMatch(/outputs:[\s\S]*skip_reason: \$\{\{ steps\.prearm\.outputs\.skip_reason \}\}/)
    expect(evidence).toMatch(
      /SKIP_REASON: \$\{\{ needs\.resolve\.outputs\.skip_reason \|\| needs\.deploy\.outputs\.skip_reason \}\}/,
    )
    for (const line of evidence.split('\n').filter((l) => /^\s+run:/.test(l))) expect(line).not.toContain('${{')
  })

  it('evidence does not decide a run it did not see: it never fails the run itself', () => {
    expect(evidence).not.toMatch(/continue-on-error/)
    expect(evidence).toMatch(/timeout-minutes: \d+/)
  })

  it('the delay wait is not a C00 job: the lock group stays on the C00 jobs (the lift job is the fourth), and none holds an environment', () => {
    expect(d2.match(/group: c00-deploy-doop/g)).toHaveLength(4)
    expect(d2).not.toMatch(/ci-app-token/)
  })
})

describe('compose overlay', () => {
  const overlay = readFileSync('deploy/cd/compose.image.yml', 'utf8')

  it('overrides the C00 service `app`, never a made-up name', () => {
    expect(overlay).toMatch(/^services:\n {2}app:\n/m)
    expect(overlay).not.toMatch(/^ {2}doop:/m)
    expect(overlay).toContain('pull_policy: never')
  })

  it('points the FC001 overview flag at the mounted manifest', () => {
    expect(overlay).toContain('DOOP_FC001_OVERVIEW_FILE: /run/doop/fc001-overview/fc001-overview.json')
  })

  it('mounts the FC001 overview directory read-only', () => {
    expect(overlay).toMatch(/target: \/run\/doop\/fc001-overview\n\s+read_only: true/)
  })
})

describe('runtime image', () => {
  it('runs the server under tini, so closed Chromium processes are reaped (RC-1342)', () => {
    const runtime = readFileSync('Dockerfile', 'utf8')
      .split(/^FROM /m)
      .at(-1)
    expect(runtime).toMatch(/apt-get install [^&]*\btini\b/)
    expect(runtime).toContain('ENTRYPOINT ["/usr/bin/tini", "--", "docker-entrypoint.sh"]')
  })
})
