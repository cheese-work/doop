import { rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Diagnostic, lint, scratchRepo } from './lintHarness.ts'

/**
 * The layer-boundary rule (scripts/lint-import-boundaries.mjs), run the way `bun run lint` runs
 * it: this repo's .oxlintrc.json and oxlint, over probe files laid out like the repo in a scratch
 * directory (tests/lintHarness.ts says why). The probes import files that need not exist; the rule
 * only resolves paths.
 */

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

/** The rule's reports for the probes, oxlint run from `cwd`. */
const boundaries = (cwd: string) => lint(cwd).filter((d) => d.code === 'boundaries(layers)')

let scratch = ''
let diagnostics: Diagnostic[] = []
let linkedDiagnostics: Diagnostic[] = []

beforeAll(async () => {
  scratch = await scratchRepo(PROBES)
  const dir = path.join(scratch, 'repo')
  diagnostics = boundaries(dir)
  /* the same checkout opened through a link (a junction on Windows, which needs no rights) */
  const linked = path.join(scratch, 'linked')
  await symlink(dir, linked, 'junction')
  linkedDiagnostics = boundaries(linked)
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
