import { describe, expect, it } from 'vitest'
import { backgroundFixture, startMountHost } from '../scripts/perf/background-tab-fixture.ts'
import { spread, windowRates, type Sample } from '../scripts/perf/measure-background-tab.ts'
import { detectMountUrl } from '../shared/mountApps.ts'

const sample = (over: Partial<Sample>): Sample => ({
  at: 0,
  visibility: 'hidden',
  cpu: { renderer: 0, browser: 0, gpu: 0, utility: 0, server: 0, serverChrome: 0 },
  pss: { renderer: 0, browser: 0, gpu: 0, utility: 0, server: 0, serverChrome: 0 },
  jsHeap: 0,
  iframes: 0,
  mountPages: 0,
  webgl: 0,
  intervals: {},
  counts: { timers: 0, requests: 0, socketIn: 0 },
  ...over,
})

describe('background tab measurement', () => {
  it('builds a fixture with the shape of the slow canvas', () => {
    const { pages, frames } = backgroundFixture('http://127.0.0.1:1')
    const first = frames.filter((f) => f.pageId === pages[0]!.id)
    expect(first.filter((f) => f.width === 393 && detectMountUrl(f.html!))).toHaveLength(44)
    const boards = first.filter((f) => f.width === 4400 && f.height === 900)
    expect(boards).toHaveLength(5)
    expect(boards.every((f) => f.html!.includes('<img'))).toBe(true)
    expect(frames.filter((f) => f.pageId === pages[1]!.id && f.width === 4150)).toHaveLength(5)
  })

  it('turns two samples into per-minute rates', () => {
    const start = sample({})
    const end = sample({
      at: 30_000,
      cpu: { renderer: 1.5, browser: 0.3, gpu: 0, utility: 0, server: 0.6, serverChrome: 0 },
      counts: { timers: 30, requests: 2, socketIn: 5, 'GET /api/x': 1 },
    })
    const rates = windowRates(start, end)
    expect(rates.cpuPerMinute.renderer).toBeCloseTo(3)
    expect(rates.cpuPerMinute.server).toBeCloseTo(1.2)
    expect(rates.perMinute).toMatchObject({ timers: 60, requests: 4, socketIn: 10, 'GET /api/x': 2 })
  })

  it('gives the spread over runs', () => {
    expect(spread([3, 1, 2])).toEqual({ min: 1, median: 2, max: 3 })
  })

  it('serves a stand-in mount page and its build id', async () => {
    const host = await startMountHost()
    try {
      const page = await fetch(`${host.url}/apps/fixture/main/?screen=S1`)
      expect(await page.text()).toContain('doop-mount/v1')
      const meta = await fetch(`${host.url}/apps/fixture/main/meta.json`)
      expect(await meta.json()).toEqual({ buildId: 'fixture-1' })
      expect(host.hits()).toBe(2)
    } finally {
      await host.close()
    }
  })
})
