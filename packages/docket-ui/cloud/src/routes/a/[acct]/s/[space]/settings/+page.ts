// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/**
 * A space's Settings (`spaces.settings.overview`, tenancy v2 §5): its models, its slice of the account's monthly
 * cap, its own provider key and where its dockets' graph lives - for whoever may change settings on the space.
 */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    return await call(fetch, 'spaces.settings.overview', { params: { acct: params.acct, space: params.space } })
  } catch (cause) {
    refused(cause, url)
  }
}
