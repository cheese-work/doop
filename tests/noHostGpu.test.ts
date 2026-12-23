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
        /* launchBrowser's own call is the test above */
        .filter((call) => file !== 'server/screenshot.ts' && !/^[^(]*\([^)]*(--disable-gpu|launchOptions\()/.test(call))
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
