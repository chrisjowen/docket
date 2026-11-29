// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/**
 * Signing up, steps 1 and 2 (`signup.overview`, tenancy v2 §6): an open invite skips ahead; otherwise create an
 * account and become its Owner. Anyone may create one while sign-up is open, within the free limits; on an
 * invite-only server, only the people on its list.
 */
export const load: PageLoad = async ({ fetch, url }) => {
  try {
    const overview = await call(fetch, 'signup.overview')
    return {
      allowlisted: overview.allowlisted,
      full: overview.full,
      limit: overview.limit,
      ownsMax: overview.owns_max,
      accountsPerPerson: overview.limits.accounts_per_person,
      limits: {
        seats: overview.limits.seats,
        dockets: overview.limits.dockets,
        documentsPerDocket: overview.limits.documents_per_docket,
        aiTier: overview.limits.ai_tier,
      },
      invites: overview.invites.map((invite) => ({ id: invite.id, accountName: invite.account_name, gives: invite.gives, invitedBy: invite.invited_by, expiresAt: invite.expires_at })),
      aiCapUsd: overview.ai_cap_usd,
    }
  } catch (cause) {
    refused(cause, url)
  }
}
