import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * The layer-boundary rule (scripts/lint-import-boundaries.mjs), run the way `bun run lint` runs
 * it: this repo's .oxlintrc.json and oxlint, over probe files laid out like the repo in a scratch
 * directory. It runs through oxlint rather than on its own because JS plugins are an alpha oxlint
 * API: an upgrade that stopped loading or calling the rule would otherwise pass lint in silence.
 * The probes import files that need not exist; the rule only resolves paths.
 */

const root = fileURLToPath(new URL('../', import.meta.url))

/** probe file -> its source -> how many imports the rule reports in it */
const PROBES: [string, string, number][] = [
  /* shared/ imports only shared/ and packages */
  ['shared/server.ts', "import { store } from '../server/store.ts'", 1],
  ['shared/srcTypes.ts', "import type { Frame } from '../src/lib/frames.ts'", 1],
  ['shared/typeImport.ts', "export type Frame = import('../src/lib/frames.ts').Frame", 1],
  ['shared/alias.ts', "import { cn } from '@/lib/utils'", 1],
  ['shared/ok.ts', "import { createHash } from 'node:crypto'\nimport type { Frame } from './types.ts'", 0],
  /* src/ imports no server code */
  ['src/lib/server.ts', "import { env } from '../../server/env.ts'", 1],
  ['src/lib/typeImport.ts', "export type Env = import('../../server/env.ts').Env", 1],
  ['src/lib/serverTypes.ts', "import type { Env } from '../../server/env.ts'", 1],
  ['src/pages/dynamic.tsx', "export const load = () => import('../../server/mcp.ts')", 1],
  ['src/lib/ok.ts', "import { cn } from './utils.ts'\nimport { x } from '../../shared/types.ts'", 0],
  /* server/ imports nothing from src/ */
  ['server/src.ts', "import { cn } from '../src/lib/utils.ts'", 1],
  ['server/srcTypes.ts', "import type { Theme } from '../src/lib/theme.ts'", 1],
  ['server/reexport.ts', "export * from '../src/lib/utils.ts'", 1],
  ['server/worker.cjs', "require('../src/lib/utils.js')", 1],
  /* every module extension TypeScript and Node take is checked */
  ['shared/leak.mts', "import { store } from '../server/store.ts'", 1],
  ['shared/leak.cts', "import { store } from '../server/store.ts'", 1],
  ['src/lib/leak.jsx', "import { env } from '../../server/env.ts'", 1],
  ['server/view.tsx', "import { cn } from '../src/lib/utils.ts'", 1],
  ['server/ok.ts', "import { store } from './store.ts'\nimport { x } from '../shared/types.ts'", 0],
  /* the rule leaves every other folder alone */
  ['scripts/tool.ts', "import { db } from '../server/db/index.ts'", 0],
]

interface Diagnostic {
  code: string
  filename: string
  message: string
}

/** The rule's reports for the probes, oxlint run from `cwd`. */
function lint(cwd: string): Diagnostic[] {
  const oxlint = path.join(root, 'node_modules/oxlint/bin/oxlint')
  const run = spawnSync(process.execPath, [oxlint, '-c', '.oxlintrc.json', '-f', 'json', '.'], {
    cwd,
    encoding: 'utf8',
  })
  if (!run.stdout) throw new Error(`oxlint printed nothing: ${run.stderr}`)
  return (JSON.parse(run.stdout) as { diagnostics: Diagnostic[] }).diagnostics
    .filter((d) => d.code === 'boundaries(layers)')
    .map((d) => ({ ...d, filename: d.filename.split(path.sep).join('/') }))
}

let scratch = ''
let diagnostics: Diagnostic[] = []
let linkedDiagnostics: Diagnostic[] = []

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'doop-import-boundaries-'))
  const dir = path.join(scratch, 'repo')
  await mkdir(path.join(dir, 'scripts'), { recursive: true })
  /* the repo's own config, minus what needs the real project: type-aware rules want its
     tsconfig, and the schema path its node_modules. The file carries comments, which oxlint
     accepts and JSON.parse does not, so TypeScript's config reader parses it. */
  const configPath = path.join(root, '.oxlintrc.json')
  const parsed = ts.parseConfigFileTextToJson(configPath, await readFile(configPath, 'utf8'))
  if (parsed.error) throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, '\n'))
  const { $schema: _schema, options: _options, ...config } = parsed.config as Record<string, unknown>
  await writeFile(path.join(dir, '.oxlintrc.json'), JSON.stringify(config))
  await copyFile(
    path.join(root, 'scripts/lint-import-boundaries.mjs'),
    path.join(dir, 'scripts/lint-import-boundaries.mjs'),
  )
  for (const [file, source] of PROBES) {
    await mkdir(path.join(dir, path.dirname(file)), { recursive: true })
    await writeFile(path.join(dir, file), `${source}\n`)
  }
  diagnostics = lint(dir)
  /* the same checkout opened through a link (a junction on Windows, which needs no rights) */
  const linked = path.join(scratch, 'linked')
  await symlink(dir, linked, 'junction')
  linkedDiagnostics = lint(linked)
}, 60_000)

afterAll(async () => {
  if (scratch) await rm(scratch, { recursive: true, force: true })
})

describe('layer-boundary lint rule', () => {
  it.each(PROBES)('%s: %s', (file, _source, reports) => {
    expect(diagnostics.filter((d) => d.filename === file).map((d) => d.message)).toHaveLength(reports)
  })

  it('says which boundary was crossed and what to do instead', () => {
    expect(diagnostics.find((d) => d.filename === 'server/src.ts')?.message).toBe(
      "'../src/lib/utils.ts' crosses from server/ into src/ (the browser app). server/ does not import the browser app. Move what both sides need into shared/.",
    )
  })

  it('reports the same through a symlinked checkout', () => {
    /* oxlint lints files in parallel, so the order of its reports varies from run to run */
    const reports = (all: Diagnostic[]) => all.map((d) => `${d.filename}: ${d.message}`).sort()
    expect(reports(linkedDiagnostics)).toEqual(reports(diagnostics))
  })
})
