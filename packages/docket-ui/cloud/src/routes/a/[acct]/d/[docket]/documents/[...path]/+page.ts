// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** One live document (`documents.get`): its record, its text as written, and every revision; `?rev=<n>` an earlier one's. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const { document, shown, revisions } = await call(fetch, 'documents.get', {
      params: { acct: params.acct, docket: params.docket },
      query: { path: params.path, rev: url.searchParams.get('rev') ?? undefined },
    })
    return {
      document: {
        path: document.path,
        resourceId: document.resource_id,
        resourceType: document.resource_type,
        title: document.title,
        origin: document.origin,
        originRef: document.origin_ref,
        revision: document.revision,
        createdBy: document.created_by,
        createdAt: document.created_at,
      },
      shown,
      revisions: revisions.map((revision) => ({ revision: revision.revision, createdBy: revision.created_by, createdAt: revision.created_at })),
    }
  } catch (cause) {
    refused(cause, url)
  }
}
