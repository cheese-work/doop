import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Frame } from '../shared/types.ts'

/** An HTML frame that copies a mounted screen on its page is written, and the agent is told so (RC-639). */
vi.mock('../server/accessReads.ts', () => import('./memoryAccess.ts'))

vi.mock('../server/db/persist.ts', () => ({
  readTasks: async () => ({ tasks: [], feedback: [] }),
  appendPageAuthor: () => {},
  inheritedAuthors: () => [],
  saveTask: () => {},
  saveFeedback: () => {},
  saveComment: () => {},
  saveActivity: () => {},
  saveDecision: () => {},
  saveProposal: () => {},
  saveCanvas: () => {},
  saveFrame: () => {},
  saveFrameNow: async () => {},
  saveFrameVersion: () => {},
  deleteFrame: () => {},
  listFrameVersions: async () => [],
}))
vi.mock('../server/resident.ts', () => ({ onFeedback: () => {} }))
vi.mock('../server/distill.ts', () => ({ onDecision: () => {} }))
vi.mock('../server/assets.ts', async (original) => ({
  ...(await original<typeof import('../server/assets.ts')>()),
  imagesForFrames: async () => new Map(),
}))

const actions = await import('../server/actions.ts')
const { buildMcpServer } = await import('../server/mcp.ts')
const { store } = await import('../server/store.ts')
const { reloadEnv } = await import('../server/env.ts')

const OWNER = 'owner-1'
const MOUNT_HTML =
  '<!doctype html><html><head><meta name="doop-mount" content="/api/mounts/apps/sa004/release/?screen=Sa004Premium"></head><body></body></html>'
const PAGE = '<!doctype html><html><body><h1>Premium</h1></body></html>'
const WARNING = 'NOT THE REAL SCREEN'

const frame = (id: string, name: string, pageId: string, html: string, x: number): Frame =>
  ({
    id,
    canvasId: 'c',
    pageId,
    name,
    x,
    y: 0,
    width: 400,
    height: 800,
    html,
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'x',
  }) as Frame

beforeEach(() => {
  store.init([
    {
      id: 'c',
      name: 'c',
      ownerId: OWNER,
      createdAt: 0,
      updatedAt: 0,
      pages: [
        { id: 'p1', name: 'Release' },
        { id: 'p2', name: 'Archive' },
      ],
      frames: [
        frame('mount', 'Paywall · Premium', 'p1', MOUNT_HTML, 0),
        frame('copy', 'Premium · nền tối (PR #555)', 'p1', PAGE, 500),
        frame('other', 'Connected result · Premium offer', 'p1', PAGE, 1000),
      ],
    },
  ])
  actions.wire(
    () => {},
    () => {},
  )
})

/** Every text the tool answered, as one string. */
async function call(name: string, args: Record<string, unknown>) {
  const server = buildMcpServer('Test Owner', OWNER)
  const client = new Client({ name: 'mount-copy-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  const result = await client.callTool({ name, arguments: { agent_name: 'Tester', ...args } })
  await client.close()
  await server.close()
  const text = (result.content as { text?: string }[]).map((c) => c.text ?? '').join('\n')
  return { text, isError: !!result.isError }
}

const create = (name: string, pageId = 'p1') => call('create_frame', { canvas_id: 'c', pageId, name, html: PAGE })

describe('an HTML copy of a mounted screen', () => {
  it.each(['Sa004Premium · logo mới (PR #554)', 'Premium · nền tối (PR #555)', 'old sa004premium'])(
    'is created, with a warning and the next step: %s',
    async (name) => {
      const { text, isError } = await create(name)
      expect(isError).toBe(false)
      expect(text).toContain('"ok": true')
      expect(text).toContain(WARNING)
      expect(text).toContain('Sa004Premium')
      expect(text).toContain('change the Kotlin')
      expect(text).toContain('push')
      expect(text).toContain('Doop does not build it automatically')
      expect(store.getCanvas('c')!.frames.some((f) => f.name === name)).toBe(true)
    },
  )

  it.each(['Connected result · Premium offer', 'Sa004PremiumOffer', 'Settings · dark'])(
    'is not seen in an unrelated name: %s',
    async (name) => {
      expect((await create(name)).text).not.toContain(WARNING)
    },
  )

  it('is only looked for on the page of the mounted screen', async () => {
    expect((await create('Sa004Premium · logo mới', 'p2')).text).not.toContain(WARNING)
  })

  it('does not rule out an automatic build once screen builds are on', async () => {
    vi.stubEnv('DOOP_SCREEN_BUILDS', 'true')
    vi.stubEnv('DOOP_BUILD_POLLER_KEY', 'k'.repeat(32))
    reloadEnv()
    try {
      const { text } = await create('Sa004Premium · logo')
      expect(text).toContain(WARNING)
      expect(text).toContain('pick the branch for a build')
      expect(text).not.toContain('does not build it automatically')
    } finally {
      vi.unstubAllEnvs()
      reloadEnv()
    }
  })

  it.each([
    ['set_frame_html', { html: PAGE }],
    ['edit_frame_html', { old_str: '<h1>Premium</h1>', new_str: '<h1>Pro</h1>' }],
    ['append_frame_html', { html_chunk: PAGE, start: true, done: true }],
  ])('warns on %s', async (tool, args) => {
    const { text, isError } = await call(tool, { frame_id: 'copy', ...args })
    expect(isError).toBe(false)
    expect(text).toContain(WARNING)
    expect((await call(tool, { frame_id: 'other', ...args })).text).not.toContain(WARNING)
  })

  it('says nothing about the mounted screen itself', async () => {
    store.getFrame('mount')!.name = 'Sa004Premium'
    expect((await call('set_frame_html', { frame_id: 'mount', html: MOUNT_HTML })).text).not.toContain(WARNING)
  })

  it('asks only for an editor visit when a mounted screen has no browser picture', async () => {
    const { text, isError } = await call('get_frame_screenshot', { frame_id: 'mount' })
    expect(isError).toBe(true)
    expect(text).toContain('live mount')
    expect(text).toContain(
      'No browser picture yet. Open /c/c as a signed-in editor, select this frame, and let it draw.',
    )
    const [guidance, diagnostic] = text.split(' Publish picture unavailable ')
    expect(guidance).not.toMatch(/Kotlin|commit|push|build|publish|Next step:/i)
    expect(diagnostic).toBe('(initial build metadata).')
  })
})
