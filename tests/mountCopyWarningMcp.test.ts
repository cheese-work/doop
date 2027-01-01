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
  saveFrame: vi.fn(),
  saveComponent: () => {},
  refreshAssetRefs: () => {},
  saveFrameNow: async () => {},
  saveFrameVersion: () => {},
  deleteFrame: () => {},
  listFrameVersions: async () => [],
}))
vi.mock('../server/analytics.ts', async (original) => ({
  ...(await original<typeof import('../server/analytics.ts')>()),
  capture: vi.fn(),
}))
vi.mock('../server/importer.ts', async (original) => ({
  ...(await original<typeof import('../server/importer.ts')>()),
  importPage: async () => ({ title: 'Source snapshot', width: 800, height: 600, html: '<p>Source</p>' }),
}))
vi.mock('../server/resident.ts', () => ({ onFeedback: () => {} }))
vi.mock('../server/distill.ts', () => ({ onDecision: () => {} }))
vi.mock('../server/assets.ts', async (original) => ({
  ...(await original<typeof import('../server/assets.ts')>()),
  imagesForFrames: async () => new Map(),
}))

const { capture } = await import('../server/analytics.ts')
const { saveFrame } = await import('../server/db/persist.ts')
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

it('refuses a new HTML screen on a different page without saving it', async () => {
  vi.mocked(saveFrame).mockClear()
  vi.mocked(capture).mockClear()
  const { text, isError } = await create('Account setup', 'p2')
  expect(isError).toBe(true)
  expect(text).toContain('@Preview')
  expect(text).toContain('push')
  expect(text).toContain('Doop does not build it automatically')
  expect(store.getCanvas('c')!.frames.map((f) => f.id)).toEqual(['mount', 'copy', 'other'])
  expect(saveFrame).not.toHaveBeenCalled()
  expect(capture).toHaveBeenCalledWith(OWNER, 'mount_html_policy', {
    outcome: 'refused',
    via: 'mcp',
    tool: 'create_frame',
  })
})

it('refuses an unlabelled webpage import when the mount is on another page', async () => {
  const canvas = store.getCanvas('c')!
  canvas.pages!.reverse()
  vi.mocked(saveFrame).mockClear()
  vi.mocked(capture).mockClear()
  const result = await call('import_webpage', { canvas_id: 'c', url: 'example.com' })
  expect(result.isError).toBe(true)
  expect(result.text).toContain('@Preview')
  expect(canvas.frames.map(({ id }) => id)).toEqual(['mount', 'copy', 'other'])
  expect(saveFrame).not.toHaveBeenCalled()
  expect(capture).toHaveBeenCalledWith(OWNER, 'mount_html_policy', {
    outcome: 'refused',
    via: 'mcp',
    tool: 'import_webpage',
  })
})

it('defaults to refusing an agent create even if the caller omits policy metadata', async () => {
  const { createImportedWebpageFrame } = await import('../server/webpageImport.ts')
  const actor = actions.resolveActor({ name: 'Tester', kind: 'agent' })
  await expect(createImportedWebpageFrame({ canvasId: 'c', url: 'example.com', actor })).rejects.toThrow(
    'No frame was saved',
  )
  expect(store.getCanvas('c')!.frames).toHaveLength(3)
})

it('saves and counts a reference import with a reason on the other page', async () => {
  const canvas = store.getCanvas('c')!
  canvas.pages!.reverse()
  vi.mocked(capture).mockClear()
  const result = await call('import_webpage', {
    canvas_id: 'c',
    url: 'example.com',
    non_screen_reason: '  Reference snapshot  ',
  })
  expect(result.isError).toBe(false)
  const imported = canvas.frames.find((frame) => frame.name === 'Source snapshot')
  expect(imported).toMatchObject({ pageId: 'p2', nonScreenReason: 'Reference snapshot' })
  expect(capture).toHaveBeenCalledWith(OWNER, 'mount_html_policy', {
    outcome: 'allowed_with_reason',
    via: 'mcp',
    tool: 'import_webpage',
  })
})

it('counts a component main on a mounted canvas and leaves the component tool available', async () => {
  vi.mocked(capture).mockClear()
  const result = await call('create_component', { canvas_id: 'c', name: 'Checkout label', html: '<p>Checkout</p>' })
  expect(result.isError, result.text).toBe(false)
  expect(capture).toHaveBeenCalledWith(OWNER, 'mount_html_policy', {
    outcome: 'allowed_component',
    via: 'mcp',
    tool: 'create_component',
  })
})

describe('an HTML copy of a mounted screen', () => {
  it('refuses an empty streaming frame on the other page', async () => {
    expect((await call('create_frame', { canvas_id: 'c', pageId: 'p2', name: 'Draft', html: '' })).isError).toBe(true)
    expect(store.getCanvas('c')!.frames).toHaveLength(3)
  })

  it('saves a short reason on a non-screen frame and keeps it through a whole-frame edit', async () => {
    const { isError, text } = await call('create_frame', {
      canvas_id: 'c',
      pageId: 'p2',
      name: 'Store asset',
      html: '',
      non_screen_reason: '  Store artwork  ',
    })
    expect(isError).toBe(false)
    expect(text).toContain('Store artwork')
    const frame = store.getCanvas('c')!.frames.find((f) => f.name === 'Store asset')!
    expect(frame.nonScreenReason).toBe('Store artwork')
    expect(capture).toHaveBeenCalledWith(OWNER, 'mount_html_policy', {
      outcome: 'allowed_with_reason',
      via: 'mcp',
      tool: 'create_frame',
    })
    expect((await call('set_frame_html', { frame_id: frame.id, html: PAGE })).isError).toBe(false)
    expect(store.getFrame(frame.id)?.nonScreenReason).toBe('Store artwork')
  })

  it('refuses a blank or overlong reason', async () => {
    for (const non_screen_reason of ['   ', 'x'.repeat(161)]) {
      expect(
        (await call('create_frame', { canvas_id: 'c', pageId: 'p2', name: 'New', html: PAGE, non_screen_reason }))
          .isError,
      ).toBe(true)
    }
    expect(store.getCanvas('c')!.frames).toHaveLength(3)
  })

  it('allows a new HTML frame on a canvas without a mount', async () => {
    const canvas = store.createCanvas('HTML canvas', OWNER)
    expect((await call('create_frame', { canvas_id: canvas.id, name: 'New screen', html: PAGE })).isError).toBe(false)
    expect(canvas.frames).toHaveLength(1)
  })

  it('allows human frame creation and mount frame creation', async () => {
    const human = actions.resolveActor({ name: 'Editor', kind: 'user' })
    expect(
      actions.createFrame('c', { name: 'Browser design', pageId: 'p2', html: PAGE }, human, { kind: 'new' })?.html,
    ).toContain('Premium')
    expect(
      (await call('create_frame', { canvas_id: 'c', pageId: 'p2', name: 'New mount', html: MOUNT_HTML })).isError,
    ).toBe(false)
  })

  it.each([
    ['set_frame_html', { html: PAGE }],
    [
      'set_frame_html',
      { html: '<meta name="doop-missing-screen" content="/api/mounts/apps/sa004/next/?screen=Premium">' + PAGE },
    ],
    ['append_frame_html', { html_chunk: PAGE, start: true, done: true }],
  ])('refuses to turn a mount into an HTML frame via %s', async (tool, args) => {
    const { text, isError } = await call(tool, { frame_id: 'mount', ...args })
    expect(isError).toBe(true)
    expect(text).toContain('change the Kotlin')
    expect(store.getFrame('mount')!.html).toBe(MOUNT_HTML)
  })

  it('does not rule out an automatic build once screen builds are on', async () => {
    vi.stubEnv('DOOP_SCREEN_BUILDS', 'true')
    vi.stubEnv('DOOP_BUILD_POLLER_KEY', 'k'.repeat(32))
    reloadEnv()
    try {
      const { text } = await create('Sa004Premium · logo')
      expect(text).toContain('@Preview')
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
