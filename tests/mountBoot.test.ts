import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MOUNT_BOOT_COLD_LIMIT,
  MOUNT_BOOT_TIMEOUT_MS,
  MOUNT_BOOT_WARM_LIMIT,
  createBootScheduler,
  mountBootPriority,
} from '../src/lib/mountBoot'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** Requests `ids` (priority = their distance) and returns the ids granted so far, in grant order. */
function setup(distances: Record<string, number>) {
  const scheduler = createBootScheduler()
  const granted: string[] = []
  const cancels = new Map<string, () => void>()
  for (const [id, d] of Object.entries(distances))
    cancels.set(
      id,
      scheduler.request(
        id,
        () => d,
        () => granted.push(id),
      ),
    )
  return { scheduler, granted, cancels }
}

describe('mount boot scheduler', () => {
  it('boots the frame nearest the viewport centre first, alone, until a mount is ready', () => {
    const { granted } = setup({ far: 900, near: 10, mid: 300 })
    expect(granted).toEqual([])
    vi.advanceTimersByTime(0)
    expect(MOUNT_BOOT_COLD_LIMIT).toBe(1)
    expect(granted).toEqual(['near'])
    vi.advanceTimersByTime(MOUNT_BOOT_TIMEOUT_MS - 1)
    expect(granted).toEqual(['near'])
  })

  it('opens up to the warm limit once the first mount is ready, nearest first', () => {
    const { scheduler, granted } = setup({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8 })
    vi.advanceTimersByTime(0)
    scheduler.ready('a')
    vi.advanceTimersByTime(0)
    expect(MOUNT_BOOT_WARM_LIMIT).toBeGreaterThan(1)
    expect(granted).toEqual(['a', ...['b', 'c', 'd'].slice(0, MOUNT_BOOT_WARM_LIMIT)])
    /* each further ready frees one slot */
    scheduler.ready('b')
    vi.advanceTimersByTime(0)
    expect(granted).toHaveLength(2 + MOUNT_BOOT_WARM_LIMIT)
  })

  it('boots a selected frame (priority 0) at once, past the limit', () => {
    const { scheduler, granted } = setup({ a: 5, b: 6 })
    vi.advanceTimersByTime(0)
    expect(granted).toEqual(['a'])
    scheduler.request(
      'picked',
      () => 0,
      () => granted.push('picked'),
    )
    vi.advanceTimersByTime(0)
    expect(granted).toEqual(['a', 'picked'])
  })

  it('frees a slot when the boot times out, so one stuck mount cannot hold the queue', () => {
    const { granted } = setup({ a: 1, b: 2 })
    vi.advanceTimersByTime(0)
    expect(granted).toEqual(['a'])
    vi.advanceTimersByTime(MOUNT_BOOT_TIMEOUT_MS + 1)
    expect(granted).toEqual(['a', 'b'])
  })

  it('a cancelled request is never granted and frees its slot', () => {
    const { granted, cancels } = setup({ a: 1, b: 2 })
    cancels.get('a')!()
    vi.advanceTimersByTime(0)
    expect(granted).toEqual(['b'])
  })

  it('cancelling a granted boot frees its slot for the next frame', () => {
    const { granted, cancels } = setup({ a: 1, b: 2 })
    vi.advanceTimersByTime(0)
    cancels.get('a')!()
    vi.advanceTimersByTime(0)
    expect(granted).toEqual(['a', 'b'])
  })

  it('re-reads priority when it picks: a frame panned to the centre jumps the queue', () => {
    const scheduler = createBootScheduler()
    const dist = { a: 1, b: 50, c: 100 }
    const granted: string[] = []
    for (const id of ['a', 'b', 'c'] as const)
      scheduler.request(
        id,
        () => dist[id],
        () => granted.push(id),
      )
    vi.advanceTimersByTime(0)
    dist.c = 2
    scheduler.ready('a')
    vi.advanceTimersByTime(0)
    expect(granted.slice(0, 2)).toEqual(['a', 'c'])
  })
})

describe('mountBootPriority', () => {
  const stage = { width: 1000, height: 800 }
  const frame = (x: number, y: number) => ({ x, y, width: 200, height: 200 })
  const view = { x: 0, y: 0, zoom: 1 }
  it('is 0 for a selected frame', () => {
    expect(mountBootPriority(frame(0, 0), view, stage, true)).toBe(0)
  })
  it('grows with distance from the stage centre', () => {
    const centre = mountBootPriority(frame(400, 300), view, stage, false)
    const edge = mountBootPriority(frame(0, 0), view, stage, false)
    expect(centre).toBeGreaterThan(0)
    expect(edge).toBeGreaterThan(centre)
  })
})
