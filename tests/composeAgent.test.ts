import { describe, expect, it, vi } from 'vitest'
import { mountMarkerHtml } from '../shared/mountApps.ts'
import { ComposeBroker, composePreviews, composeScreen, wireComposeEditor } from '../server/composeAgent.ts'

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

it('refuses a full history before Apply without evicting accepted previews; reads remain available', async () => {
  const command = { frameId: 'full', url: '/api/mounts/apps/test/main/?screen=Home', content: 'x'.repeat(1_000_000) }
  composePreviews.set(
    'full',
    Array.from({ length: 8 }, () => command),
  )
  const dispatch = vi.fn(async () => {
    throw new Error('READ_CONTROL')
  })
  wireComposeEditor(dispatch, () => {})
  const frame = { id: 'full', html: mountMarkerHtml(command.url) } as Parameters<typeof composeScreen>[0]
  const actor = { name: 'Codex', kind: 'agent' as const, color: 'blue' }
  try {
    await expect(
      composeScreen(frame, { frame_id: 'full', file_path: 'Home.kt', content: 'new', base_sha256: 'old' }, actor),
    ).rejects.toThrow('Preview history full')
    expect(dispatch).not.toHaveBeenCalled()
    expect(composePreviews.get('full')).toHaveLength(8)
    await expect(composeScreen(frame, { frame_id: 'full' }, actor)).rejects.toThrow('READ_CONTROL')
    expect(dispatch).toHaveBeenCalledTimes(1)
  } finally {
    composePreviews.clear()
  }
})

it('keeps a frame busy until its request finishes and releases it after a refused edit', async () => {
  let reply!: (value: string) => void
  wireComposeEditor(
    () =>
      new Promise<string>((resolve) => {
        reply = resolve
      }),
    () => {},
  )
  const frame = { id: 'busy', html: mountMarkerHtml('/api/mounts/apps/test/main/?screen=Home') } as Parameters<
    typeof composeScreen
  >[0]
  const input = { frame_id: 'busy', file_path: 'Home.kt', content: 'new', base_sha256: 'old' }
  const actor = { name: 'Codex', kind: 'agent' as const, color: 'blue' }
  const first = composeScreen(frame, input, actor)
  await expect(composeScreen(frame, input, actor)).rejects.toThrow('busy')
  reply(JSON.stringify({ error: 'Runtime refused' }))
  await expect(first).rejects.toThrow('Runtime refused')
  wireComposeEditor(
    async () => JSON.stringify({ error: 'Retry reached editor' }),
    () => {},
  )
  await expect(composeScreen(frame, input, actor)).rejects.toThrow('Retry reached editor')
})
