import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { db } from './db/index.ts'
import { githubLogins } from './db/schema.ts'
import { refreshUserToken, type UserToken } from './githubApp.ts'

/**
 * The GitHub sign-in a person keeps between canvases: their user-to-server
 * token, sealed at rest and never sent to a browser. It is kept rather than the
 * repository list it once produced so GitHub is asked again on every use:
 * access taken away there is gone here too.
 */

/** Renew this long before GitHub's expiry, so a token never dies mid-listing. */
const RENEW_AHEAD_MS = 60_000

export async function saveGithubLogin(userId: string, token: UserToken): Promise<void> {
  const row = {
    revision: randomUUID(),
    accessToken: token.accessToken,
    refreshToken: token.refreshToken ?? null,
    expiresAt: token.expiresAt ?? null,
  }
  await db
    .insert(githubLogins)
    .values({ userId, ...row })
    .onConflictDoUpdate({ target: githubLogins.userId, set: row })
}

/** The person's live access token, renewed when due; undefined when they have
 *  none, or GitHub will not renew it (they connect again). */
export async function githubLoginToken(userId: string): Promise<string | undefined> {
  const [row] = await db.select().from(githubLogins).where(eq(githubLogins.userId, userId))
  if (!row) return undefined
  if (!row.expiresAt || row.expiresAt - RENEW_AHEAD_MS > Date.now()) return row.accessToken
  const renewed = row.refreshToken ? await refreshUserToken(row.refreshToken) : undefined
  if (!renewed) return undefined
  // Refresh may only replace the credential it read. Disconnect deletes it,
  // reconnect gives it a new revision, and neither may be undone by stale work.
  const updated = await db
    .update(githubLogins)
    .set({
      revision: randomUUID(),
      accessToken: renewed.accessToken,
      refreshToken: renewed.refreshToken ?? null,
      expiresAt: renewed.expiresAt ?? null,
    })
    .where(and(eq(githubLogins.userId, userId), eq(githubLogins.revision, row.revision)))
    .returning({ userId: githubLogins.userId })
  return updated.length ? renewed.accessToken : undefined
}

export async function forgetGithubLogin(userId: string): Promise<void> {
  await db.delete(githubLogins).where(eq(githubLogins.userId, userId))
}

/** Stored presence is independent of GitHub availability and installation access. */
export async function hasGithubLogin(userId: string): Promise<boolean> {
  const rows = await db
    .select({ userId: githubLogins.userId })
    .from(githubLogins)
    .where(eq(githubLogins.userId, userId))
  return rows.length > 0
}
