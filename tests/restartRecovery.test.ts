import { beforeAll, expect, it, vi } from 'vitest'
import type { drizzle as pgliteDrizzle } from 'drizzle-orm/pglite'
import { db } from '../server/db/index.ts'
import * as t from '../server/db/schema.ts'
import { settleInterruptedWork } from '../server/db/persist.ts'
import { AGENT_ROLES } from '../shared/agents.ts'

vi.mock('../server/db/index.ts', async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { drizzle } = await import('drizzle-orm/pglite')
  const schema = await import('../server/db/schema.ts')
  return { db: drizzle(new PGlite(), { schema }) }
})

beforeAll(async () => {
  const { migrate } = await import('drizzle-orm/pglite/migrator')
  await migrate(db as unknown as ReturnType<typeof pgliteDrizzle>, { migrationsFolder: 'server/db/migrations' })
}, 30_000)

it('fails only the feedback a resident run had taken when the server restarts', async () => {
  const builtIn = AGENT_ROLES[0]!.name
  const claim = (id: string, claimedBy: string, claimedByResident: boolean | null) => ({
    id,
    taskId: 'task',
    canvasId: 'canvas',
    agentName: claimedBy,
    fromName: 'Owner',
    text: 'tighten the spacing',
    at: 1,
    deliveredAt: 2,
    claimedBy,
    claimedByResident,
  })
  await db
    .insert(t.feedback)
    .values([
      claim('resident', 'My custom agent', true),
      claim('legacy-built-in', builtIn, null),
      claim('outside', 'Claude Code', false),
      claim('outside-sharing-a-name', builtIn, false),
      claim('legacy-outside', 'Claude Code', null),
    ])

  await settleInterruptedWork(10)

  const rows = await db.select({ id: t.feedback.id, failedAt: t.feedback.failedAt }).from(t.feedback)
  expect(Object.fromEntries(rows.map((row) => [row.id, row.failedAt]))).toEqual({
    resident: 10,
    'legacy-built-in': 10,
    outside: null,
    'outside-sharing-a-name': null,
    'legacy-outside': null,
  })
})
