import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
// @ts-expect-error plain .mjs script, no type declarations
import { inventory } from '../scripts/migration-inventory.mjs'
// @ts-expect-error plain .mjs script, no type declarations
import { checkImmutable } from '../scripts/migration-gate.mjs'

/* CHE-5474 C-8.3 on this PR's real files: the predecessor (cheese/main 7d5d03c, the revision C00 runs)
   is frozen in a fixture. The candidate must keep every applied migration's name, bytes and journal
   entry, and append the upstream migrations newer than the ledger. */
const dir = path.resolve('server/db/migrations')
const readJson = async (p: string) => JSON.parse(await readFile(p, 'utf8')) as never

it('the candidate keeps every migration the C00 ledger has applied (C-8.3)', async () => {
  const pred = (await readJson(path.resolve('tests/fixtures/migration-predecessor.json'))) as {
    migrations: { name: string; sha256: string }[]
    journal: { entries: { tag: string; when: number }[] }
  }
  const ledger = pred.journal.entries.map((e) => ({
    hash: pred.migrations.find((m) => m.name === `${e.tag}.sql`)!.sha256,
    created_at: e.when,
  }))
  const r = checkImmutable({
    ledger,
    predecessorJournal: pred.journal,
    predecessorMigrations: pred.migrations,
    candidateJournal: await readJson(path.join(dir, 'meta/_journal.json')),
    candidateMigrations: (await inventory(dir)).migrations,
  })
  expect(r).toMatchObject({ ok: true })
  /* 0046-0054 came in with the 0.14 merge, 0055-0065 (upstream 0049-0059, renumbered) with 0.15.0, 0066 is the G3 attestation + Multica task id, 0067 is canvases.project_id (CHE-6624), 0068 is the lifecycle UI schema (CHE-9389), 0069 is comment_events.actor_kind (CHE-9326), 0070 is the frame lock columns (CHE-8992), 0071 is the frame_pins tables (CHE-7062), 0072 is the ledger_landings receipt table (CHE-9675), 0073 is comments.source_ref, 0074 is the page_authors ledger (CHE-7082), 0075 is comments.annotation (CHE-12867), 0076-0081 are upstream v0.16.0 0060-0065, renumbered (RC-266), 0082 is upstream v0.17.0 0066 agent_webhooks, renumbered (RC-346), 0083 is the github_logins table (RC-459), 0084 is the followed screen-build branch (RC-647), 0085 versions stored GitHub logins (RC-459) */
  expect(r.newMigrations).toHaveLength(44)
  expect(r.newMigrations?.slice(-4)).toEqual([
    '0086_canvas_trash.sql',
    '0087_mount_shots.sql',
    '0088_non_screen_reason.sql',
    '0089_ask_pairs.sql',
  ])
})

it('orders the Ask pairs migration after the applied non-screen reason migration', async () => {
  const journal = (await readJson(path.join(dir, 'meta/_journal.json'))) as {
    entries: { tag: string; when: number }[]
  }
  const base = journal.entries.find((entry) => entry.tag === '0088_non_screen_reason')!
  const ask = journal.entries.find((entry) => entry.tag === '0089_ask_pairs')!
  expect(ask.when).toBeGreaterThan(base.when)
})
