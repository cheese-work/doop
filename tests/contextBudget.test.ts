// RC-702: a session loads CLAUDE.md and every file it @-imports, so their total size has a budget.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = resolve(import.meta.dirname, '../scripts/ci/context-budget.mjs')
const big = 'x'.repeat(61_000)
let root = ''

function check(files: Record<string, string>): { ok: boolean; output: string } {
  root = mkdtempSync(join(tmpdir(), 'context-budget-'))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  try {
    return { ok: true, output: execFileSync(process.execPath, [script, root], { encoding: 'utf8', stdio: 'pipe' }) }
  } catch (error) {
    return { ok: false, output: String((error as { stderr: string }).stderr) }
  }
}

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('context budget', () => {
  it('passes on the repository itself', () => {
    expect(() => execFileSync(process.execPath, [script], { stdio: 'pipe' })).not.toThrow()
  })

  it('fails on a large file imported through a chain, and names it', () => {
    const result = check({
      'CLAUDE.md': '@docs/INDEX.md\n',
      'docs/INDEX.md': '- [@BIG.md](BIG.md) - an @ in link text imports the file\n',
      'docs/BIG.md': big,
    })
    expect(result.ok).toBe(false)
    expect(result.output).toContain('Largest: docs/BIG.md')
  })

  it('does not count a plain link or a path in code', () => {
    const result = check({
      'CLAUDE.md': '[BIG.md](BIG.md), `@BIG.md`\n\n```\n@BIG.md\n```\n',
      'BIG.md': big,
    })
    expect(result.ok).toBe(true)
  })
})
