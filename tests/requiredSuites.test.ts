import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
// @ts-expect-error plain .mjs CI script, no type declarations
import { REQUIRED, checkRequiredSuites, main } from '../scripts/ci/required-suites.mjs'

const PROTO = 'tests/prototypeBrowser.test.ts'
const [CLIP, INERT] = (REQUIRED as Record<string, string[]>)[PROTO]!
type Status = 'passed' | 'failed' | 'skipped' | 'pending' | 'todo'
const report = (files: Record<string, Array<[string, Status]>>) => ({
  testResults: Object.entries(files).map(([file, tests]) => ({
    name: `/home/runner/work/doop/doop/${file}`,
    assertionResults: tests.map(([title, status]) => ({ title, status })),
  })),
})
const other = report({ 'tests/other.test.ts': [['works', 'passed']] })
const shardsWith = (proto: Array<[string, Status]>) => [other, report({ [PROTO]: proto }), other, report({})]
const green: Array<[string, Status]> = [
  ['plays a prototype', 'passed'],
  [CLIP!, 'passed'],
  [INERT!, 'passed'],
]
const check = (reports: unknown[], shards = 4) => checkRequiredSuites(reports, { shards })

describe('required browser regressions (RC-168)', () => {
  it('passes when every shard reported and the RC-53 suite ran in full', () => {
    expect(check(shardsWith(green))).toMatchObject({ ok: true, errors: [] })
  })

  it('fails when the invisible-control regression fails', () => {
    const res = check(shardsWith([green[0]!, green[1]!, [INERT!, 'failed']]))
    expect(res.ok).toBe(false)
    expect(res.errors.join('\n')).toContain(`"${INERT}" failed`)
  })

  it('fails when the suite is skipped, as describe.skipIf does without Chrome', () => {
    const res = check(shardsWith(green.map(([t]) => [t, 'skipped'])))
    expect(res.ok).toBe(false)
    expect(res.errors).toHaveLength(3)
  })

  it('fails on a single skipped or todo test in a required file', () => {
    expect(check(shardsWith([...green, ['later', 'todo']])).ok).toBe(false)
    expect(check(shardsWith([...green, ['flaky', 'skipped']])).ok).toBe(false)
  })

  it('fails when a required test is renamed or removed', () => {
    const res = check(shardsWith([green[0]!, green[1]!]))
    expect(res.errors).toEqual([`${PROTO}: required test "${INERT}" is missing`])
  })

  it('fails when the required file is in no shard, or ran no tests', () => {
    expect(check([other, other, other, other]).errors).toEqual([`${PROTO}: missing from every shard report`])
    expect(check(shardsWith([])).errors).toContain(`${PROTO}: ran no tests`)
  })

  it('fails closed on a missing shard report, a malformed report or a bad shard count', () => {
    expect(check(shardsWith(green).slice(0, 3)).errors).toContain('expected 4 shard reports, found 3')
    expect(check([...shardsWith(green).slice(0, 3), { nope: 1 }]).ok).toBe(false)
    expect(check(shardsWith(green), 0).ok).toBe(false)
  })

  it('ignores skips in files that are not required', () => {
    const reports = shardsWith(green)
    reports[0] = report({ 'tests/clipboardBrowser.test.ts': [['copies', 'skipped']] })
    expect(check(reports).ok).toBe(true)
  })
})

describe('required-suites CLI', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const write = (name: string, body: unknown) => {
    const path = join(dir, name)
    writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body))
    return path
  }

  it('exits 0 on green reports and 1 on an unreadable one or a bad --shards', () => {
    dir = mkdtempSync(join(tmpdir(), 'required-suites-'))
    const files = shardsWith(green).map((r, i) => write(`vitest-${i + 1}.json`, r))
    expect(main(['--shards', '4', ...files])).toBe(0)
    expect(main(['--shards', '4', ...files.slice(0, 3), write('bad.json', '{')])).toBe(1)
    expect(main(['--shards', 'x', ...files])).toBe(1)
  })
})

const ci = parseYaml(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
  on: Record<string, unknown>
  jobs: Record<
    string,
    {
      if?: string
      env?: Record<string, string>
      strategy?: { matrix: { shard: number[] } }
      steps: Array<{ name?: string; run?: string; uses?: string; with?: Record<string, unknown> }>
    }
  >
}
const stepRun = (job: string, name: string) => ci.jobs[job]!.steps.find((s) => s.name === name)?.run ?? ''

describe('ci.yml wiring (RC-168)', () => {
  it('never runs PR checks with a privileged trigger', () => {
    expect(Object.keys(ci.on)).not.toContain('pull_request_target')
  })

  it('runs the production line budget from the base on every PR, without installing or running PR code', () => {
    const job = ci.jobs['loc-budget']!
    expect(job.if).toBe("github.event_name == 'pull_request'")
    const run = stepRun('loc-budget', 'Production line budget')
    expect(run).toContain('git show "$BASE_SHA:scripts/ci/loc-budget.mjs"')
    expect(run).toContain('--max-loc 300')
    expect(JSON.stringify(job.steps)).not.toMatch(/bun (install|run)|setup-bun/)
  })

  it('checks out the PR base for the budget, so PR .gitattributes cannot shape the diff', () => {
    const checkout = ci.jobs['loc-budget']!.steps.find((s) => s.uses?.startsWith('actions/checkout'))
    expect(checkout?.with?.ref).toBe('${{ github.event.pull_request.base.sha }}')
    expect(stepRun('loc-budget', 'Production line budget')).toContain('"$(git rev-parse HEAD)" != "$BASE_SHA"')
  })

  it('reports every shard and checks the required suites against the matrix size', () => {
    const shards = ci.jobs.test!.strategy!.matrix.shard
    expect(JSON.stringify(ci.jobs.test!.steps)).toContain('--reporter=json')
    expect(ci.jobs.tests!.env?.SHARDS).toBe(String(shards.length))
    expect(stepRun('tests', 'Required browser regressions')).toContain('required-suites.mjs')
  })
})

describe('ci.yml production line budget step, run as written (RC-168)', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim()

  /* the job's own actions/checkout step: its `ref`, else the PR tree (the merge commit; the head stands in here) */
  function checkoutTarget(base: string, head: string) {
    const ref = ci.jobs['loc-budget']!.steps.find((s) => s.uses?.startsWith('actions/checkout'))?.with?.ref
    if (ref === undefined) return head
    if (ref === '${{ github.event.pull_request.base.sha }}') return base
    throw new Error(`unexpected checkout ref ${String(ref)}`)
  }

  function runBudget(lines: number, { withChecker = true, attributes = '', checkout = checkoutTarget } = {}) {
    dir = mkdtempSync(join(tmpdir(), 'loc-budget-ci-'))
    const origin = join(dir, 'origin.git')
    const work = join(dir, 'work')
    git(dir, 'init', '-q', '--bare', origin)
    git(dir, 'clone', '-q', origin, work)
    if (withChecker) {
      mkdirSync(join(work, 'scripts/ci'), { recursive: true })
      writeFileSync(join(work, 'scripts/ci/loc-budget.mjs'), readFileSync('scripts/ci/loc-budget.mjs'))
    }
    writeFileSync(join(work, 'README.md'), 'base\n')
    git(work, 'add', '-A')
    git(work, 'commit', '-qm', 'base')
    const base = git(work, 'rev-parse', 'HEAD')
    mkdirSync(join(work, 'src'))
    writeFileSync(
      join(work, 'src/feature.ts'),
      Array.from({ length: lines }, (_, i) => `export const v${i} = ${i}`).join('\n') + '\n',
    )
    mkdirSync(join(work, 'tests'))
    writeFileSync(join(work, 'tests/feature.test.ts'), 'x\n'.repeat(500))
    if (attributes) writeFileSync(join(work, '.gitattributes'), attributes)
    git(work, 'add', '-A')
    git(work, 'commit', '-qm', 'head')
    git(work, 'push', '-q', 'origin', 'HEAD:refs/heads/pr')
    const head = git(work, 'rev-parse', 'HEAD')
    git(work, 'checkout', '-q', '--detach', checkout(base, head))
    const env = {
      ...process.env,
      BASE_SHA: base,
      HEAD_SHA: head,
      RUNNER_TEMP: dir,
      GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
    }
    return spawnSync('bash', ['-c', stepRun('loc-budget', 'Production line budget')], {
      cwd: work,
      env,
      encoding: 'utf8',
    })
  }

  it('passes 300 production lines and fails 301, tests excluded', () => {
    const pass = runBudget(300)
    expect([pass.status, pass.stdout]).toEqual([0, expect.stringContaining('PASS (300/300 prod LOC)')])
    rmSync(dir, { recursive: true, force: true })
    const fail = runBudget(301)
    expect([fail.status, fail.stdout]).toEqual([1, expect.stringContaining('FAIL (301/300 prod LOC)')])
  })

  it('still counts lines the PR marks -diff in .gitattributes, with a 300-line control', () => {
    /* the one-line .gitattributes counts too: 301 + 1 fails, 299 + 1 sits on the limit */
    const attributes = 'src/*.ts -diff\n'
    const fail = runBudget(301, { attributes })
    expect([fail.status, fail.stdout]).toEqual([1, expect.stringContaining('FAIL (302/300 prod LOC)')])
    rmSync(dir, { recursive: true, force: true })
    const pass = runBudget(299, { attributes })
    expect([pass.status, pass.stdout]).toEqual([0, expect.stringContaining('PASS (300/300 prod LOC)')])
  })

  it('fails closed when the workspace is not the PR base', () => {
    const res = runBudget(1, { checkout: (_base, head) => head })
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('is not the PR base')
  })

  it('fails closed when the base has no trusted checker', () => {
    const res = runBudget(1, { withChecker: false })
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('no trusted scripts/ci/loc-budget.mjs')
  })
})
