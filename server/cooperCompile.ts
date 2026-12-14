/**
 * Pre-push compile gate for Cooper (Compose) sources (CHE-12866): an agent sends the Kotlin it is about to push
 * to the mount upstream's `POST /compile-check` and learns whether it compiles. It fails closed: with no
 * upstream, or one that cannot answer, nothing is reported as compiling.
 */
import { z } from 'zod'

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
 * upstream, a network error, a non-2xx status, a body without a boolean `ok`) is `unavailable`, never "ok".
 */
export async function verifyCooperCompile(
  input: { app: string; files: CompileFile[] },
  options: { upstreamUrl: string | undefined; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<CompileCheckResult> {
  const upstream = options.upstreamUrl?.trim()
  if (!upstream) {
    return {
      kind: 'unavailable',
      message: 'MOUNT_UPSTREAM_URL is not set on this server, so the code cannot be compile-checked. Do not push yet.',
    }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  try {
    const res = await fetchImpl(compileCheckUrl(upstream), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ app: input.app, files: input.files }),
      signal: AbortSignal.timeout(options.timeoutMs ?? COMPILE_CHECK_TIMEOUT_MS),
    })
    const body: unknown = await res.json().catch(() => null)
    const verdict = body as { ok?: unknown; errors?: unknown } | null
    if (!res.ok && typeof verdict?.ok !== 'boolean') {
      return { kind: 'unavailable', message: `compile-check answered HTTP ${res.status}; the code was not verified.` }
    }
    if (typeof verdict?.ok !== 'boolean') {
      return { kind: 'unavailable', message: 'compile-check answered without an ok flag; the code was not verified.' }
    }
    if (verdict.ok) return { kind: 'verdict', ok: true }
    return { kind: 'verdict', ok: false, errors: Array.isArray(verdict.errors) ? verdict.errors : [] }
  } catch (e) {
    return {
      kind: 'unavailable',
      message: `compile-check could not be reached (${e instanceof Error ? e.message : String(e)}); the code was not verified.`,
    }
  }
}
