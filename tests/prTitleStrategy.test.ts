import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs script, no type declarations
import { evaluateTitleStrategy } from '../scripts/ci/pr-title-strategy.mjs'

/* RC-179: a PR title names its merge strategy, exactly one trailing `[squash]` or `[merge]` (the convention every
   open Doop PR follows). Doop #272 (RC-147) merged without one, so nothing told the merger which button to press. */
const SCRIPT = new URL('../scripts/ci/pr-title-strategy.mjs', import.meta.url).pathname
const RC147_TITLE = 'fix(ci): read the whole D2 history and say why gh failed (RC-147)'

const tempDirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-title-strategy-'))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? '', { recursive: true, force: true })
})

const codes = (title: unknown): string[] =>
  (evaluateTitleStrategy(title) as { errors: { code: string }[] }).errors.map((e) => e.code)

describe('evaluateTitleStrategy', () => {
  it.each([
    ['fix(mount): keep hidden frames alive (CHE-12448) [squash]', 'squash'],
    ['chore(doop): sync upstream v0.17.0 into cheese/main (CHE-10872) [merge]', 'merge'],
    ['feat: support [foo] arrays (RC-1) [squash]', 'squash'],
    ['ci: one marker   [squash]  ', 'squash'],
    ['fix(merge): keep the merge-base (RC-2) [squash]', 'squash'],
    ['feat: ship the 👩\u200d💻 badge (RC-3) [squash]', 'squash'],
  ])('accepts %j as %s', (title, strategy) => {
    expect(evaluateTitleStrategy(title)).toEqual({ ok: true, strategy, errors: [] })
  })

  it('rejects the observed RC-147 title, which carries no marker', () => {
    const res = evaluateTitleStrategy(RC147_TITLE)
    expect(res.ok).toBe(false)
    expect(res.strategy).toBeNull()
    expect(codes(RC147_TITLE)).toEqual(['missing-strategy'])
  })

  it.each([
    ['fix: a [squash] [squash]', 'duplicate-strategy'],
    ['fix: a [merge] [merge]', 'duplicate-strategy'],
    ['fix: a [squash] [merge]', 'conflicting-strategy'],
    ['fix: a [merge] (RC-1) [squash]', 'conflicting-strategy'],
    ['[squash] fix: marker leads the title', 'strategy-not-last'],
    ['fix: [squash] marker mid-title (RC-1)', 'strategy-not-last'],
    ['fix: a [Squash]', 'malformed-strategy'],
    ['fix: a [SQUASH]', 'malformed-strategy'],
    ['fix: a [ squash ]', 'malformed-strategy'],
    ['fix: a [squash-merge]', 'malformed-strategy'],
    ['fix: a [rebase]', 'malformed-strategy'],
    ['fix: a [merge commit]', 'malformed-strategy'],
    ['fix: a[squash]', 'malformed-strategy'],
    ['fix: a [squash', 'malformed-strategy'],
    ['fix: a squash]', 'malformed-strategy'],
    ['fix: a (squash)', 'missing-strategy'],
    ['fix: a {merge}', 'missing-strategy'],
    ['fix: a [[squash]]', 'malformed-strategy'],
    // ReviewMan P2: an invisible character inside a strategy-like token renders as a marker but is none.
    ['ci: test [mer\u200bge] [squash]', 'malformed-strategy'],
    ['ci: test [squ\u00adash] [merge]', 'malformed-strategy'],
    ['ci: test [\u2060merge\ufeff] [squash]', 'malformed-strategy'],
    ['ci: zero-width only [squ\u200cash]', 'malformed-strategy'],
  ])('rejects %j with %s', (title, code) => {
    const res = evaluateTitleStrategy(title)
    expect(res.ok).toBe(false)
    expect(codes(title)).toContain(code)
  })

  it.each([
    [undefined],
    [null],
    [42],
    [''],
    ['   '],
    ['fix: a\n[squash]'],
    ['fix: a\t[squash]'],
    ['fix: a\u0000 [squash]'],
  ])('fails closed on unusable title %j', (title) => {
    expect(evaluateTitleStrategy(title)).toMatchObject({ ok: false, strategy: null })
    expect(codes(title)).toEqual(['invalid-title'])
  })
})

const cli = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env } })

describe('pr-title-strategy CLI', () => {
  it('passes a marked title and fails the RC-147 title from a PR json file', () => {
    const dir = tempDir()
    const good = join(dir, 'good.json')
    const bad = join(dir, 'bad.json')
    writeFileSync(good, JSON.stringify({ title: `${RC147_TITLE} [squash]` }))
    writeFileSync(bad, JSON.stringify({ title: RC147_TITLE }))
    const ok = cli(['--pr', good])
    expect(ok.status).toBe(0)
    expect(ok.stdout).toContain('pr-title-strategy: PASS (squash)')
    const fail = cli(['--pr', bad])
    expect(fail.status).toBe(1)
    expect(fail.stdout).toContain('ERROR [missing-strategy]')
  })

  it('writes the verdict to the job summary', () => {
    const summary = join(tempDir(), 'summary.md')
    expect(cli(['--title', 'fix: a [merge]'], { GITHUB_STEP_SUMMARY: summary }).status).toBe(0)
    expect(readFileSync(summary, 'utf8')).toContain('pr-title-strategy: PASS (merge)')
  })

  it.each([
    ['no input', []],
    ['an unknown flag', ['--nope']],
    ['a flag without its value', ['--pr']],
    ['a missing file', ['--pr', '/nonexistent/pr.json']],
    ['two inputs', ['--title', 'fix: a [squash]', '--pr', '/nonexistent/pr.json']],
  ])('exits 2 on %s', (_label, args) => {
    const res = cli(args)
    expect(res.status).toBe(2)
    expect(res.stderr).toMatch(/^pr-title-strategy: /)
  })

  it.each([
    ['invalid JSON', '{"title": '],
    ['a JSON array', '[{"title":"fix: a [squash]"}]'],
    ['no title field', '{"body":"x"}'],
    ['a non-string title', '{"title":["fix: a [squash]"]}'],
  ])('exits 2 on a PR file with %s', (_label, raw) => {
    const file = join(tempDir(), 'pr.json')
    writeFileSync(file, raw)
    expect(cli(['--pr', file]).status).toBe(2)
  })
})

/* The step runs the way CI runs it: its own `run:` text from ci.yml, a stub `gh` answering the live PR, and a real
   git remote whose base commit holds the checker. */
describe('ci.yml merge strategy step', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
  const job = /^ {2}commit-message:\n([\s\S]*?)(?=^ {2}[a-z][a-z0-9-]*:\n)/m.exec(ci)?.[1] ?? ''
  const step = /- name: PR title merge strategy\n([\s\S]*?)(?=\n {6}- |\n*$)/.exec(job)?.[1] ?? ''
  const run = (/ {8}run: \|\n([\s\S]*)$/.exec(step)?.[1] ?? '').replace(/^ {10}/gm, '')

  it('runs on every event that can change the title, inside the required commit-message job', () => {
    expect(ci).toMatch(/pull_request:\n(?: {4}#.*\n)* {4}types: \[opened, synchronize, reopened, edited\]/)
    expect(job).toMatch(/^ {4}if: github\.event_name == 'pull_request'$/m)
    expect(step).not.toBe('')
    expect(step).not.toMatch(/\$\{\{[^}]*title/)
    expect(run).toContain('set -euo pipefail')
  })

  const replay = (liveTitle: string, baseHasChecker: boolean) => {
    const dir = tempDir()
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' })
    const origin = join(dir, 'origin')
    mkdirSync(join(origin, 'scripts/ci'), { recursive: true })
    git(origin, 'init', '-q')
    if (baseHasChecker) copyFileSync(SCRIPT, join(origin, 'scripts/ci/pr-title-strategy.mjs'))
    writeFileSync(join(origin, 'README'), 'base')
    git(origin, 'add', '-A')
    git(origin, 'commit', '-qm', 'base')
    const baseSha = git(origin, 'rev-parse', 'HEAD').trim()
    const work = join(dir, 'work')
    git(dir, 'clone', '-q', origin, work)
    // The checkout's own copy differs from the base: it always passes, so a base read is visible in the verdict.
    mkdirSync(join(work, 'scripts/ci'), { recursive: true })
    writeFileSync(join(work, 'scripts/ci/pr-title-strategy.mjs'), "console.log('head copy');process.exitCode=0\n")
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    // The stub answers from a file, so no title text is ever shell-quoted (a `'` or `$` reaches the checker as is).
    const answer = join(dir, 'pr-answer.json')
    writeFileSync(answer, JSON.stringify({ title: liveTitle }))
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec cat "$GH_STUB_ANSWER"\n`)
    chmodSync(join(bin, 'gh'), 0o755)
    const runner = join(dir, 'runner')
    mkdirSync(runner)
    const res = spawnSync('bash', ['-c', run], {
      cwd: work,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        RUNNER_TEMP: runner,
        GITHUB_STEP_SUMMARY: join(runner, 'summary.md'),
        GH_TOKEN: 'x',
        REPO: 'cheese-work/doop',
        PR_NUMBER: '1',
        BASE_SHA: baseSha,
        GH_STUB_ANSWER: answer,
      },
    })
    return { ...res, runner }
  }

  it('judges the live title with the base checker: RC-147 red, marked title green', () => {
    const red = replay(RC147_TITLE, true)
    expect(red.status).toBe(1)
    expect(red.stdout).toContain('ERROR [missing-strategy]')
    const green = replay(`${RC147_TITLE} [squash]`, true)
    expect(green.status).toBe(0)
    expect(green.stdout).toContain('pr-title-strategy: PASS (squash)')
  })

  it('passes a live title holding shell metacharacters through as data: "don\'t", $HOME, backticks', () => {
    const res = replay("fix: don't expand $HOME or `id` (RC-1) [merge]", true)
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('pr-title-strategy: PASS (merge)')
  })

  it("uses the PR's own copy only while the base has no checker, and says so", () => {
    const res = replay(RC147_TITLE, false)
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('head copy')
    expect(readFileSync(join(res.runner, 'summary.md'), 'utf8')).toContain("this PR's own copy")
  })
})
