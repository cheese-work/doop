import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs script, no type declarations
import { evaluatePrHygiene, isCodeFile, isTestFile, parseIssueRefs } from '../scripts/ci/pr-hygiene.mjs'

const SCRIPT = new URL('../scripts/ci/pr-hygiene.mjs', import.meta.url).pathname
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pr-hygiene-cli-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

const baseInput = (over: Record<string, unknown> = {}) => ({
  title: 'chore(ci): add deterministic PR hygiene check (RC-44)',
  body: 'Part of RC-44\n\nAdds native PR checks.',
  stats: [
    { path: 'scripts/ci/pr-hygiene.mjs', additions: 120, deletions: 0 },
    { path: 'tests/prHygiene.test.ts', additions: 80, deletions: 0 },
  ],
  protectedRoots: ['RC-14'],
  maxLoc: 400,
  strictSize: false,
  ...over,
})

describe('parseIssueRefs', () => {
  it('distinguishes Part of from closing keywords and ignores comments/fences', () => {
    const body = ['Part of RC-44', '<!-- Closes RC-14 -->', '```md', 'Fixes RC-14', '```', 'Resolves: RC-99'].join('\n')
    expect(parseIssueRefs(body)).toEqual({ partOf: ['RC-44'], closes: [{ verb: 'Resolves', key: 'RC-99' }] })
  })
})

describe('evaluatePrHygiene', () => {
  it('allows Part of and rejects Closes/Fixes/Resolves on protected multi-PR roots', () => {
    expect(evaluatePrHygiene(baseInput({ body: 'Part of RC-14' })).ok).toBe(true)
    for (const verb of ['Closes', 'Fixes', 'Resolves:']) {
      const res = evaluatePrHygiene(baseInput({ body: `${verb} RC-14` }))
      expect(res.ok).toBe(false)
      expect(res.errors[0]?.code).toBe('closes-protected-root')
    }
  })

  it('rejects conflicting Part of + Closes and stacked Closes, while allowing single-PR Closes', () => {
    const conflict = evaluatePrHygiene(baseInput({ body: 'Part of RC-44\nCloses RC-44' }))
    expect(conflict.ok).toBe(false)
    expect(conflict.errors.some((e: { code: string }) => e.code === 'closes-and-part-of-conflict')).toBe(true)

    const stacked = evaluatePrHygiene(baseInput({ body: 'Stack: layer 1/3, base main\nCloses RC-44' }))
    expect(stacked.ok).toBe(false)
    expect(stacked.errors.some((e: { code: string }) => e.code === 'closes-multi-pr-slice')).toBe(true)

    const single = evaluatePrHygiene(baseInput({ title: 'fix(ui): tweak (RC-99)', body: 'Closes RC-99' }))
    expect(single.ok).toBe(true)
  })

  it('warns when neither title nor body references an issue key', () => {
    const res = evaluatePrHygiene(baseInput({ title: 'chore: cleanup', body: 'Small tidy.' }))
    expect(res.ok).toBe(true)
    expect(res.warnings.some((w: { code: string }) => w.code === 'missing-issue-link')).toBe(true)
  })

  it('warns above 400 logical LOC, fails with strictSize, and excludes lockfiles', () => {
    const big = baseInput({
      stats: [
        { path: 'src/app.ts', additions: 310, deletions: 40 },
        { path: 'tests/app.test.ts', additions: 70, deletions: 0 },
      ],
    })
    const warn = evaluatePrHygiene(big)
    expect(warn.ok).toBe(true)
    expect(warn.logicalLoc).toBe(420)
    expect(warn.warnings.some((w: { code: string }) => w.code === 'diff-size')).toBe(true)
    expect(evaluatePrHygiene({ ...big, strictSize: true }).ok).toBe(false)

    const lock = evaluatePrHygiene(
      baseInput({
        stats: [
          { path: 'bun.lock', additions: 900, deletions: 200 },
          { path: 'src/a.ts', additions: 10, deletions: 2 },
          { path: 'tests/a.test.ts', additions: 15, deletions: 0 },
        ],
      }),
    )
    expect(lock.ok).toBe(true)
    expect(lock.logicalLoc).toBe(27)
    expect(lock.warnings).toEqual([])
  })

  it('requires tests for production code changes and allows docs/config-only PRs', () => {
    expect(isTestFile('tests/app.test.ts')).toBe(true)
    expect(isCodeFile('scripts/ci/pr-hygiene.mjs')).toBe(true)
    expect(isCodeFile('README.md')).toBe(false)

    const noTests = evaluatePrHygiene(baseInput({ stats: [{ path: 'src/app.ts', additions: 20, deletions: 0 }] }))
    expect(noTests.ok).toBe(false)
    expect(noTests.errors.some((e: { code: string }) => e.code === 'missing-tests')).toBe(true)

    const docsOnly = evaluatePrHygiene(baseInput({ stats: [{ path: 'docs/guide.md', additions: 25, deletions: 5 }] }))
    expect(docsOnly.ok).toBe(true)
  })
})

describe('pr-hygiene CLI', () => {
  it('checks real git diffs and JSON inputs end to end', () => {
    const dir = makeTempDir()
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'README.md'), 'init\n')
    git('add', '-A')
    git('commit', '-qm', 'init')
    git('switch', '-q', '-c', 'feat')
    mkdirSync(join(dir, 'src'), { recursive: true })
    mkdirSync(join(dir, 'tests'), { recursive: true })
    writeFileSync(join(dir, 'src/a.ts'), 'export const a = 1\n')
    writeFileSync(join(dir, 'tests/a.test.ts'), 'export const t = 1\n')
    git('add', '-A')
    git('commit', '-qm', 'feat')

    const run = (body: string) =>
      spawnSync(
        process.execPath,
        [SCRIPT, '--title', 'feat: a (RC-14)', '--body', body, '--base', 'main', '--protected-roots', 'RC-14'],
        { cwd: dir, encoding: 'utf8' },
      )

    const ok = run('Part of RC-14')
    expect(ok.status).toBe(0)
    expect(ok.stdout).toMatch(/pr-hygiene: PASS/)

    const bad = run('Closes RC-14')
    expect(bad.status).toBe(1)
    expect(bad.stdout + bad.stderr).toMatch(/closes-protected-root/)
  })
})
