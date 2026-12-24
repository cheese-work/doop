/* The one launch in the repo that leaves the GPU on (owner rule RC-359): a perf run on a Mac, which measures the GPU a
   viewer's own browser draws on. Asked for with DOOP_RC290_CLIENT_GPU=1; anything but macOS counts as a server or
   host and is refused. */
import puppeteer, { type Browser } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot.ts'

/** How to launch the client-GPU browser, or undefined for the default: the shared CPU browser. */
export function clientGpuLauncher(
  optIn = process.env.DOOP_RC290_CLIENT_GPU,
  platform: NodeJS.Platform = process.platform,
): (() => Promise<Browser>) | undefined {
  if (optIn !== '1') return undefined
  if (platform !== 'darwin') throw new Error('DOOP_RC290_CLIENT_GPU=1 is for macOS only: no server or host GPU')
  return () =>
    puppeteer.launch({
      executablePath: findBrowserPath() ?? undefined,
      headless: true,
      args: ['--no-first-run', '--disable-extensions', '--hide-scrollbars'],
    })
}
