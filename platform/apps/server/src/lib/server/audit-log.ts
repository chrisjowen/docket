// SPDX-License-Identifier: AGPL-3.0-only
import { listAudit, verifyChainIn } from '@docket/platform-audit'
import { listMembers } from '@docket/platform-tenancy'

import { authoriseAnywhere, type OrgAccess } from './request'
import { getRuntime } from './runtime'

/**
 * The account's audit log, as its page shows it (`audit.overview`): in full, with the hash chain's verdict, for
 * whoever may see audit on the account; a member's own entries otherwise (§4). An activity log entry links here
 * with its request id.
 */
export async function auditOverview(access: OrgAccess, userId: string, request: string | null) {
  authoriseAnywhere(access, 'read')
  const full = access.can('audit')
  const actor = `user:${userId}`
  const filter = request ? { requestId: request } : {}
  const { router } = getRuntime()
  const [events, verdict, members] = await Promise.all([
    router.withTenant(access.org.id, (tx) => listAudit(tx, full ? { ...filter, limit: 200 } : { ...filter, actor, limit: 200 })),
    full ? router.withTenant(access.org.id, verifyChainIn) : Promise.resolve(null),
    router.withPlatform((tx) => listMembers(tx, access.org.id)),
  ])
  const names = new Map(members.map((member) => [`user:${member.id}`, member.login]))
  return {
    full,
    verdict,
    request,
    events: events.map((entry) => ({
      id: entry.id,
      at: entry.at.toISOString(),
      actor: names.get(entry.actor) ? `@${names.get(entry.actor)}` : entry.actor,
      action: entry.action,
      target: entry.target,
      outcome: entry.outcome,
      ip: entry.ip,
      latencyMs: entry.latencyMs,
    })),
  }
}
