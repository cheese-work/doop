/** MCP `switch_mount_branch` (RC-619): a page's mounted screens move to another published branch, in place. */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { mountBranches, planMountSwitch } from '../shared/mountSwitch.ts'
import { canvasPages, pageFrames } from '../shared/pages.ts'
import type { Actor, Canvas } from '../shared/types.ts'
import * as actions from './actions.ts'
import { env } from './env.ts'
import type { McpToolHelpers } from './extensions.ts'
import { fetchMountedApps, verifyMountPublished } from './mountFrames.ts'

export function registerMountSwitchTool(
  server: McpServer,
  helpers: Pick<McpToolHelpers, 'err' | 'text'> & {
    canvasForEdit: (canvasId: string) => Canvas | undefined
    noCanvas: (canvasId: string) => ReturnType<McpToolHelpers['err']>
    defaultPageId: (canvas: Canvas) => string | undefined
    actorFrom: (agentName?: string) => Actor
  },
): void {
  const { err, text, canvasForEdit, noCanvas, defaultPageId, actorFrom } = helpers
  server.registerTool(
    'switch_mount_branch',
    {
      title: 'Switch a page’s mounted screens to another branch',
      description:
        "Move every mounted screen of one app on a page to another published branch IN PLACE: same frame ids, positions, sizes, comments and links, no new frames. Available for legacy pages without a recorded source. Use upsert_mount_frame to open or add a branch page. A screen the branch does not have keeps its frame with a message saying so (`missing`); screens only the branch has are listed in `newScreens` and not added. Calling it with the previous branch switches back. A branch that is not built is an error and nothing changes. A build that lists no screens can't report missing or new ones. A page that shows two or more branches of the app is refused unless `mergeBranches`.",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        pageId: z.string().optional().describe('Page from get_canvas; defaults to the first open page'),
        app: z.string().trim().min(1).max(200).describe('App name, as list_mounted_apps gives it'),
        branch: z.string().trim().min(1).max(200).describe('Target branch, as list_mounted_apps gives it'),
        mergeBranches: z
          .boolean()
          .optional()
          .describe('Move screens of several branches to one; switching back will not separate them again'),
        agent_name: z.string().optional(),
      },
    },
    async ({ canvas_id, pageId, app, branch, mergeBranches, agent_name }) => {
      const canvas = canvasForEdit(canvas_id)
      if (!canvas) return noCanvas(canvas_id)
      const probe = { upstreamUrl: env.MOUNT_UPSTREAM_URL, timeoutMs: env.MOUNT_UPSTREAM_TIMEOUT_MS }
      const listed = await fetchMountedApps(probe)
      if (listed.kind === 'unavailable') return err(listed.message)
      const target = listed.apps.find((a) => a.app === app && a.branch === branch)
      if (!target) {
        const branches = listed.apps.filter((a) => a.app === app).map((a) => a.branch)
        return err(
          `${app} / ${branch} is not built, so nothing was changed. Published branches of ${app}: ${branches.join(', ') || 'none'}.`,
        )
      }
      const published = await verifyMountPublished(probe, target.mountUrl)
      if (!published.ok) return err(`${app} / ${branch} is not built, so nothing was changed. ${published.error}`)
      const page = pageId ?? defaultPageId(canvas)
      if (canvasPages(canvas).find((entry) => entry.id === page)?.mount)
        return err('This page has a recorded branch. Use upsert_mount_frame to open or add the target branch page.')
      const frames = page ? pageFrames(canvas, page) : []
      const plan = planMountSwitch(frames, target)
      if (!plan.found) return err(`this page has no mounted screens of ${app}, so there is nothing to switch`)
      const shown = [...mountBranches(frames, app)]
      if (shown.length > 1 && !mergeBranches) {
        const counts = shown.map(([name, n]) => `${name} (${n} frame${n === 1 ? '' : 's'})`).join(', ')
        return err(
          `this page shows ${shown.length} branches of ${app}: ${counts}. Switching would put them all on ${branch}, and switching back would not separate them, so nothing was changed. Pass mergeBranches: true to do it anyway.`,
        )
      }
      const actor = actorFrom(agent_name)
      const missingFrames = new Set(plan.missing.map(({ frameId }) => frameId))
      for (const { frameId, patch } of plan.changes) {
        actions.updateFrame(frameId, patch, actor, {
          replace: true,
          switchingMountBranch: true,
          mountSwitchPlaceholder: missingFrames.has(frameId),
        })
      }
      return text({
        ok: true,
        app,
        branch,
        ...(target.sha && { sha: target.sha }),
        switched: plan.changes.length,
        missing: plan.missing,
        newScreens: plan.added,
        ...(target.screens.length ? {} : { note: 'This build lists no screens, so missing ones were not checked.' }),
      })
    },
  )
}
