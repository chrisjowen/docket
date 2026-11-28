// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** A space's Dockets (`spaces.overview`): every docket in it the caller sees, and their access on the space. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    return await call(fetch, 'spaces.overview', { params: { acct: params.acct, space: params.space } })
  } catch (cause) {
    refused(cause, url)
  }
}
