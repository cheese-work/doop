import { beforeEach, describe, expect, it, vi } from 'vitest'

/** RC-503: the queue a builder polls. Deadlines are applied when somebody looks. */

let queue: typeof import('../server/screenBuilds.ts')
const ask = (n: number, branch = 'main') =>
  queue.requestBuild({ repo: 'sample-org/shop', branch, sha: String(n).padStart(40, '0') })
const states = () => queue.buildJobs('Sample-Org/Shop').map((job) => job.state)
const minutes = (n: number) => vi.advanceTimersByTime(n * 60_000)

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  queue = await import('../server/screenBuilds.ts')
})

describe('the screen build queue (RC-503)', () => {
  it('keeps one job per repository and commit, and queues it anew when it failed', () => {
    ask(1)
    ask(1)
    expect(states()).toEqual(['queued'])
    const { id } = queue.takeBuild()!
    expect(ask(1).state).toBe('building')
    expect(queue.takeBuild()).toBeNull()
    expect(queue.reportBuild(id, 'failed', 'x'.repeat(400))).toBe(true)
    expect(queue.buildJobs('sample-org/shop')[0]!.reason).toHaveLength(300)
    expect(ask(1).state).toBe('queued')
  })

  it('answers a finished build to its own branch and builds it again for another', () => {
    ask(1)
    queue.reportBuild(queue.takeBuild()!.id, 'ready')
    expect(ask(1).state).toBe('ready')
    expect(ask(1, 'release')).toMatchObject({ state: 'queued', branch: 'release' })
  })

  it('builds a commit again when its branch moved back to it', () => {
    ask(1)
    queue.reportBuild(queue.takeBuild()!.id, 'ready')
    ask(2)
    queue.reportBuild(queue.takeBuild()!.id, 'ready')
    expect(ask(1).state).toBe('queued')
    expect(queue.takeBuild()!.sha).toBe('1'.padStart(40, '0'))
  })

  it('takes one result for a job, and none for a job nobody took', () => {
    ask(1)
    expect(queue.reportBuild('unknown', 'ready')).toBe(false)
    const { id } = queue.takeBuild()!
    expect(queue.reportBuild(id, 'ready')).toBe(true)
    expect(queue.reportBuild(id, 'failed')).toBe(false)
    expect(states()).toEqual(['ready'])
  })

  it('refuses an eleventh waiting build', () => {
    for (let n = 1; n <= 10; n++) ask(n)
    expect(() => ask(11)).toThrow(/too many builds/)
  })

  it('fails a job the builder never reported, and a late report changes nothing', () => {
    ask(1)
    const { id } = queue.takeBuild()!
    minutes(61)
    expect(queue.buildJobs('sample-org/shop')[0]).toMatchObject({
      state: 'failed',
      reason: 'The builder took this job and never reported back.',
    })
    expect(queue.reportBuild(id, 'ready')).toBe(false)
  })

  it('fails a job no builder takes, but not one waiting behind a running build', () => {
    ask(1)
    minutes(16)
    expect(states()).toEqual(['failed'])

    ask(2)
    ask(3)
    queue.takeBuild()
    minutes(30)
    expect(states()).toEqual(['failed', 'building', 'queued'])
  })
})
