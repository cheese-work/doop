import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MOUNT_BOOT_CONCURRENCY,
  MOUNT_BOOT_TIMEOUT_MS,
  finishMountBoot,
  forgetMountBoot,
  hasMountBootSlot,
  requestMountBoot,
  resetMountBootForTests,
  HIDDEN_DISTANCE,
  setMountBootHidden,
} from '../src/lib/mountBootQueue'

const ids = Array.from({ length: 8 }, (_, i) => `m${i}`)
/** the queue grants slots in a microtask, once a whole commit's requests and hides are in */
const flush = () => Promise.resolve()
const granted = () => ids.filter(hasMountBootSlot)

describe('mount boot queue', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    resetMountBootForTests()
    vi.useRealTimers()
  })

  it('boots one frame alone first, so it has the whole connection', async () => {
    ids.forEach((id, i) => requestMountBoot(id, 100 - i))
    await flush()
    /* the nearest of the batch: m7 (distance 93) */
    expect(granted()).toEqual(['m7'])
  })

  it('lets the next ones in once the first is ready, nearest first', async () => {
    requestMountBoot('m0', 50)
    ids.slice(1).forEach((id, i) => requestMountBoot(id, 10 + i))
    await flush()
    /* m1 is the nearest (10) */
    expect(granted()).toEqual(['m1'])
    finishMountBoot('m1', true)
    await flush()
    expect(granted()).toHaveLength(1 + MOUNT_BOOT_CONCURRENCY)
    expect(granted()).toEqual(['m1', 'm2', 'm3', 'm4'])
    finishMountBoot('m2', true)
    await flush()
    expect(hasMountBootSlot('m5')).toBe(true)
  })

  it('picks the nearest of those waiting, the selection (0) before any', async () => {
    requestMountBoot('m0', 5)
    await flush()
    requestMountBoot('m1', 90)
    requestMountBoot('m2', 0)
    requestMountBoot('m3', 40)
    requestMountBoot('m4', 70)
    requestMountBoot('m5', 80)
    finishMountBoot('m0', true)
    await flush()
    expect(hasMountBootSlot('m2')).toBe(true)
    expect(hasMountBootSlot('m3')).toBe(true)
    expect(hasMountBootSlot('m4')).toBe(true)
    expect(hasMountBootSlot('m5')).toBe(false)
    expect(hasMountBootSlot('m1')).toBe(false)
  })

  it('frees a slot after the timeout when a mount never says ready', async () => {
    requestMountBoot('m0', 1)
    await flush()
    requestMountBoot('m1', 2)
    await flush()
    expect(hasMountBootSlot('m1')).toBe(false)
    vi.advanceTimersByTime(MOUNT_BOOT_TIMEOUT_MS)
    await flush()
    expect(hasMountBootSlot('m1')).toBe(true)
  })

  it('gives the place back when a frame stops wanting an iframe', async () => {
    requestMountBoot('m0', 1)
    await flush()
    requestMountBoot('m1', 2)
    forgetMountBoot('m0')
    await flush()
    expect(hasMountBootSlot('m0')).toBe(false)
    expect(hasMountBootSlot('m1')).toBe(true)
  })
})

describe('mount boot queue: a page switch', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    resetMountBootForTests()
    vi.useRealTimers()
  })

  it('a hidden frame still booting gives its slot to the visible page, and keeps its right to render', async () => {
    requestMountBoot('old', 1)
    await flush()
    requestMountBoot('new', 2)
    await flush()
    expect(hasMountBootSlot('new')).toBe(false)
    setMountBootHidden('old', true)
    await flush()
    expect(hasMountBootSlot('new')).toBe(true)
    expect(hasMountBootSlot('old')).toBe(true)
  })

  it('a hidden frame still waiting queues behind every visible one, however near it is', async () => {
    requestMountBoot('old', 1)
    await flush()
    requestMountBoot('hiddenWaiting', 2)
    requestMountBoot('visibleFar', 5000)
    await flush()
    setMountBootHidden('hiddenWaiting', true)
    setMountBootHidden('old', true)
    await flush()
    expect(hasMountBootSlot('visibleFar')).toBe(true)
    expect(hasMountBootSlot('hiddenWaiting')).toBe(false)
  })

  it('a frame shown again waits by its own distance once more', async () => {
    requestMountBoot('old', 1)
    await flush()
    requestMountBoot('a', 2)
    requestMountBoot('b', 5000)
    await flush()
    setMountBootHidden('a', true)
    setMountBootHidden('a', false, 2)
    setMountBootHidden('old', true)
    await flush()
    expect(hasMountBootSlot('a')).toBe(true)
    expect(hasMountBootSlot('b')).toBe(false)
  })

  it('a hidden waiter is never granted the free slot, so the incoming page gets it at once', async () => {
    /* page 1: three never-ready mounts, created in this order; page 2 enqueues after the switch has hidden them */
    ;['o0', 'o1', 'o2'].forEach((id, i) => requestMountBoot(id, 1 + i))
    await flush()
    ;['o0', 'o1', 'o2'].forEach((id) => setMountBootHidden(id, true))
    await flush()
    expect(hasMountBootSlot('o1')).toBe(false)
    expect(hasMountBootSlot('o2')).toBe(false)
    requestMountBoot('in0', 1)
    await flush()
    expect(hasMountBootSlot('in0')).toBe(true)
    vi.advanceTimersByTime(MOUNT_BOOT_TIMEOUT_MS)
    await flush()
    expect(hasMountBootSlot('o1')).toBe(false)
  })

  it('a frame requested while hidden waits until it is shown', async () => {
    requestMountBoot('h', HIDDEN_DISTANCE)
    await flush()
    expect(hasMountBootSlot('h')).toBe(false)
    setMountBootHidden('h', false, 3)
    await flush()
    expect(hasMountBootSlot('h')).toBe(true)
  })

  it('a request between two hides of an interleaved switch gives an outgoing waiter no right to render', async () => {
    /* creation order across both pages: old-first, incoming, old-second, old-third */
    requestMountBoot('old-first', 1)
    await flush()
    requestMountBoot('old-second', 2)
    requestMountBoot('old-third', 3)
    await flush()
    expect(hasMountBootSlot('old-second')).toBe(false)
    /* the switch's effects, in that order, without a microtask between them */
    setMountBootHidden('old-first', true)
    requestMountBoot('incoming', 5000)
    setMountBootHidden('old-second', true)
    setMountBootHidden('old-third', true)
    await flush()
    expect(hasMountBootSlot('incoming')).toBe(true)
    expect(hasMountBootSlot('old-second')).toBe(false)
    expect(hasMountBootSlot('old-third')).toBe(false)
    vi.advanceTimersByTime(MOUNT_BOOT_TIMEOUT_MS)
    await flush()
    expect(hasMountBootSlot('old-second')).toBe(false)
    expect(hasMountBootSlot('old-third')).toBe(false)
  })
})
