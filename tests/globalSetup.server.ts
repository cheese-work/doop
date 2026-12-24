import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestProject } from 'vitest/node'
import type { BrowserRig } from './browser.ts'
import { buildTemplate } from './harness.ts'
import { requireNodeVersion } from './nodeVersion.ts'

/* The global setup of the projects whose files start servers (vite.config.ts): the migrated
   PGlite template every integration server is copied from, in its own temp directory so
   overlapping runs in one checkout never see each other's files, and one compile cache for the
   run (the first server parses the source, the rest load its code). The browser projects'
   setup (tests/globalSetup.browser.ts) provides the same template. A run of unit files builds
   none. */

interface RunSetup {
  template?: Promise<{ dir: string; compileCache: string }>
  rig?: Promise<BrowserRig | null>
  made: string[]
}

/** What the projects' setups share, built once per run however many projects ask. Vitest loads
 *  a global setup file afresh for every project that names it, so this lives on the process
 *  rather than in a module variable. */
export function runSetup(): RunSetup {
  const run = globalThis as typeof globalThis & { doopTestRun?: RunSetup }
  run.doopTestRun ??= { made: [] }
  return run.doopTestRun
}

export async function provideTemplate(project: TestProject): Promise<void> {
  requireNodeVersion()
  const run = runSetup()
  run.template ??= (async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'doop-test-template-'))
    const compileCache = mkdtempSync(path.join(tmpdir(), 'doop-test-compile-cache-'))
    run.made.push(dir, compileCache)
    await buildTemplate(dir, compileCache)
    return { dir, compileCache }
  })()
  const { dir, compileCache } = await run.template
  project.provide('templateDir', dir)
  project.provide('compileCache', compileCache)
}

/* every project that provided the template tears down; the first one removes it */
export function removeTemplate(): void {
  const run = runSetup()
  for (const dir of run.made.splice(0)) rmSync(dir, { recursive: true, force: true })
  run.template = undefined
}

export { provideTemplate as setup, removeTemplate as teardown }
