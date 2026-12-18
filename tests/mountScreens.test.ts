import { describe, expect, it } from 'vitest'
import { sameScreenMatch, type ScreenFrame, type ScreenState } from '../src/lib/mountScreens'
import { parseMountMessage } from '../src/lib/neutralMountBridge'

const frame = (id: string, x: number, extra: Partial<ScreenFrame> = {}): ScreenFrame => ({
  id,
  x,
  y: 0,
  width: 360,
  height: 780,
  ...extra,
})

describe('a mounted screen that reaches what another frame shows', () => {
  const frames = [frame('home', 0), frame('private', 420), frame('settings', 2000)]
  const states: Record<string, ScreenState> = {
    home: { startScreen: '04-home', screen: '13-private-home' },
    private: { startScreen: '13-private-home', screen: '13-private-home' },
    settings: { startScreen: '34-settings', screen: '34-settings' },
  }

  it('names the frame whose own screen it now shows', () => {
    expect(sameScreenMatch('home', frames, states)).toEqual({ frameId: 'private', screen: '13-private-home' })
  })

  it('says nothing while a frame shows its own screen', () => {
    expect(sameScreenMatch('private', frames, states)).toBeNull()
    expect(
      sameScreenMatch('home', frames, { ...states, home: { startScreen: '04-home', screen: '04-home' } }),
    ).toBeNull()
  })

  it('says nothing when no other frame starts on that screen', () => {
    expect(
      sameScreenMatch('home', frames, { ...states, home: { startScreen: '04-home', screen: '07-browser-menu' } }),
    ).toBeNull()
  })

  it('leaves out hidden frames and frames that have not reported yet', () => {
    expect(sameScreenMatch('home', [frames[0]!, frame('private', 420, { hidden: true })], states)).toBeNull()
    expect(sameScreenMatch('home', frames, { home: states.home! })).toBeNull()
  })

  it('picks the nearest of two frames on the same screen', () => {
    const two = [...frames, frame('far-private', 6000)]
    const st = { ...states, 'far-private': { startScreen: '13-private-home', screen: '13-private-home' } }
    expect(sameScreenMatch('home', two, st)?.frameId).toBe('private')
  })
})

describe('the mount:screen message', () => {
  it('carries the screen a mount now shows', () => {
    expect(
      parseMountMessage({
        protocol: 'doop-mount/v1',
        type: 'mount:screen',
        preview: '34-settings',
        label: '34 Settings',
      }),
    ).toEqual({ type: 'mount:screen', preview: '34-settings', label: '34 Settings' })
  })

  it('drops an empty or oversized screen', () => {
    expect(parseMountMessage({ protocol: 'doop-mount/v1', type: 'mount:screen', preview: '' })).toBeNull()
    expect(parseMountMessage({ protocol: 'doop-mount/v1', type: 'mount:screen', preview: 'x'.repeat(300) })).toBeNull()
  })
})
