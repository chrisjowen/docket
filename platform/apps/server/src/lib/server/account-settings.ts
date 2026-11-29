// SPDX-License-Identifier: AGPL-3.0-only
import { PROVIDER_INFO, aiTierOf, maxCapFor, placeAiSettings, placesWithSettings, resolveAiSettings } from '@docket/platform-ai'
import { listSpaces, listWorkspaces } from '@docket/platform-canonical-store'

import { modelSlots } from './place-settings'
import type { OrgAccess } from './request'
import { getRuntime } from './runtime'

/**
 * The account's Settings page (`accounts.settings.overview`): its model
 * choices (§11) and which models its spaces and dockets may choose from
 * (tenancy v2 §5), this month's spend against its monthly AI cap, and every
 * space or docket that chose something of its own. Saving goes through
 * `accounts.settings.update`; only an owner sets the cap (§4, as billing).
 */
export async function accountSettingsView(access: OrgAccess) {
  const { router, caps } = getRuntime()
  const orgId = access.org.id
  const [status, view, spaces, dockets] = await Promise.all([
    caps.status(orgId),
    router.withPlatform(async (tx) => {
      // One query at a time: they share the transaction.
      const resolved = await resolveAiSettings(tx, orgId)
      const own = await placeAiSettings(tx, orgId, { kind: 'account' })
      const places = await placesWithSettings(tx, orgId)
      const keys = await tx.query<{ space_id: string; provider: keyof typeof PROVIDER_INFO; hint: string }>(
        'SELECT space_id, provider, hint FROM platform.provider_keys WHERE org_id = $1',
        [orgId],
      )
      return { resolved, own, places, keys: keys.rows, maxCapUsd: maxCapFor(await aiTierOf(tx, orgId)) }
    }),
    router.withTenant(orgId, listSpaces),
    router.withTenant(orgId, listWorkspaces),
  ])
  const docketName = new Map(dockets.map((docket) => [docket.id, { name: docket.name, slug: docket.slug }]))
  const keyOf = new Map(view.keys.map((key) => [key.space_id, `${PROVIDER_INFO[key.provider].label} key …${key.hint}`]))
  // Every space or docket that chose something of its own, or pays with its own key.
  type Override = { kind: 'space' | 'docket'; name: string; slug: string; models: string[]; sliceUsd: number | null; key: string | null }
  const overrides: Override[] = []
  for (const space of spaces) {
    const settings = view.places.find((place) => place.kind === 'space' && place.id === space.id)?.settings
    const key = keyOf.get(space.id) ?? null
    if (!settings && !key) continue
    overrides.push({
      kind: 'space',
      name: space.name,
      slug: space.slug,
      models: Object.values(settings?.models ?? {}).filter((model): model is string => Boolean(model)),
      sliceUsd: settings?.monthlyUsd ?? null,
      key,
    })
  }
  for (const place of view.places) {
    const docket = place.kind === 'docket' ? docketName.get(place.id) : undefined
    if (!docket) continue
    const models = Object.values(place.settings.models).filter((model): model is string => Boolean(model))
    overrides.push({ kind: 'docket', name: docket.name, slug: docket.slug, models, sliceUsd: null, key: null })
  }
  return {
    ai: { capUsd: status.capUsd, spentUsd: status.spentUsd, month: status.month, warnedAt: status.warnedAt?.toISOString() ?? null },
    models: modelSlots(view.resolved, view.own),
    overrides,
    maxCapUsd: view.maxCapUsd,
    owner: access.owner,
  }
}
