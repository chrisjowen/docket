// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import type { CatalogueCard } from '$platform/ontology/catalogue'

import type { PageLoad } from './$types'

/** New docket in a space (`dockets.new`): what it may start from, and whom the caller may give initial access. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const view = await call(fetch, 'dockets.new', { params: { acct: params.org, space: params.space } })
    return { ...view, catalogue: view.catalogue as unknown as CatalogueCard[] }
  } catch (cause) {
    refused(cause, url)
  }
}
