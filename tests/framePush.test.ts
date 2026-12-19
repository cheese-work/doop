import { describe, expect, it } from 'vitest'
import { pushApart, pushEase, type PushBox } from '../src/lib/framePush'
import { mountLoadPhase } from '../src/lib/mountLoading'

const box = (id: string, x: number, width = 360, y = 0, height = 780, fixed = false): PushBox => ({
  id,
  x,
  y,
  width,
  height,
  fixed,
})

describe('frames push apart when one grows', () => {
  /* a phone frame at 0, its neighbours 60px apart, as on a page of three screens */
  const home = box('home', 0)
  const row = [box('private', 420), box('before', 840)]

  it('a phone frame turned tablet moves its row along, each keeping its gap', () => {
    const moves = pushApart(home, { ...home, width: 960 }, row)
    expect(Object.fromEntries(moves)).toEqual({ private: 1020, before: 1440 })
  })

  it('shrinking moves nothing', () => {
    expect(pushApart({ ...home, width: 960 }, home, [box('private', 1020)]).size).toBe(0)
  })

  it('a frame far away keeps its place until the growth comes within the room it keeps', () => {
    expect(pushApart(home, { ...home, width: 412 }, [box('far', 2000)]).size).toBe(0)
    /* 2000 - 360 = 1640 of room, capped at 120: a frame 1990 wide would reach 1990 + 120 */
    expect(pushApart(home, { ...home, width: 1990 }, [box('far', 2000)]).get('far')).toBe(2110)
  })

  it('leaves frames off the row, and frames that already overlapped, where they are', () => {
    const below = box('below', 420, 360, 900)
    const under = box('under', 100)
    const moves = pushApart(home, { ...home, width: 960 }, [below, under])
    expect(moves.size).toBe(0)
  })

  it('a locked frame stops the push, and nothing behind it moves', () => {
    const moves = pushApart(home, { ...home, width: 960 }, [box('private', 420, 360, 0, 780, true), box('before', 840)])
    expect(moves.size).toBe(0)
  })

  it('growth to the left pushes frames on the left', () => {
    const right = box('r', 1000)
    const moves = pushApart(right, { ...right, x: 400, width: 960 }, [box('l', 580, 360)])
    /* 'l' ended at 940, 60 before the frame; the frame now starts at 400 */
    expect(moves.get('l')).toBe(400 - 60 - 360)
  })

  it('the ease starts fast, passes the target a little and ends on it', () => {
    expect(pushEase(0)).toBe(0)
    expect(pushEase(1)).toBe(1)
    expect(pushEase(0.25)).toBeGreaterThan(0.5)
    expect(Math.max(...[0.6, 0.7, 0.8, 0.9].map(pushEase))).toBeGreaterThan(1)
  })
})

describe('a mounted frame while its page loads', () => {
  it('says loading, then still loading, and offers Retry only past the long ceiling', () => {
    const limits = { slowMs: 12_000, failMs: 90_000 }
    expect(mountLoadPhase(0, limits)).toBe('loading')
    expect(mountLoadPhase(15_000, limits)).toBe('slow')
    expect(mountLoadPhase(60_000, limits)).toBe('slow')
    expect(mountLoadPhase(90_000, limits)).toBe('failed')
  })
})
