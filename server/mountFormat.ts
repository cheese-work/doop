/**
 * The mount host's formatter as an MCP tool (RC-524): Kotlin laid out as Android Studio's Reformat Code would.
 * With `original`, only the changed statements are formatted and the rest of the file stays byte for byte.
 * Fails closed: no upstream, no answer or an answer that changes the code is an error, never content.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { sameCode, spliceFormatted } from '../shared/kotlinSplice.ts'
import { env } from './env.ts'
import type { McpToolHelpers } from './extensions.ts'

const FORMAT_TIMEOUT_MS = 30_000

type Formatted = { content: string } | { error: string }

async function formatAt(
  upstream: string | undefined,
  token: string | undefined,
  body: { app: string; path: string; content: string },
): Promise<Formatted> {
  const base = upstream?.trim().replace(/\/+$/, '')
  if (!base) return { error: 'No mount upstream is configured, so nothing can format Kotlin.' }
  try {
    const res = await fetch(`${base}/format`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FORMAT_TIMEOUT_MS),
    })
    const answer = (await res.json().catch(() => null)) as { content?: unknown; error?: unknown } | null
    if (res.ok && typeof answer?.content === 'string') return { content: answer.content }
    const why = typeof answer?.error === 'string' ? `: ${answer.error}` : ''
    return { error: `The mount host did not format the file (HTTP ${res.status}${why}).` }
  } catch {
    return { error: 'The mount host did not answer.' }
  }
}

export function registerMountFormatTool(
  server: McpServer,
  helpers: Pick<McpToolHelpers, 'err' | 'text'>,
  { upstream = env.MOUNT_UPSTREAM_URL, token = env.MOUNT_COMPILE_TOKEN } = {},
): void {
  server.registerTool(
    'format_mount_code',
    {
      title: 'Format mounted Kotlin code',
      description:
        "Format a Kotlin file of a hosted mount as Android Studio's Reformat Code would, with the project's own .editorconfig. " +
        'Pass original (the file before your edit) to format only the statements you changed and keep the rest byte for byte. ' +
        'Nothing is written: put the returned content where you write the file. Invalid code is an error.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        app: z.string().trim().min(1).max(200).describe('Mount app, from list_mounted_apps'),
        path: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .refine((p) => !p.startsWith('/') && !p.split(/[\\/]/).includes('..'), 'path must be relative, without ..')
          .describe('Path of the file in the app repository'),
        content: z.string().describe('The whole file, as you want it written'),
        original: z.string().optional().describe('The whole file before your edit'),
      },
    },
    async ({ app, path, content, original }) => {
      const answer = await formatAt(upstream, token, { app, path, content })
      if ('error' in answer) return helpers.err(answer.error)
      if (!sameCode(content, answer.content)) return helpers.err('The formatter changed the code; nothing is returned.')
      const next = original === undefined ? answer.content : spliceFormatted(original, content, answer.content)
      return helpers.text({ content: next })
    },
  )
}
