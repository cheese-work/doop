import type { TestProject } from 'vitest/node'
import { startBrowserRig } from './browser.ts'
import { provideTemplate, removeTemplate, runSetup } from './globalSetup.server.ts'

/* The global setup of the projects whose files drive Chromium (vite.config.ts): the shared
   Chromium and the built fixtures' server, plus the database template the server project gets,
   since some browser files start a server too. Both start side by side, once per run
   (runSetup()); vitest runs the projects' setups one after another, so a later project finds
   them started. */
export async function setup(project: TestProject): Promise<void> {
  const run = runSetup()
  run.rig ??= startBrowserRig()
  const [started] = await Promise.all([run.rig, provideTemplate(project)])
  project.provide(
    'browserRig',
    started && { wsEndpoint: started.wsEndpoint, fixtureOrigin: started.fixtureOrigin, builtDir: started.builtDir },
  )
}

export async function teardown(): Promise<void> {
  const run = runSetup()
  const closing = run.rig
  run.rig = undefined
  removeTemplate()
  await (await closing)?.close()
}
