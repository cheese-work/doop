import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, it, vi } from 'vitest'
import { buildMcpServer } from '../server/mcp.ts'
import { RESIDENT_TOOL_NAMES } from '../server/resident.ts'

vi.mock('../server/db/persist.ts', () => ({
  saveCanvas: () => {},
  saveFrame: () => {},
  appendPageAuthor: () => {},
  inheritedAuthors: () => [],
  saveActivity: () => {},
}))

/* The resident agents should be able to do whatever an agent connected over
   MCP can do on a canvas. Every MCP tool is either in the resident set under
   the same name, or listed here with the reason it is not: adding an MCP
   tool without deciding forces this test to fail. */

/** The resident agent does the same thing with differently shaped tools. */
const EQUIVALENT: Record<string, string[]> = {
  get_frame: ['get_frame_html', 'inspect_frame'],
  get_frame_screenshot: ['screenshot_frame'],
  get_component_preview: ['screenshot_component'],
  append_frame_html: ['begin_frame_rewrite', 'append_frame_rewrite', 'commit_frame_rewrite'],
}

/** Already in every resident run's prompt, or meaningless for an agent that lives on one canvas. */
const BY_CONTEXT = [
  'get_guide', // the system prompt carries the guide's sections
  'get_guidelines', // canvas guidelines ride as a system block
  'list_guidelines',
  'get_feedback', // feedback, cards and comments arrive in the kickoff
  'get_comments',
  'list_canvases', // a resident run is scoped to its canvas
  'create_canvas',
  'get_profile',
  'set_bridge_agents', // the chat-bridge watcher's own channel, not an agent's canvas work
  'bridge_heartbeat',
  'list_unacked_comment_events',
  'ack_comment_events',
]

/** Real gaps: MCP agents can do these and resident agents cannot yet. */
const MISSING = [
  'get_canvas',
  'add_comment', // creating new root comments over MCP; resident agents reply and resolve
  'delete_frame',
  'restore_frame',
  'restore_page',
  'archive_frames',
  'list_frame_versions',
  'restore_frame_version',
  'create_page_snapshot', // named page snapshots (CHE-5307): MCP only for now
  'list_page_snapshots',
  'compare_page_snapshots',
  'restore_page_snapshot',
  'set_page_background',
  'set_page_finished', // Move to Finished / Restore (CHE-9468): MCP and REST only for now, a person's call
  'export_frame',
  'upload_asset',
  'check_design_completeness', // the G3 reviewer check (CHE-6078); resident agents do not review
  'lint_frames', // reviewer check; resident agents do not review
  'lock_frame_if_version', // the G5a publish lock (CHE-6626); only the reviewer's publish step locks
  'verify_mount_compile', // the pre-push compile gate (CHE-12866); resident agents do not push Kotlin to git
  'list_mounted_apps', // mount host tools (CHE-12926): the resident agent has no mount host to read
  'upsert_mount_frame',
  'list_linear_issues', // integration tools, registered by their connections
  'get_linear_issue',
]

async function mcpToolNames(): Promise<string[]> {
  const server = buildMcpServer('Test Owner', 'test-owner-id')
  const client = new Client({ name: 'parity-test', version: '1.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
  const { tools } = await client.listTools()
  await client.close()
  await server.close()
  return tools.map((tool) => tool.name)
}

it('gives resident agents every MCP tool, or records why not', async () => {
  const resident = new Set(RESIDENT_TOOL_NAMES)
  const unaccounted = (await mcpToolNames()).filter(
    (name) => !resident.has(name) && !EQUIVALENT[name] && !BY_CONTEXT.includes(name) && !MISSING.includes(name),
  )
  expect(unaccounted).toEqual([])
})

it('keeps the exception lists honest', async () => {
  const mcp = new Set(await mcpToolNames())
  const resident = new Set(RESIDENT_TOOL_NAMES)
  for (const name of [...Object.keys(EQUIVALENT), ...BY_CONTEXT, ...MISSING]) {
    expect(mcp.has(name), `${name} is no longer an MCP tool`).toBe(true)
    expect(resident.has(name), `${name} is now a resident tool; drop it from the exceptions`).toBe(false)
  }
  for (const names of Object.values(EQUIVALENT)) for (const name of names) expect(resident.has(name)).toBe(true)
})

it('gives resident agents the prototype tools', () => {
  expect(RESIDENT_TOOL_NAMES).toEqual(expect.arrayContaining(['get_prototype', 'set_prototype_start']))
})
