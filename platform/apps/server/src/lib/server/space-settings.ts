// SPDX-License-Identifier: AGPL-3.0-only
import { PROVIDERS, PROVIDER_INFO, placeAiSettings, providerKeyInfo, resolveAiSettings } from '@docket/platform-ai'
import { listWorkspaces, type Space } from '@docket/platform-canonical-store'

import { keyView, modelSlots, podsOnBox } from './place-settings'
import type { OrgAccess } from './request'
import { getRuntime } from './runtime'

/**
 * A space's Settings page (`spaces.settings.overview`, tenancy v2 §5): the
 * models its dockets run on, its slice of the account's monthly AI cap and
 * this month's spend, its own provider key (never the key: its provider and
 * last four characters), and where its dockets' graph and vectors live - the
 * account's Neo4j or the space's own instance (one more pod on the box), and
 * a Qdrant collection per docket. They change through `spaces.settings.update`
 * and `spaces.update`, for whoever may change settings on the space.
 */

type StoreRow = { id: string; status: string; last_error: string | null; requested_by: string | null; login: string | null; created_at: Date }

export async function spaceSettingsView(access: OrgAccess, space: Pick<Space, 'id'>) {
  const { router, caps } = getRuntime()
  const orgId = access.org.id
  const dockets = (await router.withTenant(orgId, listWorkspaces)).filter((workspace) => workspace.spaceId === space.id)
  const view = await router.withPlatform(async (tx) => {
    // One query at a time: they share the transaction.
    const resolved = await resolveAiSettings(tx, orgId, { spaceId: space.id })
    const own = await placeAiSettings(tx, orgId, { kind: 'space', id: space.id })
    const key = await providerKeyInfo(tx, orgId, space.id)
    const pods = await podsOnBox(tx)
    const keyBy = key?.createdBy
      ? ((await tx.query<{ login: string }>('SELECT login FROM platform.users WHERE id = $1', [key.createdBy])).rows[0]?.login ?? null)
      : null
    const graph = (
      await tx.query<StoreRow>(
        `SELECT s.id, s.status, s.last_error, s.requested_by, u.login, s.created_at FROM platform.stores s
           LEFT JOIN platform.users u ON u.id = s.requested_by
          WHERE s.org_id = $1 AND s.kind = 'neo4j' AND s.space_id = $2`,
        [orgId, space.id],
      )
    ).rows[0]
    const shared = dockets.length
      ? Number(
          (
            await tx.query<{ count: string }>(
              `SELECT count(*) FROM platform.docket_stores d JOIN platform.stores s ON s.id = d.store_id
                WHERE d.org_id = $1 AND d.kind = 'qdrant' AND s.docket_id IS NULL AND d.docket_id = ANY($2)`,
              [orgId, dockets.map((each) => each.id)],
            )
          ).rows[0]?.count ?? 0,
        )
      : 0
    return { resolved, own, key: keyView(key, keyBy), pods, graph, shared }
  })
  const spend = await caps.spaceStatus(orgId, space.id)
  const accountCap = await caps.status(orgId)
  return {
    models: modelSlots(view.resolved, view.own),
    key: view.key,
    providers: PROVIDERS.map((id) => ({ id, label: PROVIDER_INFO[id].label })),
    budget: {
      sliceUsd: view.own.monthlyUsd,
      effectiveUsd: view.resolved.caps.spaceUsd,
      accountCapUsd: view.resolved.caps.accountUsd,
      spentUsd: spend.spentUsd,
      accountSpentUsd: accountCap.spentUsd,
      month: spend.month,
    },
    storage: {
      graph: view.graph
        ? {
            status: view.graph.status,
            lastError: view.graph.last_error,
            requestedBy: view.graph.login,
            requestedAt: view.graph.created_at.toISOString(),
          }
        : null,
      pods: view.pods,
      dockets: dockets.length,
      sharedCollection: view.shared,
    },
  }
}
