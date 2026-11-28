// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** The tokens and connections a docket's MCP tab lists, as the server's views name their fields. */
interface Token {
  id: string
  prefix: string
  name: string | null
  owner: string
  ownerKind: 'human' | 'service'
  mine: boolean
  readOnly: boolean
  dockets: { id: string; slug: string; name: string }[] | null
  createdAt: string
  expiresAt: string
  lastUsedAt: string | null
  status: 'live' | 'revoked' | 'expired'
  revocable: boolean
}
interface Connection {
  id: string
  name: string
  client: string
  user: string
  mine: boolean
  readOnly: boolean
  dockets: { id: string; slug: string; name: string }[] | null
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  revocable: boolean
}

/** A docket's MCP tab (`dockets.credentials`): its address, the tokens and connections that reach it, and their calls. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const found = await call(fetch, 'dockets.credentials', { params: { acct: params.acct, docket: params.docket } })
    return {
      endpoint: found.endpoint,
      manage: found.manage,
      readOnlyHere: found.read_only_here,
      expiryChoices: found.expiry_choices,
      defaultDays: found.default_days,
      tokens: found.tokens as unknown as Token[],
      connections: found.connections as unknown as Connection[],
      full: found.full,
      events: found.events.map((entry) => ({
        id: entry.id,
        at: entry.at,
        actor: entry.actor,
        action: entry.action,
        target: entry.target,
        outcome: entry.outcome,
        argsDigest: entry.args_digest,
        latencyMs: entry.latency_ms,
      })),
    }
  } catch (cause) {
    refused(cause, url)
  }
}
