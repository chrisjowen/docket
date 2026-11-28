// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** `/`, the home page for someone signed in: the invites waiting for them (`me.invites.list`), and their accounts. */
export const load: PageLoad = async ({ fetch, url }) => {
  try {
    const { invites } = await call(fetch, 'me.invites.list')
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
  } catch (cause) {
    refused(cause, url)
  }
}
