// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** "Docket Cloud is invite-only for now" (§8.1): the waitlist entry signing in with GitHub made (`auth.waitlist.get`). */
export const load: PageLoad = async ({ fetch, url }) => {
  try {
    const entry = await call(fetch, 'auth.waitlist.get')
    return { login: entry.login, onList: entry.on_list, described: entry.described, email: entry.email, teamName: entry.team_name, teamSize: entry.team_size }
  } catch (cause) {
    refused(cause, url)
  }
}
