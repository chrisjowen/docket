// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import type { DocketQueriesPage } from '$platform/server/docket-settings'

import type { PageLoad } from './$types'

/**
 * Settings › Queries (`dockets.queries.overview`): the docket's recent questions replayed step by step, read-only -
 * everyone's for whoever sees audit and usage here, the caller's own otherwise.
 */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    return (await call(fetch, 'dockets.queries.overview', { params: { acct: params.acct, docket: params.docket } })) as unknown as DocketQueriesPage
  } catch (cause) {
    refused(cause, url)
  }
}
