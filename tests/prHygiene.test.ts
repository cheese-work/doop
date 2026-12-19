import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  evaluatePrHygiene,
  isCodeFile,
  isTestFile,
  parseIssueRefs,
  parseStatsJson,
  // @ts-expect-error plain .mjs script, no type declarations
} from '../scripts/ci/pr-hygiene.mjs'

const SCRIPT = new URL('../scripts/ci/pr-hygiene.mjs', import.meta.url).pathname
const tempDirs: string[] = []
const makeTempDir = (): string => {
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
  ...over,
})

describe('parseIssueRefs & parseStatsJson', () => {
  it('distinguishes Part of from closing keywords and ignores comments/fences', () => {
    const body = ['Part of RC-44', '<!-- Closes RC-14 -->', '```md', 'Fixes RC-14', '```', 'Resolves: RC-99'].join('\n')
    expect(parseIssueRefs(body)).toEqual({ partOf: ['RC-44'], closes: [{ verb: 'Resolves', key: 'RC-99' }] })
  })

  it('parses single and paginated JSON arrays and rejects invalid JSON', () => {
    const paged = '[{"path":"a\\"b.ts","additions":4,"deletions":1}]\n[{"path":"tests/a.test.ts","additions":6}]\n'
    expect(parseStatsJson(paged)).toHaveLength(2)
    expect(() => parseStatsJson('[{"path":"a.ts"}] garbage')).toThrow(/Invalid stats JSON/)
  })
})

describe('evaluatePrHygiene', () => {
  it('allows Part of and rejects Closes/Fixes/Resolves in body or title on protected roots', () => {
    expect(evaluatePrHygiene(baseInput({ body: 'Part of RC-14' })).ok).toBe(true)
    for (const verb of ['Closes', 'Fixes', 'Resolves:']) {
      const res = evaluatePrHygiene(baseInput({ body: `${verb} RC-14` }))
      expect(res.ok).toBe(false)
      expect(res.errors[0]?.code).toBe('closes-protected-root')
    }
    const titleClose = evaluatePrHygiene(baseInput({ title: 'fix: Closes RC-14', body: 'Part of RC-14' }))
    expect(titleClose.ok).toBe(false)
    expect(titleClose.errors.some((e: { code: string }) => e.code === 'closes-protected-root')).toBe(true)
    expect(titleClose.errors.some((e: { code: string }) => e.code === 'closes-and-part-of-conflict')).toBe(true)
    const ticks = evaluatePrHygiene(baseInput({ title: 'fix: handle ``` ticks', body: 'Closes RC-14' }))
    expect(ticks.ok).toBe(false)
    expect(ticks.errors.some((e: { code: string }) => e.code === 'closes-protected-root')).toBe(true)
  })

  it('rejects conflicting Part of + Closes and stacked Closes, while allowing single-PR Closes', () => {
    const conflict = evaluatePrHygiene(baseInput({ body: 'Part of RC-44\nCloses RC-44' }))
    expect(conflict.ok).toBe(false)
    expect(conflict.errors.some((e: { code: string }) => e.code === 'closes-and-part-of-conflict')).toBe(true)
    const stacked = evaluatePrHygiene(baseInput({ body: 'Stack: layer 1/3, base main\nCloses RC-44' }))
    expect(stacked.ok).toBe(false)
    expect(stacked.errors.some((e: { code: string }) => e.code === 'closes-multi-pr-slice')).toBe(true)
    expect(evaluatePrHygiene(baseInput({ title: 'fix(ui): tweak (RC-99)', body: 'Closes RC-99' })).ok).toBe(true)
  })

  it('warns without issue key, warns above 400 logical LOC, fails strictSize, and excludes lockfiles', () => {
    const noKey = evaluatePrHygiene(baseInput({ title: 'chore: cleanup', body: 'Small tidy.' }))
    expect(noKey.ok).toBe(true)
    expect(noKey.warnings.some((w: { code: string }) => w.code === 'missing-issue-link')).toBe(true)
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
    const lockStats = [
      { path: 'bun.lock', additions: 900, deletions: 200 },
      { path: 'src/a.ts', additions: 10, deletions: 2 },
      { path: 'tests/a.test.ts', additions: 15, deletions: 0 },
    ]
    const lock = evaluatePrHygiene(baseInput({ stats: lockStats }))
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
    const docs = evaluatePrHygiene(baseInput({ stats: [{ path: 'docs/guide.md', additions: 25, deletions: 5 }] }))
    expect(docs.ok).toBe(true)
  })
})

describe('pr-hygiene CLI', () => {
  it('checks real git diffs, protected titles, and paginated JSON stats end to end', () => {
    const dir = makeTempDir()
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' })
    const makeFile = (p: string, c: string) => {
      mkdirSync(join(dir, p, '..'), { recursive: true })
      writeFileSync(join(dir, p), c)
    }
    git('init', '-q', '-b', 'main')
    makeFile('README.md', 'init\n')
    git('add', '-A')
    git('commit', '-qm', 'init')
    git('switch', '-q', '-c', 'feat')
    makeFile('src/a.ts', 'export const a = 1\n')
    makeFile('tests/a.test.ts', 'export const t = 1\n')
    git('add', '-A')
    git('commit', '-qm', 'feat')
    const run = (title: string, body: string) =>
      spawnSync(
        process.execPath,
        [SCRIPT, '--title', title, '--body', body, '--base', 'main', '--protected-roots', 'RC-14'],
        { cwd: dir, encoding: 'utf8' },
      )
    expect(run('feat: a (RC-14)', 'Part of RC-14').status).toBe(0)
    expect(run('feat: a (RC-14)', 'Closes RC-14').status).toBe(1)
    const titleBad = run('fix: Closes RC-14', 'Part of RC-14')
    expect(titleBad.status).toBe(1)
    expect(titleBad.stdout + titleBad.stderr).toMatch(/closes-protected-root/)

    const prPath = join(dir, 'pr.json')
    const statsPath = join(dir, 'stats.json')
    writeFileSync(prPath, JSON.stringify({ title: 'chore: json (RC-44)', body: 'Part of RC-44' }))
    writeFileSync(
      statsPath,
      '[{"path":"src/a.ts","additions":10,"deletions":0}]\n[{"path":"tests/a.test.ts","additions":5,"deletions":0}]\n',
    )
    const paged = spawnSync(process.execPath, [SCRIPT, '--pr', prPath, '--stats', statsPath, '--json'], {
      cwd: dir,
      encoding: 'utf8',
    })
    expect(paged.status).toBe(0)
    expect(JSON.parse(paged.stdout)).toMatchObject({ ok: true, logicalLoc: 15 })
  })
})
