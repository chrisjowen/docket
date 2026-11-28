// SPDX-License-Identifier: AGPL-3.0-only
import { ApiError, call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/**
 * An invite's link (`invite-links.get`, tenancy v2 §6): who invited you to what, and Accept or Decline. Someone not
 * signed in signs in from here and comes back; holding the link is what lets them in.
 */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const { user, csrf } = await parent()
  const base = { link: params.link, next: url.pathname, csrf, signedIn: user !== null }
  try {
    const { invite } = await call(fetch, 'invite-links.get', { params: { link: params.link } })
    return {
      ...base,
      invite: {
        accountName: invite.account_name,
        gives: invite.gives,
        invitedBy: invite.invited_by,
        to: invite.to,
        expiresAt: invite.expires_at,
        state: invite.state as 'open' | 'accepted' | 'declined' | 'cancelled' | 'expired',
        mine: invite.mine,
      },
    }
  } catch (cause) {
    // A link that is not an open invite says so on the page itself.
    if (cause instanceof ApiError && (cause.status === 404 || cause.status === 400)) return { ...base, invite: null }
    refused(cause, url)
  }
}
