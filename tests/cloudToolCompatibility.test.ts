import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it } from 'vitest'
import { buildMcpServer } from '../server/mcp.ts'

// doop.design tools exposed to agents on 2026-12-30 (RC-1318).
const cloudTools = [
  'append_frame_html',
  'create_canvas',
  'create_canvas_page',
  'create_component',
  'create_components',
  'create_folder',
  'create_frame',
  'create_tokens',
  'create_webhook',
  'delete_canvas',
  'delete_component',
  'delete_folder',
  'delete_frame',
  'delete_webhook',
  'duplicate_canvas',
  'edit_frame_html',
  'export_frame',
  'export_layer',
  'export_to_canva',
  'finish_repo_card',
  'generate_image',
  'get_canvas',
  'get_comments',
  'get_component',
  'get_component_preview',
  'get_feedback',
  'get_frame',
  'get_frame_screenshot',
  'get_guide',
  'get_guidelines',
  'get_linear_issue',
  'get_page_insights',
  'get_profile',
  'get_prototype',
  'get_tokens',
  'import_component',
  'import_figma',
  'import_from_canva',
  'import_psd',
  'import_storybook',
  'import_webpage',
  'insert_instance',
  'inspect_frame',
  'list_backgrounds',
  'list_canvases',
  'list_components',
  'list_folders',
  'list_frame_versions',
  'list_guidelines',
  'list_linear_issues',
  'list_posthog_pages',
  'list_storybook_components',
  'list_webhooks',
  'move_canvas',
  'publish_library',
  'read_repo_files',
  'reply_to_comment',
  'report_issue',
  'resolve_comment',
  'restore_component',
  'restore_component_version',
  'restore_frame_version',
  'save_decision',
  'search_icons',
  'search_images',
  'search_inspiration',
  'search_logos',
  'set_canvas_pages',
  'set_canvas_thumbnail',
  'set_frame_approval',
  'set_frame_html',
  'set_guidelines',
  'set_page_background',
  'set_prototype_start',
  'set_status',
  'set_token_themes',
  'set_tokens',
  'share_feedback',
  'sync_component',
  'sync_storybook',
  'take_repo_cards',
  'test_webhook',
  'update_canvas',
  'update_component',
  'update_folder',
  'update_frame',
  'update_instances',
  'update_library_everywhere',
  'upload_asset',
  'upload_font',
  'view_website',
]
const exceptions: Record<string, string> = {
  import_figma: 'Editable import follows the Figma connection and frame browser in RC-1318.',
  create_folder: 'Folder APIs are part of the upstream v0.18 sync (#346).',
  delete_folder: 'Upstream folder API in #346.',
  list_folders: 'Upstream folder API in #346.',
  move_canvas: 'Upstream folder API in #346.',
  update_folder: 'Upstream folder API in #346.',
  delete_canvas: 'Canvas lifecycle writes use the private instance’s canvas UI.',
  duplicate_canvas: 'Canvas duplication uses the private instance’s canvas UI.',
  set_canvas_thumbnail: 'Cloud canvas thumbnail tool is outside this port.',
  export_to_canva: 'Canva outbound connection is outside this port.',
  import_from_canva: 'Canva inbound connection is outside this port.',
  get_page_insights: 'Cloud analytics integration is outside this port.',
  list_posthog_pages: 'Cloud analytics integration is outside this port.',
  import_psd: 'PSD import is outside this port.',
}

describe('Cloud MCP compatibility', () => {
  it('exposes the cloud tools or records a reason for each missing tool', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const server = buildMcpServer('Test owner', 'test-owner-id')
    const client = new Client({ name: 'cloud-tool-compatibility', version: '1.0.0' })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    try {
      const local = new Set<string>()
      let cursor: string | undefined
      do {
        const result = await client.listTools({ cursor })
        for (const tool of result.tools) local.add(tool.name)
        cursor = result.nextCursor
      } while (cursor)
      expect(cloudTools.filter((name) => !local.has(name) && !exceptions[name]?.trim())).toEqual([])
      expect(Object.keys(exceptions).filter((name) => local.has(name))).toEqual([])
    } finally {
      await client.close()
    }
  })
})
