import { describe, expect, it, vi } from 'vitest'
import { mountMarkerHtml } from '../shared/mountApps.ts'
import {
  ComposeBroker,
  composePreviews,
  composeScreen,
  wireComposeEditor,
  retainComposePreview,
} from '../server/composeAgent.ts'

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
    await vi.advanceTimersByTimeAsync(40_000)
    expect(broker.reply(id, 'e', 'done')).toBe(true)
    await expect(result).resolves.toBe('done')
    vi.useRealTimers()
  })
  it('expires without claiming that a possibly applied edit failed', async () => {
    vi.useFakeTimers()
    const result = new ComposeBroker().request('f', 'e', () => {})
    const assertion = expect(result).rejects.toThrow('unknown')
    await vi.advanceTimersByTimeAsync(55_000)
    await assertion
    vi.useRealTimers()
  })
})

it.each(['frames', 'commands', 'characters'])(
  'canvas A fills %s; canvas B still reaches its editor and A recent history remains',
  async (limit) => {
    const command = { frameId: 'A-cold', url: '/api/mounts/apps/test/main/?screen=Home', content: 'x' }
    if (limit === 'frames')
      for (let i = 0; i < 99; i++) composePreviews.set('A-cold-' + i, [{ ...command, frameId: 'A-cold-' + i }])
    if (limit === 'commands')
      composePreviews.set(
        'A-cold',
        Array.from({ length: 999 }, () => command),
      )
    if (limit === 'characters') composePreviews.set('A-cold', [{ ...command, content: 'x'.repeat(7_999_999) }])
    const recent = { ...command, frameId: 'A-recent', content: 'a', baseSha256: 'original' }
    composePreviews.set('A-recent', [recent])
    const dispatch = vi.fn(async () => {
      throw new Error('B editor reached')
    })
    wireComposeEditor(dispatch, () => {})
    const frame = { id: 'B', html: mountMarkerHtml(command.url) } as Parameters<typeof composeScreen>[0]
    try {
      await expect(
        composeScreen(
          frame,
          { frame_id: 'B', file_path: 'Home.kt', content: 'b', base_sha256: 'original' },
          { name: 'Codex', kind: 'agent', color: 'blue' },
        ),
      ).rejects.toThrow('B editor reached')
      expect(dispatch).toHaveBeenCalledTimes(1)
      retainComposePreview({ ...command, frameId: 'B', content: 'b' })
      expect(composePreviews.get('B')?.at(-1)?.content).toBe('b')
      expect(composePreviews.get('A-recent')).toEqual([recent])
      expect([...composePreviews.keys()].some((id) => id.startsWith('A-cold'))).toBe(limit === 'frames')
    } finally {
      composePreviews.clear()
    }
  },
)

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

it('checkpoints a hot frame from the original SHA and replaces old-build history', () => {
  try {
    for (let i = 0; i <= 1000; i++)
      retainComposePreview({
        frameId: 'hot',
        url: 'mount',
        filePath: 'Home.kt',
        content: String(i),
        baseSha256: String(i - 1),
        buildId: 'old',
      })
    expect(composePreviews.get('hot')).toMatchObject([{ content: '1000', baseSha256: '-1' }])
    retainComposePreview({
      frameId: 'hot',
      url: 'mount',
      filePath: 'Home.kt',
      content: 'rebuilt',
      baseSha256: 'new-base',
      buildId: 'new',
    })
    expect(composePreviews.get('hot')).toMatchObject([{ content: 'rebuilt', baseSha256: 'new-base', buildId: 'new' }])
    expect(composePreviews.get('hot')).toHaveLength(1)
  } finally {
    composePreviews.clear()
  }
})
