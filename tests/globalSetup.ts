import { sweepLeftovers } from './leftovers.ts'
import { requireNodeVersion } from './nodeVersion.ts'

/* Runs on every vitest invocation, whichever files it selects, so it holds only what every run
   needs. What servers and Chromium need is each project's own setup (tests/globalSetup.server.ts,
   tests/globalSetup.browser.ts), which vitest runs only when one of that project's files is
   selected. */

/* what killed runs left behind, swept alongside the run rather than before it (tests/leftovers.ts) */
let sweep: Promise<void> | undefined

export function setup(): void {
  requireNodeVersion()
  sweep = sweepLeftovers()
}

export async function teardown(): Promise<void> {
  /* the projects' teardowns run first, so a long backlog never keeps this run's own browser
     and folders alive */
  await sweep
}
