// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** The docket's documents (`documents.list`), each with what the validator says of it under the published head. */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const { here } = await parent()
  try {
    const listed = await call(fetch, 'documents.list', { params: { acct: params.acct, docket: params.docket } })
    return {
      write: here.write,
      limit: listed.limit,
      documents: listed.documents.map((document) => ({
        path: document.path,
        resourceId: document.resource_id,
        resourceType: document.resource_type,
        title: document.title,
        origin: document.origin,
        revision: document.revision,
        createdBy: document.created_by,
        diagnostics: document.diagnostics,
      })),
    }
  } catch (cause) {
    refused(cause, url)
  }
}
