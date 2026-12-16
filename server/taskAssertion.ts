import { createPublicKey, verify, type KeyObject } from 'node:crypto'
import { parseTaskId, TASK_ASSERTION_HEADER, TASK_ID_HEADER } from '../shared/pageIssue.ts'
import { setTaskIdentityVerifier, warmTaskIdentity, type TaskIdentity } from './writePolicy.ts'

/**
 * Signed task assertions (`dta1.<claims>.<signature>`).
 *
 * `p` is unpadded base64url JSON claims; `s` is the unpadded base64url Ed25519 signature over the ASCII bytes
 * `dta1.` + `p`. `tests/fixtures/taskAssertionVector.json` pins the shared wire format.
 */
export type AssertionClaims = {
  v: 1
  kid: string
  aud: string
  /** workspace */
  wid: string
  /** task (run) */
  tid: string
  /** agent */
  aid: string
  /** bound issue; empty for a chat task */
  iid: string
  /** issue's project at mint time */
  pid: string
  /** runtime provider */
  prv: string
  /** claimed model */
  mdl: string
  iat: number
  exp: number
}

export type TaskRunStatusRow = {
  id: string
  status: string
  agentId: string | null
}

export interface TaskLivenessSource {
  issueRuns(issueId: string): Promise<TaskRunStatusRow[]>
}

export type TaskApiSettings = {
  apiUrl: string
  token: string
  workspaceId: string
}

interface RawTaskRunRow {
  id?: unknown
  status?: unknown
  agent_id?: unknown
}

const strOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** Queries `GET {apiUrl}/api/issues/{issueId}/task-runs` to verify run liveness. */
export function httpTaskRunsSource(config: TaskApiSettings, fetchImpl: typeof fetch = fetch): TaskLivenessSource {
  const baseUrl = config.apiUrl.replace(/\/$/, '')
  return {
    async issueRuns(issueId) {
      const res = await fetchImpl(`${baseUrl}/api/issues/${encodeURIComponent(issueId)}/task-runs`, {
        headers: { Authorization: `Bearer ${config.token}`, 'X-Workspace-ID': config.workspaceId },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`task API answered ${res.status} for issue runs`)
      const rows = (await res.json()) as RawTaskRunRow[]
      if (!Array.isArray(rows)) throw new Error('task API returned an unexpected runs payload')
      return rows.flatMap((row) => {
        const id = strOrNull(row.id)
        if (!id) return []
        return [
          {
            id,
            status: strOrNull(row.status) ?? 'unknown',
            agentId: strOrNull(row.agent_id),
          },
        ]
      })
    },
  }
}

const PREFIX = 'dta1.'
const AUDIENCE = 'doop'
const MAX_SKEW_S = 60
const MAX_KEYS = 2
/** fixed DER header of an Ed25519 SPKI public key; the 32 raw bytes follow */
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')
const B64URL = /^[A-Za-z0-9_-]+$/
const STRING_CLAIMS = ['kid', 'aud', 'wid', 'tid', 'aid', 'iid', 'pid', 'prv', 'mdl'] as const

/** `DOOP_TASK_ASSERTION_KEYS`: JSON `{"<kid>": "<base64 Ed25519 public key>"}`, 1 or 2 keys. Throws on invalid input. */
export function parseAssertionKeys(raw: string): Map<string, KeyObject> {
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('keys must be a JSON object')
  const entries = Object.entries(parsed)
  if (entries.length === 0 || entries.length > MAX_KEYS) throw new Error(`keys must hold 1 to ${MAX_KEYS} entries`)
  const keys = new Map<string, KeyObject>()
  for (const [kid, value] of entries) {
    const bytes = typeof value === 'string' ? Buffer.from(value, 'base64') : undefined
    if (!kid || !bytes || bytes.length !== 32) throw new Error(`key ${kid || '(empty)'} is not a 32-byte base64 key`)
    keys.set(kid, createPublicKey({ key: Buffer.concat([ED25519_SPKI, bytes]), format: 'der', type: 'spki' }))
  }
  return keys
}

/** strict, unpadded base64url decoder */
function decodeB64Url(value: string): Buffer {
  if (!B64URL.test(value)) throw new Error('bad encoding')
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.toString('base64url') !== value) throw new Error('bad encoding')
  return bytes
}

/**
 * Verifies `token` against `keys`. A token is valid only when its `kid` is known, the Ed25519 signature holds,
 * `v` is 1, `aud` is `doop`, `exp` is in the future, and `iat` is at most 60 s ahead of `nowMs`.
 */
export function verifyTaskAssertion(
  token: unknown,
  keys: ReadonlyMap<string, KeyObject>,
  nowMs: number = Date.now(),
): AssertionClaims {
  if (typeof token !== 'string' || !token.startsWith(PREFIX)) throw new Error('bad prefix')
  const parts = token.slice(PREFIX.length).split('.')
  if (parts.length !== 2) throw new Error('bad shape')
  const [p, s] = parts as [string, string]
  let claims: Record<string, unknown>
  let signature: Buffer
  try {
    const parsed: unknown = JSON.parse(decodeB64Url(p).toString('utf8'))
    signature = decodeB64Url(s)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    claims = parsed as Record<string, unknown>
  } catch {
    throw new Error('bad token encoding')
  }
  for (const name of STRING_CLAIMS) if (typeof claims[name] !== 'string') throw new Error(`bad claim ${name}`)
  if (!Number.isInteger(claims.iat) || !Number.isInteger(claims.exp)) throw new Error('bad claim iat or exp')
  const key = keys.get(claims.kid as string)
  if (!key) throw new Error('unknown kid')
  if (!verify(null, Buffer.from(PREFIX + p), key, signature)) throw new Error('bad signature')
  if (claims.v !== 1) throw new Error('unsupported version')
  if (claims.aud !== AUDIENCE) throw new Error('wrong aud')
  if ((claims.exp as number) * 1000 <= nowMs) throw new Error('expired')
  if ((claims.iat as number) > nowMs / 1000 + MAX_SKEW_S) throw new Error('issued in the future')
  return claims as unknown as AssertionClaims
}

const LIVE = new Set(['dispatched', 'running'])

/**
 * Confirms run liveness for a verified assertion via `GET /api/issues/{iid}/task-runs` (`dispatched` or `running`,
 * `agent_id` === `aid`). Chat tasks (`iid` empty) fail closed.
 */
export async function assertionIdentity(
  claims: AssertionClaims,
  source: TaskLivenessSource,
): Promise<TaskIdentity | undefined> {
  if (!claims.iid) return undefined
  const runs = await source.issueRuns(claims.iid)
  const row = runs.find((r) => r.id.toLowerCase() === claims.tid.toLowerCase())
  if (!row || !LIVE.has(row.status) || row.agentId !== claims.aid) return undefined
  return {
    running: true,
    agentId: claims.aid,
    issueId: claims.iid,
    projectId: claims.pid,
    provider: claims.prv,
    model: claims.mdl,
  }
}

let activeKeys: ReadonlyMap<string, KeyObject> | undefined

export function setTaskAssertionKeys(keys: ReadonlyMap<string, KeyObject> | undefined): void {
  activeKeys = keys
}

/** True once public keys are plugged in: from then on only a signed assertion vouches for a task. */
export const taskAssertionsOn = (): boolean => activeKeys !== undefined

export type PlugTaskAssertionSettings = {
  DOOP_TASK_ASSERTION_KEYS?: string
  DOOP_TASK_API_URL?: string
  DOOP_TASK_API_TOKEN?: string
  DOOP_TASK_WORKSPACE_ID?: string
}

/**
 * Boot hook: plugs `setTaskIdentityVerifier` in only when `DOOP_TASK_ASSERTION_KEYS`, `DOOP_TASK_API_URL` and
 * `DOOP_TASK_API_TOKEN` are all set and valid. Without them behaviour is unchanged.
 */
export function plugTaskAssertions(settings: PlugTaskAssertionSettings, source?: TaskLivenessSource): boolean {
  const { DOOP_TASK_ASSERTION_KEYS: rawKeys, DOOP_TASK_API_URL: apiUrl, DOOP_TASK_API_TOKEN: token } = settings
  if (!rawKeys || !apiUrl || !token) return false
  let keys: Map<string, KeyObject>
  try {
    keys = parseAssertionKeys(rawKeys)
  } catch (e) {
    console.error('DOOP_TASK_ASSERTION_KEYS is not usable; task assertions stay off:', (e as Error).message)
    return false
  }
  setTaskAssertionKeys(keys)
  setTaskIdentityVerifier(async (taskId, claims) => {
    /* a bare task id vouches for nothing; a verified assertion for this exact task is required */
    if (!claims || claims.tid.toLowerCase() !== taskId.toLowerCase()) return undefined
    if (settings.DOOP_TASK_WORKSPACE_ID && claims.wid !== settings.DOOP_TASK_WORKSPACE_ID) return undefined
    const runs = source ?? httpTaskRunsSource({ apiUrl, token, workspaceId: claims.wid })
    return assertionIdentity(claims, runs)
  })
  return true
}

/**
 * Resolves the task an `/mcp` request acts for and warms its identity for synchronous store checks.
 * With no keys configured, `X-Doop-Task-Id` passes through as before; with keys configured, only a valid
 * `X-Doop-Task-Assertion` yields a task id.
 */
export async function resolveRequestTask(headers: Record<string, unknown>): Promise<string | undefined> {
  if (!activeKeys) {
    const bare = parseTaskId(headers[TASK_ID_HEADER])
    if (bare) await warmTaskIdentity(bare)
    return bare
  }
  let claims: AssertionClaims
  try {
    claims = verifyTaskAssertion(headers[TASK_ASSERTION_HEADER], activeKeys)
  } catch {
    return undefined
  }
  const taskId = parseTaskId(claims.tid)
  if (!taskId) return undefined
  await warmTaskIdentity(taskId, claims)
  return taskId
}
