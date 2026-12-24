// Owner rule (RC-359): no server or host GPU. A person's own browser renders on their GPU; every Chrome this
// repo starts itself is CPU only.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const launch = vi.hoisted(() => vi.fn(async (_options: { args?: string[] }) => ({})))
vi.mock('puppeteer-core', () => ({ default: { launch } }))
vi.mock('../server/env.ts', () => ({
  env: { CHROME_PATH: process.execPath, RENDER_CONCURRENCY: 1 },
  windowsBrowserDirectories: () => [],
}))

const root = path.join(import.meta.dirname, '..')
const sources = ['server', 'cli', 'scripts', 'tests'].flatMap((dir) =>
  (fs.readdirSync(path.join(root, dir), { recursive: true }) as string[])
    .filter((file) => /\.(tsx?|[cm]?js|sh)$/.test(file) && !file.endsWith('noHostGpu.test.ts'))
    .map((file) => ({ file: `${dir}/${file}`, text: fs.readFileSync(path.join(root, dir, file), 'utf8') })),
)

describe('zero host GPU', () => {
  it('starts the render browser with the GPU off', async () => {
    const { launchBrowser } = await import('../server/screenshot.ts')
    await launchBrowser()
    expect(launch.mock.calls[0]?.[0].args).toContain('--disable-gpu')
  })

  it('turns the GPU off at every launch in the repo', () => {
    /* launchOptions() carries CHROME_FLAGS, checked below */
    const found = sources.flatMap(({ file, text }) =>
      [...text.matchAll(/\b(?:chromium|puppeteer)\??\.launch(?:PersistentContext|Server)?\(/g)]
        .map((match) => text.slice(match.index, match.index + 600))
        /* launchBrowser's own call is the test above; clientGpu.ts is the Mac-only opt-in tested below */
        .filter(
          (call) =>
            !['server/screenshot.ts', 'tests/clientGpu.ts'].includes(file) &&
            !/^[^(]*\([^)]*(--disable-gpu|launchOptions\()/.test(call),
        )
        .map(() => file),
    )
    expect(found).toEqual([])
  })

  it('keeps the perf scripts on the CPU', async () => {
    const { CHROME_FLAGS } = await import('../scripts/perf/measure-canvas-load.ts')
    expect(CHROME_FLAGS).toContain('--disable-gpu')
  })

  it('never asks for a hardware GPU', () => {
    const hardware = /gl-egl|--enable-gpu|--ignore-gpu-blocklist|--use-(?:angle|gl)=(?!swiftshader)/
    expect(sources.filter(({ text }) => hardware.test(text)).map((s) => s.file)).toEqual([])
  })
})

/* correction on RC-359 (comment 01a2a60d): the perf run must still be able to measure the GPU a viewer draws on */
describe('the client-GPU perf run', () => {
  it('stays on the CPU unless DOOP_RC290_CLIENT_GPU is 1', async () => {
    const { clientGpuLauncher } = await import('./clientGpu.ts')
    for (const optIn of [undefined, '', '0']) expect(clientGpuLauncher(optIn, 'darwin')).toBeUndefined()
  })

  it.each(['linux', 'win32'] as const)('is refused on %s', async (platform) => {
    const { clientGpuLauncher } = await import('./clientGpu.ts')
    expect(() => clientGpuLauncher('1', platform)).toThrow('macOS only')
  })

  it('leaves the GPU on for a Mac that asked', async () => {
    const { clientGpuLauncher } = await import('./clientGpu.ts')
    launch.mockClear()
    await clientGpuLauncher('1', 'darwin')!()
    expect(launch.mock.calls[0]?.[0].args).not.toContain('--disable-gpu')
  })
})
