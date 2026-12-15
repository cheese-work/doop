import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MOUNT_BOOT_CONCURRENCY,
  MOUNT_BOOT_TIMEOUT_MS,
  finishMountBoot,
  forgetMountBoot,
  hasMountBootSlot,
  requestMountBoot,
  resetMountBootForTests,
} from '../src/lib/mountBootQueue'

const ids = Array.from({ length: 8 }, (_, i) => `m${i}`)
const granted = () => ids.filter(hasMountBootSlot)

describe('mount boot queue', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    resetMountBootForTests()
    vi.useRealTimers()
  })

  it('boots one frame alone first, so it has the whole connection', () => {
    ids.forEach((id, i) => requestMountBoot(id, 100 - i))
    expect(granted()).toEqual(['m0'])
  })

  it('lets the next ones in once the first is ready, nearest first', () => {
    requestMountBoot('m0', 50)
    ids.slice(1).forEach((id, i) => requestMountBoot(id, 10 + i))
    expect(granted()).toEqual(['m0'])
    finishMountBoot('m0', true)
    expect(granted()).toEqual(['m0', 'm1', 'm2', 'm3'].slice(0, 1 + MOUNT_BOOT_CONCURRENCY))
    expect(granted()).toHaveLength(1 + MOUNT_BOOT_CONCURRENCY)
    finishMountBoot('m1', true)
    expect(hasMountBootSlot('m4')).toBe(true)
  })

  it('picks the nearest of those waiting, the selection (0) before any', () => {
    requestMountBoot('m0', 5)
    requestMountBoot('m1', 90)
    requestMountBoot('m2', 0)
    requestMountBoot('m3', 40)
    finishMountBoot('m0', true)
    expect(hasMountBootSlot('m2')).toBe(true)
    expect(hasMountBootSlot('m3')).toBe(true)
    expect(hasMountBootSlot('m1')).toBe(true)
  })

  it('frees a slot after the timeout when a mount never says ready', () => {
    requestMountBoot('m0', 1)
    requestMountBoot('m1', 2)
    expect(hasMountBootSlot('m1')).toBe(false)
    vi.advanceTimersByTime(MOUNT_BOOT_TIMEOUT_MS)
    expect(hasMountBootSlot('m1')).toBe(true)
  })

  it('gives the place back when a frame stops wanting an iframe', () => {
    requestMountBoot('m0', 1)
    requestMountBoot('m1', 2)
    forgetMountBoot('m0')
    expect(hasMountBootSlot('m0')).toBe(false)
    expect(hasMountBootSlot('m1')).toBe(true)
  })
})
