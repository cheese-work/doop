import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentTask, ElementComment, TaskFeedback } from '../shared/types.ts'

/* The queue functions mirror every claim into Postgres and broadcast it; a
   unit test only cares about which items get claimed, so both are stubbed. */
vi.mock('../server/db/persist.ts', () => ({
  appendPageAuthor: () => {},
  inheritedAuthors: () => [],
  saveTask: () => {},
  saveFeedback: () => {},
  saveComment: () => {},
  saveNewComment: async () => {},
  findCommentRow: async () => undefined,
  loadCommentThread: async () => [],
  saveActivity: () => {},
  saveDecision: () => {},
  saveProposal: () => {},
}))

const actions = await import('../server/actions.ts')
const { DEFAULT_ROLE_ID, roleName } = await import('../shared/agents.ts')

const AGENT = roleName(DEFAULT_ROLE_ID)
const CANVAS = 'canvas-1'

/**
 * A run must bill exactly ONE person. Before this, a sweep claimed every
 * pending item for a role and ran them all on whichever connected account was
 * found first — so one collaborator's ChatGPT subscription paid for another's
 * cards. These tests pin the ordering and the isolation between requesters.
 */

function card(id: string, userId: string | undefined, at: number): AgentTask {
  return {
    id,
    agentName: '',
    color: '#000',
    status: `card ${id}`,
    startedAt: at,
    queuedBy: userId ?? 'legacy',
    ...(userId ? { queuedByUserId: userId } : {}),
    stage: 0,
  }
}

function seed(opts: { tasks?: AgentTask[]; feedback?: TaskFeedback[]; comments?: ElementComment[] }) {
  actions.hydrateLogs({
    tasks: new Map([[CANVAS, opts.tasks ?? []]]),
    feedback: new Map([[CANVAS, opts.feedback ?? []]]),
    comments: new Map([[CANVAS, opts.comments ?? []]]),
    activity: new Map(),
    decisions: new Map(),
    proposals: new Map(),
  })
}

beforeEach(() => {
  actions.wire(
    () => {},
    () => {},
  )
  seed({})
})

it('keeps two edits of the same target in separate runs so each reply can own its render', () => {
  const scope = { frameId: 'checkout', selector: '#pay' }
  seed({
    tasks: [
      { ...card('blue', 'alice', 1000), scope, status: 'Make Pay blue' },
      { ...card('green', 'alice', 2000), scope, status: 'Make Pay green' },
    ],
  })
  const claimed = actions.takeQueuedCardsFor(CANVAS, AGENT, 'alice')
  actions.recordWorkReply(CANVAS, { cardIds: claimed.map((c) => c.id), feedbackIds: [] }, 'Made Pay blue')
  expect(
    actions
      .getTasks(CANVAS)
      .filter((c) => c.reply)
      .map((c) => c.id),
  ).toEqual(['blue'])
})
it('clears the failed attempt and preserves the selected target on retry', () => {
  const scope = { frameId: 'checkout', selector: '#pay' }
  const task = {
    ...card('a', 'alice', 1),
    scope,
    failedAt: 3,
    reply: 'old',
    askRender: { frameId: 'checkout', previewId: 'old', buildId: 'B' },
  }
  seed({ tasks: [task] })
  actions.retryCard(CANVAS, 'a', 'alice')
  const [retry] = actions.takeQueuedCardsFor(CANVAS, AGENT, 'alice')
  expect(retry?.scope).toEqual(scope)
  expect(retry?.reply).toBeUndefined()
  expect(retry?.askRender).toBeUndefined()
})
