// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from '@sveltejs/kit'

import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/**
 * `/`, the home page for someone signed in: the invites waiting for them (`me.invites.list`), and their accounts.
 * Someone new - no account and no invite, who may have one made - starts the quick start: their own Docket and a
 * docket called Me, made at once, then picking their assistant.
 */
export const load: PageLoad = async ({ fetch, url, parent }) => {
  let invites
  try {
    invites = (await call(fetch, 'me.invites.list')).invites
  } catch (cause) {
    refused(cause, url)
  }
  const { user, orgs } = await parent()
  if (user?.allowlisted && orgs.length === 0 && invites.length === 0) redirect(303, '/quickstart/making')
  return {
    view: 'home' as const,
    invites: invites.map((invite) => ({
      id: invite.id,
      orgName: invite.account.name,
      orgSlug: invite.account.slug,
      role: invite.role,
      invitedByLogin: invite.invited_by,
      expiresAt: invite.expires_at,
    })),
  }
}
