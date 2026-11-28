// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/**
 * A docket's Repos tab (`repos.overview`): its repo connections, their last sync and commit, and connecting one,
 * syncing it again, export PRs and disconnecting. `link` and `account` are what the GitHub App's install, through
 * the server, came back with.
 */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const view = await call(fetch, 'repos.overview', { params: { acct: params.acct, docket: params.docket } })
    return { ...view, link: url.searchParams.get('link'), linkedAccount: url.searchParams.get('account') }
  } catch (cause) {
    refused(cause, url)
  }
}
