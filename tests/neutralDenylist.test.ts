import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs script, no type declarations
import { isAllowedDenylistPath, scanFilesForDenylist } from '../scripts/ci/neutral-denylist.mjs'

const FORBIDDEN_LOWER = 'coo' + 'per'
const FORBIDDEN_MIXED = 'Coo' + 'per'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'neutral-denylist-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('neutral-denylist check', () => {
  it('allows only the AGPL texts: LICENSE, cursor-plugin/LICENSE and vscode-extension/LICENSE', () => {
    expect(isAllowedDenylistPath('LICENSE')).toBe(true)
    expect(isAllowedDenylistPath('cursor-plugin/LICENSE')).toBe(true)
    expect(isAllowedDenylistPath('vscode-extension/LICENSE')).toBe(true)
    expect(isAllowedDenylistPath('src/LICENSE')).toBe(false)
    expect(isAllowedDenylistPath('README.md')).toBe(false)
  })

  it('flags forbidden strings in filenames and file contents (case-insensitive)', () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, 'src'), { recursive: true })
    mkdirSync(join(dir, 'cursor-plugin'), { recursive: true })
    writeFileSync(join(dir, 'LICENSE'), `GNU AFFERO ${FORBIDDEN_LOWER}ation`)
    writeFileSync(join(dir, 'cursor-plugin', 'LICENSE'), `GNU AFFERO ${FORBIDDEN_LOWER}ation`)
    writeFileSync(join(dir, 'src', 'clean.ts'), 'export const externalRenderer = true\n')
    writeFileSync(join(dir, 'src', 'badContent.ts'), `export const name = '${FORBIDDEN_MIXED}'\n`)
    writeFileSync(join(dir, 'src', `${FORBIDDEN_LOWER}File.ts`), 'export const ok = 1\n')

    const hits = scanFilesForDenylist(dir, [
      'LICENSE',
      'cursor-plugin/LICENSE',
      'src/clean.ts',
      'src/badContent.ts',
      `src/${FORBIDDEN_LOWER}File.ts`,
    ])

    expect(hits).toEqual([
      { path: 'src/badContent.ts', line: 1, reason: 'content' },
      { path: `src/${FORBIDDEN_LOWER}File.ts`, line: 0, reason: 'filename' },
    ])
  })

  it('scans files containing NUL bytes for forbidden ASCII content', () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, 'assets'), { recursive: true })
    const nulPayload = Buffer.concat([
      Buffer.from([0x00, 0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a]),
      Buffer.from(`header-${FORBIDDEN_MIXED}-trailer\n`, 'ascii'),
    ])
    writeFileSync(join(dir, 'assets', 'binary-payload.bin'), nulPayload)
    writeFileSync(join(dir, 'assets', 'clean.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]))

    const hits = scanFilesForDenylist(dir, ['assets/binary-payload.bin', 'assets/clean.bin'])
    expect(hits).toEqual([{ path: 'assets/binary-payload.bin', line: 2, reason: 'content' }])
  })

  it('passes cleanly when no forbidden strings exist outside LICENSE files', () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'LICENSE'), `GNU AFFERO ${FORBIDDEN_LOWER}ation`)
    writeFileSync(join(dir, 'src', 'externalRendererBridge.ts'), 'export const version = "external-renderer.v0.5.0"\n')

    const hits = scanFilesForDenylist(dir, ['LICENSE', 'src/externalRendererBridge.ts'])
    expect(hits).toEqual([])
  })
})
