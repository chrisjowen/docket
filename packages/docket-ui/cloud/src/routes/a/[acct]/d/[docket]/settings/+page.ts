// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import type { DocketSettingsPage } from '$platform/server/docket-settings'

import type { PageLoad } from './$types'

/**
 * A docket's Settings tab (`dockets.settings.overview`): its models, its background enrichment and cognee,
 * saving it as a template and deleting it. Everyone who reads the docket sees it.
 */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    return (await call(fetch, 'dockets.settings.overview', { params: { acct: params.acct, docket: params.docket } })) as unknown as DocketSettingsPage
  } catch (cause) {
    refused(cause, url)
  }
}
