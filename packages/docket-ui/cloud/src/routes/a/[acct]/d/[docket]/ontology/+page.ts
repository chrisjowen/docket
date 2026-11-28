// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import { schemaOf } from '$lib/schema'

import type { PageLoad } from './$types'

/** The Schema tab (`ontology.get`): the head, the open drafts and one draft (`?draft=`), what the documents use. */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const { here } = await parent()
  try {
    const view = await call(fetch, 'ontology.get', { params: { acct: params.acct, docket: params.docket }, query: { draft: url.searchParams.get('draft') ?? undefined } })
    return schemaOf(view, here)
  } catch (cause) {
    refused(cause, url)
  }
}
