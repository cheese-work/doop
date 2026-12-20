import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
