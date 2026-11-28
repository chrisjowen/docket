// SPDX-License-Identifier: AGPL-3.0-only
import { error } from '@sveltejs/kit'

import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** The beta waitlist (`operator.waitlist.list`), for platform operators alone: everyone else gets 404. */
export const load: PageLoad = async ({ fetch, url, parent }) => {
  const { user } = await parent()
  // Anyone but an operator gets 404, as if there were nothing here.
  if (!user?.platformAdmin) error(404, 'Not found')
  const asked = url.searchParams.get('status')
  const status = asked === 'invited' || asked === 'all' ? asked : 'waiting'
  try {
    const listed = await call(fetch, 'operator.waitlist.list', { query: { status } })
    return {
      filter: listed.filter,
      waiting: listed.waiting,
      orgs: listed.platform,
      entries: listed.entries.map((entry) => ({
        id: entry.id,
        via: entry.via,
        email: entry.email,
        teamName: entry.team_name,
        teamSize: entry.team_size,
        githubLogin: entry.github_login,
        githubVerified: entry.github_verified,
        note: entry.note,
        status: entry.status,
        allowlisted: entry.allowlisted,
        createdAt: entry.created_at,
        invitedAt: entry.invited_at,
        invitedByLogin: entry.invited_by,
      })),
    }
  } catch (cause) {
    refused(cause, url)
  }
}
