// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import type { DocketSyncPage } from '$platform/server/docket-settings'

import type { PageLoad } from './$types'

/**
 * Settings › Sync (`dockets.sync.overview`): how the docket's documents reach its stores, read-only; the open page
 * follows the stores' standing through `dockets.sync.status`, and an owner asks for a re-check.
 */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    return (await call(fetch, 'dockets.sync.overview', { params: { acct: params.acct, docket: params.docket } })) as unknown as DocketSyncPage
  } catch (cause) {
    refused(cause, url)
  }
}
