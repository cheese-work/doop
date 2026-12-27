import { describe, expect, it, vi } from 'vitest'
import { ComposeBroker } from '../server/composeAgent.ts'

describe('Compose editor broker', () => {
  it('binds replies to the selected editor and refuses concurrent changes', async () => {
    const broker = new ComposeBroker()
    let request = ''
    const result = broker.request('frame', 'editor', (id) => {
      request = id
    })
    expect(broker.reply(request, 'other', 'wrong')).toBe(false)
    await expect(broker.request('frame', 'editor', () => {})).rejects.toThrow('busy')
    expect(broker.reply(request, 'editor', 'picture')).toBe(true)
    await expect(result).resolves.toBe('picture')
    expect(broker.reply(request, 'editor', 'duplicate')).toBe(false)
  })
  it('accepts completion after the old deadline within the client work budget', async () => {
    vi.useFakeTimers()
    const broker = new ComposeBroker()
    let id = ''
    const result = broker.request('f', 'e', (requestId) => {
      id = requestId
    })
    await vi.advanceTimersByTimeAsync(30000)
    expect(broker.reply(id, 'e', 'done')).toBe(true)
    await expect(result).resolves.toBe('done')
    vi.useRealTimers()
  })
  it('expires without claiming that a possibly applied edit failed', async () => {
    vi.useFakeTimers()
    const result = new ComposeBroker().request('f', 'e', () => {})
    const assertion = expect(result).rejects.toThrow('unknown')
    await vi.advanceTimersByTimeAsync(40000)
    await assertion
    vi.useRealTimers()
  })
})
