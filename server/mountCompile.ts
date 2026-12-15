/**
 * Pre-push compile gate for Compose sources (CHE-12866): an agent sends the Kotlin it is about to push
 * to the mount upstream's `POST /compile-check` and learns whether it compiles. It fails closed: with no
 * upstream, or one that cannot answer, nothing is reported as compiling.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { env } from './env.ts'
import type { McpToolHelpers } from './extensions.ts'

export const MAX_COMPILE_FILES = 50
export const MAX_COMPILE_BYTES = 1_000_000
export const COMPILE_CHECK_TIMEOUT_MS = 120_000

export const CompileFilesSchema = z
  .array(
    z.object({
      path: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .refine((p) => !p.startsWith('/') && !p.split(/[\\/]/).includes('..'), 'path must be relative, without ..'),
      content: z.string(),
    }),
  )
  .min(1)
  .max(MAX_COMPILE_FILES)
  .refine((files) => files.reduce((n, f) => n + Buffer.byteLength(f.content), 0) <= MAX_COMPILE_BYTES, {
    message: `files exceed ${MAX_COMPILE_BYTES} bytes in total`,
  })

export type CompileFile = z.infer<typeof CompileFilesSchema>[number]

export type CompileCheckResult =
  | { kind: 'verdict'; ok: true }
  | { kind: 'verdict'; ok: false; errors: unknown[] }
  | { kind: 'unavailable'; message: string }

/** `<base>/compile-check`, the base's trailing slashes dropped. */
export function compileCheckUrl(upstream: string): string {
  return `${upstream.trim().replace(/\/+$/, '')}/compile-check`
}

/**
 * Ask the upstream. Its verdict (`{ ok, errors }`) is passed on as it came; anything that is not a verdict (no
 * upstream, a network error, a non-2xx status other than the 422 compile failure, a body without a boolean `ok`, or
 * an `{ ok: false, error }` without diagnostics) is `unavailable`, never "ok" and never an empty compile failure.
 * `token` is sent as `Authorization: Bearer` (the upstream's `MOUNT_COMPILE_TOKEN`); it is never put in a message.
 */
export async function verifyMountCompile(
  input: { app: string; files: CompileFile[] },
  options: { upstreamUrl: string | undefined; fetchImpl?: typeof fetch; timeoutMs?: number; token?: string },
): Promise<CompileCheckResult> {
  const upstream = options.upstreamUrl?.trim()
  if (!upstream) {
    return {
      kind: 'unavailable',
      message: 'MOUNT_UPSTREAM_URL is not set on this server, so the code cannot be compile-checked. Do not push yet.',
    }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const token = options.token?.trim()
  try {
    const res = await fetchImpl(compileCheckUrl(upstream), {
      method: 'POST',
      /* never follow: a redirect would replay the bearer to another URL and could land on a page that answers { ok: true } */
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ app: input.app, files: input.files }),
      signal: AbortSignal.timeout(options.timeoutMs ?? COMPILE_CHECK_TIMEOUT_MS),
    })
    const body: unknown = await res.json().catch(() => null)
    const verdict = body as { ok?: unknown; errors?: unknown; error?: unknown } | null
    const code = typeof verdict?.error === 'string' && verdict.error.trim() ? verdict.error.trim().slice(0, 100) : null
    /* only 2xx and the 422 compile failure can carry a verdict; 401, 403, 404, 413, 5xx... are auth or infra failures */
    if (!res.ok && res.status !== 422) {
      return {
        kind: 'unavailable',
        message: `compile-check answered HTTP ${res.status}${code ? ` (${code})` : ''}; the code was not verified.`,
      }
    }
    if (typeof verdict?.ok !== 'boolean') {
      return {
        kind: 'unavailable',
        message: res.ok
          ? 'compile-check answered without an ok flag; the code was not verified.'
          : `compile-check answered HTTP ${res.status}${code ? ` (${code})` : ''}; the code was not verified.`,
      }
    }
    /* a pass needs a 2xx: a failing status with ok:true is a broken upstream, never a green light.
       A non-2xx with ok:false (422) is a compile failure and its diagnostics stay. */
    if (verdict.ok) {
      if (!res.ok) {
        return {
          kind: 'unavailable',
          message: `compile-check answered HTTP ${res.status} with ok:true; the code was not verified.`,
        }
      }
      return { kind: 'verdict', ok: true }
    }
    if (!Array.isArray(verdict.errors) && code) {
      return {
        kind: 'unavailable',
        message: `compile-check answered HTTP ${res.status} (${code}) without diagnostics; the code was not verified.`,
      }
    }
    return { kind: 'verdict', ok: false, errors: Array.isArray(verdict.errors) ? verdict.errors : [] }
  } catch (e) {
    return {
      kind: 'unavailable',
      message: `compile-check could not be reached (${e instanceof Error ? e.message : String(e)}); the code was not verified.`,
    }
  }
}

export const DEFAULT_COMPILE_TOOL_NAME = 'verify_mount_compile'

/**
 * Register the pre-push compile gate on an MCP server under `name`. The core registers it as
 * `verify_mount_compile`; an integration that must expose the gate under another name (an extension in
 * `server/extensions.ts`, handed `server` and `helpers` by `registerMcpTools`) calls this with its own, so the name
 * lives with that integration and the handler stays here. `upstreamUrl` and `token` are read per call, so a restart is not needed
 * to pick up a changed `MOUNT_UPSTREAM_URL` or `MOUNT_COMPILE_TOKEN`.
 */
export function registerMountCompileTool(
  server: McpServer,
  helpers: Pick<McpToolHelpers, 'err' | 'text'>,
  options: {
    name?: string
    upstreamUrl?: () => string | undefined
    token?: () => string | undefined
    fetchImpl?: typeof fetch
  } = {},
): void {
  const upstreamUrl = options.upstreamUrl ?? (() => env.MOUNT_UPSTREAM_URL)
  const token = options.token ?? (() => env.MOUNT_COMPILE_TOKEN)
  server.registerTool(
    options.name ?? DEFAULT_COMPILE_TOOL_NAME,
    {
      title: 'Verify Compose code compiles before git push',
      description:
        'Compile-check Kotlin source files for a Compose app BEFORE you `git push`, so broken code never reaches GitHub. Sends { app, files: [{ path, content }] } to the mount upstream and returns { ok: true } when it compiles, or { ok: false, errors } with the compiler errors verbatim. Fails closed: if the server has no mount upstream (MOUNT_UPSTREAM_URL), it cannot be reached or it does not answer with a verdict, this is an error and the code is NOT verified — do not push.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        app: z.string().trim().min(1).max(200).describe('The Compose app name, as in /api/mounts/apps/<app>/…'),
        files: CompileFilesSchema.describe('The changed source files: repo-relative path and full content'),
      },
    },
    async ({ app, files }) => {
      const result = await verifyMountCompile(
        { app, files },
        {
          upstreamUrl: upstreamUrl(),
          token: token(),
          fetchImpl: options.fetchImpl,
          timeoutMs: env.MOUNT_COMPILE_TIMEOUT_MS,
        },
      )
      if (result.kind === 'unavailable') return helpers.err(result.message)
      return helpers.text(result.ok ? { ok: true } : { ok: false, errors: result.errors })
    },
  )
}

const TOOL_NAME = /^[a-z][a-z0-9_]{2,63}$/

/** The names from `MOUNT_COMPILE_TOOL_NAMES`: comma-separated, trimmed, well-formed, once each, never the default. */
export function extraCompileToolNames(raw: string | undefined): string[] {
  const names = new Set<string>()
  for (const part of (raw ?? '').split(',')) {
    const name = part.trim()
    if (!name || name === DEFAULT_COMPILE_TOOL_NAME) continue
    if (TOOL_NAME.test(name)) names.add(name)
    else console.warn(`[mcp] MOUNT_COMPILE_TOOL_NAMES: ignoring "${name}" (not a lower_snake_case tool name)`)
  }
  return [...names]
}
