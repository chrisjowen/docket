// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** The casebook (`accounts.casebook`): every docket the caller reads, with its documents and filings month by month. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    return await call(fetch, 'accounts.casebook', { params: { acct: params.acct } })
  } catch (cause) {
    refused(cause, url)
  }
}
