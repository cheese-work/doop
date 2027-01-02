import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { describe, expect, it } from 'vitest'

/* RC-266 (RC-265 S1). drizzle applies a journal entry only when its `when` is newer than the newest
   migration the database already has. The live fork database has applied every entry up to the fork
   baseline below (cheese/main f85af43a). An upstream sync that keeps upstream's own `when` values, or
   slots upstream entries in among the fork's, leaves those entries older than the baseline, and drizzle
   skips their DDL on the live database without an error. So every upstream sync appends upstream
   migrations after the baseline, renumbered, each with a fresh, strictly increasing `when`. */
const FORK_BASELINE = { idx: 75, tag: '0075_comment_annotation', when: 1797253821002 }
/* cheese/main when RC-480 integrated mount comparisons: a deployed database may already have applied this entry. */
const MAIN_HEAD = { idx: 87, tag: '0087_mount_shots', when: 1798479282275 }
/* cheese/main after adding the required Compose policy for mounted canvases. */
const COMPOSE_POLICY_BASELINE = { idx: 88, tag: '0088_non_screen_reason', when: 1798712490348 }
const COMMENT_MOUNT_BASELINE = { idx: 89, tag: '0089_comment_mount_source', when: 1798885602588 }
const BASELINES = [FORK_BASELINE, MAIN_HEAD, COMPOSE_POLICY_BASELINE, COMMENT_MOUNT_BASELINE]

/* Upstream schema that each sync stage must bring to an already-migrated fork database. */
const UPSTREAM_TABLES = [
  'skills',
  'component_revisions',
  'storybook_sources', // v0.16.0
  'jwks', // v0.18.0 (RC-480): upstream 0067-0073, filed here as 0090-0096
  'oauth_client',
  'oauth_client_assertion',
  'oauth_client_consent',
  'oauth_client_resource',
  'oauth_opaque_access_token',
  'oauth_refresh_token',
  'oauth_resource',
  'cli_agent_preferences',
  'folders',
  'folder_grants',
  'user_groups',
  'user_group_members',
]
const UPSTREAM_COLUMNS = [
  'tasks.agent_key',
  'components.render_rev',
  'component_revisions.render_rev',
  'workspaces.link_sharing',
  'webhooks.canvas_id', // v0.17.0 (RC-265 S2): upstream 0066_agent_webhooks, filed here as 0082
  'webhooks.created_by_agent', // v0.17.0
  'canvas_members.role', // v0.18.0
  'canvases.folder_id',
  'canvases.thumbnail_frame_id',
  'canvases.preview_frame_id',
  'workspaces.approvals',
  'workspaces.personal_canvases',
  'assets.describe_skipped',
  'frames.non_screen_reason',
  'comments.mount_source',
]
const UPSTREAM_INDEXES = [
  'skills_scope_handle_idx',
  'storybook_sources_canvas_url_idx', // v0.16.0
  'activity_canvas_at_idx', // v0.18.0
  'tasks_open_idx',
  'folders_workspace_idx',
  'user_group_members_user_idx',
  'user_groups_workspace_idx',
]
/* from here on the sync renumbers upstream DDL, so each statement must survive running twice */
const RERUNNABLE_FROM = 90

type Entry = { idx: number; tag: string; when: number }
type Journal = { entries: Entry[] }

const MIGRATIONS = path.resolve('server/db/migrations')
const readJournal = async () =>
  JSON.parse(await readFile(path.join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as Journal

/** Tables, columns, indexes and constraints of the public schema, one sorted line each. */
async function describeSchema(client: PGlite): Promise<string[]> {
  const columns = await client.query<{ line: string }>(
    `SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') AS line
       FROM information_schema.columns WHERE table_schema = 'public'`,
  )
  const indexes = await client.query<{ line: string }>(
    `SELECT 'index ' || indexdef AS line FROM pg_indexes WHERE schemaname = 'public'`,
  )
  const constraints = await client.query<{ line: string }>(
    `SELECT 'constraint ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS line
       FROM pg_constraint WHERE connamespace = 'public'::regnamespace`,
  )
  return [...columns.rows, ...indexes.rows, ...constraints.rows].map((row) => row.line).sort()
}

/** A migrations folder holding the journal entries up to and including `tag`: what a database migrated there has. */
async function baselineFolder(journal: Journal, tag: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'doop-sync-baseline-'))
  await mkdir(path.join(dir, 'meta'))
  /* by position, not by idx: a naive merge files upstream entries under idx numbers the fork already
     used, and they are not what the live database has */
  const entries = journal.entries.slice(0, journal.entries.findIndex((entry) => entry.tag === tag) + 1)
  expect(entries.at(-1)?.tag).toBe(tag)
  await writeFile(path.join(dir, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }))
  for (const entry of entries) {
    await copyFile(path.join(MIGRATIONS, `${entry.tag}.sql`), path.join(dir, `${entry.tag}.sql`))
  }
  return dir
}

describe('upstream sync migrations (RC-266)', () => {
  it.each(BASELINES)('keeps $tag where a live database has it', async (baseline) => {
    const { entries } = await readJournal()
    expect(entries.find((entry) => entry.idx === baseline.idx)).toEqual(expect.objectContaining(baseline))
  })

  it('numbers entries in increasing order, with unique tag numbers and an SQL file each', async () => {
    const { entries } = await readJournal()
    const numbers = entries.map((entry) => entry.tag.slice(0, 4))
    expect(new Set(numbers).size).toBe(entries.length)
    entries.forEach((entry, position) => {
      if (position > 0) expect(entry.idx).toBeGreaterThan(entries[position - 1]!.idx)
      if (entry.idx > FORK_BASELINE.idx) expect(entry.tag.slice(0, 5)).toBe(`${String(entry.idx).padStart(4, '0')}_`)
      expect(existsSync(path.join(MIGRATIONS, `${entry.tag}.sql`))).toBe(true)
    })
  })

  it('gives every entry after the baseline a strictly increasing `when`, newer than every earlier entry', async () => {
    const { entries } = await readJournal()
    const after = entries.findIndex((entry) => entry.idx === FORK_BASELINE.idx) + 1
    expect(after).toBeGreaterThan(0)
    let newest = Math.max(...entries.slice(0, after).map((entry) => entry.when))
    const stale = entries
      .slice(after)
      .filter((entry) => {
        const ok = entry.when > newest
        newest = Math.max(newest, entry.when)
        return !ok
      })
      .map((entry) => entry.tag)
    expect(stale).toEqual([])
  })

  it('runs the renumbered upstream DDL a second time without an error', { timeout: 120_000 }, async () => {
    const journal = await readJournal()
    const client = new PGlite()
    try {
      await migrate(drizzle(client), { migrationsFolder: MIGRATIONS })
      const before = await describeSchema(client)
      for (const entry of journal.entries.filter((candidate) => candidate.idx >= RERUNNABLE_FROM)) {
        const sql = await readFile(path.join(MIGRATIONS, `${entry.tag}.sql`), 'utf8')
        for (const statement of sql.split('--> statement-breakpoint')) await client.exec(statement)
      }
      expect(await describeSchema(client)).toEqual(before)
    } finally {
      await client.close()
    }
  })

  it.each(BASELINES)(
    'brings a database migrated at $tag to the fresh-install schema, upstream tables included',
    { timeout: 120_000 },
    async ({ tag }) => {
      const journal = await readJournal()
      const baseline = await baselineFolder(journal, tag)
      const live = new PGlite()
      const fresh = new PGlite()
      try {
        await migrate(drizzle(live), { migrationsFolder: baseline })
        if (tag !== FORK_BASELINE.tag) {
          await live.exec(`
            INSERT INTO mount_shots (frame_id, canvas_id, mount_url, build_id, png, taken_at, changed_by)
            VALUES ('test-frame', 'test-canvas', '/test-mount/', 'test-build', 'cGljdHVyZQ==', 1, 'Test')
          `)
        }
        await migrate(drizzle(live), { migrationsFolder: MIGRATIONS }) // the boot on this branch
        if (tag !== FORK_BASELINE.tag) {
          const { rows } = await live.query("SELECT build_id, png FROM mount_shots WHERE frame_id = 'test-frame'")
          expect(rows).toEqual([{ build_id: 'test-build', png: 'cGljdHVyZQ==' }])
        }
        await migrate(drizzle(fresh), { migrationsFolder: MIGRATIONS })
        const upgraded = await describeSchema(live)
        expect(upgraded).toEqual(await describeSchema(fresh))
        const tables = upgraded.filter((line) => !line.startsWith('index ') && !line.startsWith('constraint '))
        const missing = [
          ...UPSTREAM_TABLES.filter((table) => !tables.some((line) => line.startsWith(`${table}.`))),
          ...UPSTREAM_COLUMNS.filter((column) => !tables.some((line) => line.startsWith(`${column} `))),
          ...UPSTREAM_INDEXES.filter((index) => !upgraded.some((line) => line.includes(`INDEX ${index} `))),
        ]
        expect(missing).toEqual([])
      } finally {
        await live.close()
        await fresh.close()
        await rm(baseline, { recursive: true, force: true })
      }
    },
  )
})
