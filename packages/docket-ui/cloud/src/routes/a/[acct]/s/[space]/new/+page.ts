// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import { ONBOARDING_PARAM } from '$platform/onboarding'
import type { CatalogueCard } from '$platform/ontology/catalogue'

import type { PageLoad } from './$types'

/** New docket in a space (`dockets.new`): what it may start from, and whom the caller may give initial access. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const view = await call(fetch, 'dockets.new', { params: { acct: params.acct, space: params.space } })
    return {
      ...view,
      catalogue: view.catalogue as unknown as CatalogueCard[],
      /** Step 4 of signing up (tenancy v2 §6): the same page, which then goes on to step 5. */
      onboarding: url.searchParams.get(ONBOARDING_PARAM) === '1',
    }
  } catch (cause) {
    refused(cause, url)
  }
}
