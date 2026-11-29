// SPDX-License-Identifier: AGPL-3.0-only
import type { Tx } from '@docket/platform-tenancy'
import type pg from 'pg'

/**
 * Instant revocation (§8.5). Every revocation - a token, an OAuth grant, a
 * membership - notifies `docket_token_revoked` in the transaction that made
 * it, so Postgres delivers it on commit. Each API process listens and drops
 * its cached lookups, so the next call with a revoked credential fails in
 * under a second; the cache's 5-second TTL bounds it when a notification is
 * missed.
 */
export const REVOCATION_CHANNEL = 'docket_token_revoked'

/** Tells every API process to forget cached lookups; delivered when `tx` commits. */
export async function notifyRevoked(tx: Pick<Tx, 'query'>, what: string): Promise<void> {
  await tx.query('SELECT pg_notify($1, $2)', [REVOCATION_CHANNEL, what.slice(0, 200)])
}

export class TokenRevocationError extends Error {
  override name = 'TokenRevocationError'
}

/**
 * Revokes an API token of the org. `ownerId` limits it to that member's own
 * tokens (what a member without `tokens.manage` may revoke), and
 * `workspaceId` to tokens that reach that one docket alone (what a docket's
 * admin, or the org admin API for one database, may revoke); with both, both
 * must hold. `ownOrPinned` allows either: a docket admin's own tokens, and
 * anyone's that reach only their docket. Returns the token's prefix, owner and
 * dockets for the audit event.
 */
export async function revokeApiToken(
  tx: Tx,
  input: {
    orgId: string
    tokenId: string
    by: string
    ownerId?: string
    workspaceId?: string
    ownOrPinned?: { ownerId: string; workspaceId: string }
  },
): Promise<{ prefix: string; ownerId: string; dockets: string[] | null }> {
  const { rows } = await tx.query<{ prefix: string; owner_id: string; dockets: string[] | null }>(
    `UPDATE platform.api_tokens SET revoked_at = now(), revoked_by = $3
      WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL AND ($4::text IS NULL OR owner_id = $4)
        AND ($5::text IS NULL OR dockets = ARRAY[$5])
        AND ($6::text IS NULL OR owner_id = $6 OR dockets = ARRAY[$7])
      RETURNING prefix, owner_id, dockets`,
    [
      input.tokenId,
      input.orgId,
      input.by,
      input.ownerId ?? null,
      input.workspaceId ?? null,
      input.ownOrPinned?.ownerId ?? null,
      input.ownOrPinned?.workspaceId ?? null,
    ],
  )
  const row = rows[0]
  if (!row) throw new TokenRevocationError('No such live token.')
  await notifyRevoked(tx, `token:${input.tokenId}`)
  return { prefix: row.prefix, ownerId: row.owner_id, dockets: row.dockets }
}

/**
 * Revokes every credential for a deleted workspace (§4, §8.5): the API tokens
 * and named connections that reached it alone, and the OAuth grants on its
 * MCP endpoint with every access and refresh token issued under them. One that
 * also named other dockets loses this one and keeps the rest. Credentials are
 * bound to the workspace's id, so none would work on a new workspace at the
 * same address; this leaves none live either.
 */
export async function revokeWorkspaceCredentials(
  tx: Tx,
  input: { orgId: string; workspaceId: string; resource: string; by: string },
): Promise<{ tokens: number; grants: number }> {
  const tokens = await tx.query(
    `UPDATE platform.api_tokens SET revoked_at = now(), revoked_by = $3
      WHERE org_id = $1 AND dockets = ARRAY[$2] AND revoked_at IS NULL`,
    [input.orgId, input.workspaceId, input.by],
  )
  await tx.query(
    `UPDATE platform.api_tokens SET dockets = array_remove(dockets, $2)
      WHERE org_id = $1 AND $2 = ANY (dockets) AND cardinality(dockets) > 1`,
    [input.orgId, input.workspaceId],
  )
  const { rows } = await tx.query<{ grant_id: string }>(
    `SELECT DISTINCT grant_id FROM platform.oauth_store WHERE resource = $1 AND grant_id IS NOT NULL
     UNION SELECT grant_id FROM platform.oauth_connections WHERE org_id = $2 AND dockets = ARRAY[$3]`,
    [input.resource, input.orgId, input.workspaceId],
  )
  const grants = rows.map((row) => row.grant_id)
  await tx.query('DELETE FROM platform.oauth_store WHERE grant_id = ANY($1) OR resource = $2', [grants, input.resource])
  await tx.query('DELETE FROM platform.oauth_connections WHERE grant_id = ANY($1)', [grants])
  await tx.query(
    `UPDATE platform.oauth_connections SET dockets = array_remove(dockets, $2)
      WHERE org_id = $1 AND $2 = ANY (dockets) AND cardinality(dockets) > 1`,
    [input.orgId, input.workspaceId],
  )
  await notifyRevoked(tx, `workspace:${input.workspaceId}`)
  return { tokens: tokens.rowCount ?? 0, grants: grants.length }
}

/**
 * Revokes every credential a user holds besides their sessions (§8.5), as
 * setting a new password does: each API token they own, in every account, and
 * each OAuth grant they approved, with its named connection and every access
 * and refresh token issued under it. System accounts' tokens they made stay:
 * those belong to the account, not to them.
 */
export async function revokeUserCredentials(tx: Tx, input: { userId: string; by: string; now?: Date }): Promise<{ tokens: number; grants: number }> {
  const tokens = await tx.query(
    'UPDATE platform.api_tokens SET revoked_at = $3, revoked_by = $2 WHERE owner_id = $1 AND revoked_at IS NULL',
    [input.userId, input.by, input.now ?? new Date()],
  )
  const { rows } = await tx.query<{ grant_id: string }>(
    `SELECT grant_id FROM platform.oauth_store WHERE account_id = $1 AND grant_id IS NOT NULL
     UNION SELECT grant_id FROM platform.oauth_connections WHERE user_id = $1`,
    [input.userId],
  )
  const grants = rows.map((row) => row.grant_id)
  // Every row the authorization server keeps for them: grants and their tokens, and its own sessions.
  await tx.query('DELETE FROM platform.oauth_store WHERE grant_id = ANY($1) OR account_id = $2', [grants, input.userId])
  await tx.query('DELETE FROM platform.oauth_connections WHERE grant_id = ANY($1) OR user_id = $2', [grants, input.userId])
  await notifyRevoked(tx, `user:${input.userId}`)
  return { tokens: tokens.rowCount ?? 0, grants: grants.length }
}

export interface RevocationListener {
  /** False while the connection is down: lookups then lean on the TTL alone. */
  readonly connected: boolean
  close(): Promise<void>
}

/**
 * Listens on `docket_token_revoked` on a connection of its own, reconnecting
 * with backoff, and calls `onRevoked` for each notification - and once more
 * after every reconnect, for what it may have missed while down.
 */
export function listenForRevocations(options: {
  connect: () => pg.Client
  onRevoked: (what: string) => void
  log?: (message: string) => void
}): RevocationListener {
  let client: pg.Client | null = null
  let connected = false
  let closed = false
  let attempt = 0
  let timer: NodeJS.Timeout | undefined

  const schedule = () => {
    if (closed) return
    const delay = Math.min(30_000, 500 * 2 ** attempt)
    attempt += 1
    timer = setTimeout(() => void start(), delay)
    timer.unref()
  }

  const start = async () => {
    if (closed) return
    const next = options.connect()
    client = next
    // One retry per connection, whichever of a failed connect or a dropped one comes first.
    let retried = false
    const retry = () => {
      if (retried) return
      retried = true
      connected = false
      if (client === next) client = null
      schedule()
    }
    next.on('notification', (message) => {
      if (message.channel === REVOCATION_CHANNEL) options.onRevoked(message.payload ?? '')
    })
    next.on('error', (error) => {
      options.log?.(`revocation listener: ${error.message}`)
    })
    next.on('end', retry)
    try {
      await next.connect()
      await next.query(`LISTEN ${REVOCATION_CHANNEL}`)
      connected = true
      attempt = 0
      options.onRevoked('reconnected')
    } catch (error) {
      options.log?.(`revocation listener: ${error instanceof Error ? error.message : String(error)}`)
      retry()
      await next.end().catch(() => undefined)
    }
  }

  void start()
  return {
    get connected() {
      return connected
    },
    async close() {
      closed = true
      if (timer) clearTimeout(timer)
      const current = client
      client = null
      connected = false
      current?.removeAllListeners('end')
      await current?.end().catch(() => undefined)
    },
  }
}
