// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** The expiries a personal token may have, in days, and the one chosen first: as the server's page offered. */
const EXPIRY_CHOICES = [7, 30, 60, 90]
const DEFAULT_DAYS = 30

/**
 * Your tokens & connections (tenancy v2 §3.4): everything that acts as you in this account - your named OAuth
 * connections (`me.connections.list`) and personal tokens (`me.tokens.list`) - and the dockets you reach now, which
 * a new token may name (`dockets.list`).
 */
export const load: PageLoad = async ({ fetch, params, url }) => {
  const account = { account: params.acct }
  try {
    const [tokens, connections, dockets] = await Promise.all([
      call(fetch, 'me.tokens.list', { query: account }),
      call(fetch, 'me.connections.list', { query: account }),
      call(fetch, 'dockets.list', { params: { acct: params.acct } }),
    ])
    return {
      expiryChoices: EXPIRY_CHOICES,
      defaultDays: DEFAULT_DAYS,
      reachable: dockets.dockets
        .filter((docket) => docket.caps.includes('read'))
        .map((docket) => ({ id: docket.id, slug: docket.slug, name: docket.name, readOnly: !docket.caps.includes('write') })),
      tokens: tokens.tokens.map((token) => ({
        id: token.id,
        prefix: token.prefix,
        name: token.name,
        readOnly: token.read_only,
        dockets: token.dockets,
        createdAt: token.created_at,
        expiresAt: token.expires_at,
        lastUsedAt: token.last_used_at,
        status: token.status,
      })),
      connections: connections.connections.map((connection) => ({
        id: connection.id,
        name: connection.name,
        client: connection.client,
        readOnly: connection.read_only,
        dockets: connection.dockets,
        createdAt: connection.created_at,
        lastUsedAt: connection.last_used_at,
      })),
    }
  } catch (cause) {
    refused(cause, url)
  }
}
