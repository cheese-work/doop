import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentTask, Canvas, TaskFeedback } from '../shared/types.ts'

/*
 * A database a network away: every write lands only after its round trip, so at a shutdown
 * the background writes (a canvas row, a task, a feedback row) are still on their way.
 * `landed` holds each row as the database ends up with it.
 */
const pool = vi.hoisted(() => ({ landed: new Map<string, unknown>(), delay: 0 }))

vi.mock('../server/db/index.ts', () => {
  const send = (land: () => void) =>
    new Promise<void>((resolve) =>
      setTimeout(() => {
        land()
        resolve()
      }, pool.delay),
    )
  const db = {
    insert: () => ({
      values: (row: { id: string }) => ({
        onConflictDoUpdate: () => send(() => pool.landed.set(row.id, row)),
      }),
    }),
  }
  return { db }
})

const persist = await import('../server/db/persist.ts')

beforeEach(() => {
  pool.landed.clear()
  pool.delay = 0
})

it('waits at shutdown for the background writes still on their way, and counts them', async () => {
  pool.delay = 100
  persist.saveCanvas({ id: 'canvas-1', name: 'Pins', frames: [], createdAt: 1, updatedAt: 1 } as unknown as Canvas)
  persist.saveTask('canvas-1', {
    id: 'task-1',
    agentName: 'Ada',
    color: '#000',
    status: 'done',
    startedAt: 1,
  } as AgentTask)
  persist.saveFeedback({ id: 'fb-1', taskId: 'task-1', canvasId: 'canvas-1', text: 'Nice', at: 1 } as TaskFeedback)

  const waiting = await persist.flush(() => undefined)

  expect([...pool.landed.keys()].sort()).toEqual(['canvas-1', 'fb-1', 'task-1'])
  expect(waiting).toEqual({ frames: 0, versions: 0, components: 0, background: 3, awaited: 0 })
})
