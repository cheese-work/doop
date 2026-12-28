import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentTurnRequest, AgentTurnResult } from '../server/agentModel.ts'

const { pickModel, run } = vi.hoisted(() => ({
  pickModel: vi.fn(),
  run: vi.fn<(request: AgentTurnRequest) => Promise<AgentTurnResult>>(),
}))

vi.mock('../server/db/persist.ts', () => ({
  readTasks: async () => ({ tasks: [], feedback: [] }),
  hasOpenAgentComments: async () => false,
  refreshAssetRefs: () => {},
  saveCanvas: () => {},
  saveCanvasTrash: async () => true,
  saveTask: () => {},
  saveActivity: () => {},
}))

vi.mock('../server/agentModel.ts', async (load) => ({
  ...(await load<typeof import('../server/agentModel.ts')>()),
  pickModel,
}))

const actions = await import('../server/actions.ts')
const { store } = await import('../server/store.ts')
const { onFeedback } = await import('../server/resident.ts')
const { systemContext } = await import('../server/writePolicy.ts')

const owner = 'ann'
const result: AgentTurnResult = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] }

function canvasWithCards(...requesters: string[]) {
  const canvas = store.createCanvas('Canvas Trash', owner)
  const cards = requesters.map((userId, index) => ({
    id: `${canvas.id}-${index}`,
    agentName: '',
    color: '#000',
    status: 'Review the canvas',
    startedAt: index + 1,
    queuedBy: userId,
    queuedByUserId: userId,
    stage: 0,
    pipeline: ['brand'],
  }))
  actions.hydrateLogs({
    tasks: new Map([[canvas.id, cards]]),
    feedback: new Map(),
    decisions: new Map(),
    proposals: new Map(),
  })
  return { canvas, cards }
}

async function cardIn(canvasId: string, cardId: string) {
  return (await actions.tasks(canvasId)).find((card) => card.id === cardId)
}

beforeEach(() => {
  actions.wire(
    () => {},
    () => {},
  )
  run.mockReset().mockResolvedValue(result)
  pickModel.mockReset().mockImplementation(async (userId: string) => ({
    userId,
    provider: 'anthropic',
    vision: false,
    label: 'Test model',
    run,
  }))
})

it('skips a boot pickup in Trash and runs the same queued card after restore', async () => {
  const {
    canvas,
    cards: [card],
  } = canvasWithCards(owner)
  await store.setCanvasTrash(systemContext(), canvas, owner)
  onFeedback(canvas.id)

  const {
    canvas: live,
    cards: [control],
  } = canvasWithCards('live-owner')
  onFeedback(live.id)
  await vi.waitFor(async () => expect((await cardIn(live.id, control!.id))?.endedAt).toBeDefined())
  expect(pickModel.mock.calls.map(([payer]) => payer)).toEqual(['live-owner'])
  expect(run).toHaveBeenCalledTimes(1)
  expect((await cardIn(canvas.id, card!.id))?.agentName).toBe('')

  await store.setCanvasTrash(systemContext(), canvas, null)
  await vi.waitFor(async () => expect((await cardIn(canvas.id, card!.id))?.endedAt).toBeDefined())
  expect(run).toHaveBeenCalledTimes(2)
})

it('aborts a model turn and leaves the next card queued until restore', async () => {
  const {
    canvas,
    cards: [claimed, waiting],
  } = canvasWithCards(owner, 'next-requester')
  run.mockImplementationOnce(
    ({ signal }) =>
      new Promise<AgentTurnResult>((_resolve, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })
      }),
  )

  onFeedback(canvas.id)
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
  const signal = run.mock.calls[0]![0].signal
  await store.setCanvasTrash(systemContext(), canvas, owner)
  expect(signal?.aborted).toBe(true)
  await vi.waitFor(async () => expect((await cardIn(canvas.id, claimed!.id))?.failureReason).toContain('Trash'))
  expect((await cardIn(canvas.id, waiting!.id))?.agentName).toBe('')
  expect(run).toHaveBeenCalledTimes(1)

  await store.setCanvasTrash(systemContext(), canvas, null)
  await vi.waitFor(async () => expect((await cardIn(canvas.id, waiting!.id))?.endedAt).toBeDefined())
  expect(run).toHaveBeenCalledTimes(2)
})

it('discards a pre-trash model lookup even when the canvas was already restored', async () => {
  const {
    canvas,
    cards: [card],
  } = canvasWithCards(owner)
  let finishLookup: () => void = () => {}
  pickModel.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishLookup = () => resolve({ userId: owner, provider: 'anthropic', label: 'Test model', run })
      }),
  )

  onFeedback(canvas.id)
  await vi.waitFor(() => expect(pickModel).toHaveBeenCalledTimes(1))
  await store.setCanvasTrash(systemContext(), canvas, owner)
  await store.setCanvasTrash(systemContext(), canvas, null)
  finishLookup()

  await vi.waitFor(async () => expect((await cardIn(canvas.id, card!.id))?.endedAt).toBeDefined())
  expect(pickModel).toHaveBeenCalledTimes(2)
  expect(run).toHaveBeenCalledTimes(1)
})
