import { and, eq, gt, or } from 'drizzle-orm'
import { db } from './db/index.ts'
import { oauthAccessToken, oauthApplication, oauthConsent } from './db/auth-schema.ts'

/** One MCP client a person authorized over OAuth, as Settings lists it. */
export interface McpConnection {
  clientId: string
  /** the OAuth application's registered name ("Claude Code (doop)", "Cursor") */
  name: string
  /** when the person first authorized it (the oldest token row still kept) */
  connectedAt: number
  /** when it last called /mcp or refreshed its token */
  lastUsedAt: number
}

/** The clients that can still reach this person's account: those holding an
 *  access or refresh token that has not expired. A client whose tokens all
 *  ran out has to sign in again anyway, so it is not listed; its newest row
 *  stays in the table as `allowance.ts`'s proof that an agent once connected. */
export async function listMcpConnections(userId: string, now = new Date()): Promise<McpConnection[]> {
  const rows = await db
    .select({
      clientId: oauthAccessToken.clientId,
      name: oauthApplication.name,
      createdAt: oauthAccessToken.createdAt,
      updatedAt: oauthAccessToken.updatedAt,
      accessTokenExpiresAt: oauthAccessToken.accessTokenExpiresAt,
      refreshTokenExpiresAt: oauthAccessToken.refreshTokenExpiresAt,
    })
    .from(oauthAccessToken)
    .leftJoin(oauthApplication, eq(oauthApplication.clientId, oauthAccessToken.clientId))
    .where(eq(oauthAccessToken.userId, userId))

  const byClient = new Map<string, McpConnection & { live: boolean }>()
  for (const row of rows) {
    const live = isLive(row.accessTokenExpiresAt, now) || isLive(row.refreshTokenExpiresAt, now)
    const created = row.createdAt.getTime()
    const used = Math.max(created, row.updatedAt.getTime())
    const seen = byClient.get(row.clientId)
    if (!seen) {
      byClient.set(row.clientId, {
        clientId: row.clientId,
        name: row.name ?? 'Unknown client',
        connectedAt: created,
        lastUsedAt: used,
        live,
      })
      continue
    }
    seen.connectedAt = Math.min(seen.connectedAt, created)
    seen.lastUsedAt = Math.max(seen.lastUsedAt, used)
    seen.live ||= live
  }
  return [...byClient.values()]
    .filter((connection) => connection.live)
    .map(({ live: _live, ...connection }) => connection)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
}

function isLive(expiresAt: Date | null, now: Date): boolean {
  return !!expiresAt && expiresAt > now
}

/** Signs one client out of this person's account: every access and refresh
 *  token it holds stops working at once (`/mcp` reads the row on each call),
 *  and its consent is forgotten, so connecting it again shows the consent
 *  page. Other people's tokens for the same client are left alone. Returns
 *  false when the person had nothing live for that client. */
export async function disconnectMcpClient(userId: string, clientId: string, now = new Date()): Promise<boolean> {
  const owned = and(eq(oauthAccessToken.userId, userId), eq(oauthAccessToken.clientId, clientId))
  const [live] = await db
    .select({ id: oauthAccessToken.id })
    .from(oauthAccessToken)
    .where(
      and(owned, or(gt(oauthAccessToken.accessTokenExpiresAt, now), gt(oauthAccessToken.refreshTokenExpiresAt, now))),
    )
    .limit(1)
  if (!live) return false
  await db.transaction(async (tx) => {
    await tx.delete(oauthAccessToken).where(owned)
    await tx.delete(oauthConsent).where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
  })
  return true
}

/* lastUsedAt is display metadata ("is this still in use?"): one design task
   is dozens of MCP calls, so a token row is touched at most once a minute,
   as agent keys are. better-auth writes `updated_at` only when it creates a
   row, so the column is free to carry the last use. */
const touched = new Map<string, number>()
const TOUCH_INTERVAL_MS = 60_000

/** Notes that the token row `tokenId` was just used at `/mcp`. */
export function touchMcpToken(tokenId: string, now = Date.now()) {
  if (now - (touched.get(tokenId) ?? 0) <= TOUCH_INTERVAL_MS) return
  touched.set(tokenId, now)
  if (touched.size > 10_000) touched.clear()
  db.update(oauthAccessToken)
    .set({ updatedAt: new Date(now) })
    .where(eq(oauthAccessToken.id, tokenId))
    .catch((err: unknown) => console.error('[mcp-connections] last-used write failed', err))
}
