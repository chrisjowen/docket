// SPDX-License-Identifier: AGPL-3.0-only
import { error } from '@sveltejs/kit'

import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/**
 * The operator console (tenancy v2 §3.5, phase 6.3): every account on the platform (`operator.accounts.list`), for its
 * operators alone. Suspend or resume one, and set its own limits on seats and dockets.
 */
export const load: PageLoad = async ({ fetch, url, parent }) => {
  const { user } = await parent()
  // Anyone but an operator gets 404, as if there were nothing here.
  if (!user?.platformAdmin) error(404, 'Not found')
  try {
    const listed = await call(fetch, 'operator.accounts.list')
    return {
      defaults: { maxMembers: listed.defaults.max_members, maxDockets: listed.defaults.max_dockets },
      platform: listed.platform,
      accounts: listed.accounts.map((account) => ({
        id: account.id,
        slug: account.slug,
        name: account.name,
        status: account.status,
        createdAt: account.created_at,
        owners: account.owners,
        people: account.people,
        systemAccounts: account.system_accounts,
        openInvites: account.open_invites,
        limits: { maxMembers: account.limits.max_members, maxDockets: account.limits.max_dockets },
        suspended: account.suspended,
      })),
    }
  } catch (cause) {
    refused(cause, url)
  }
}
