// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** Every published version with its author, message and structural diff from the one before (`ontology.versions`). */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const { here } = await parent()
  try {
    const { versions } = await call(fetch, 'ontology.versions', { params: { acct: params.acct, docket: params.docket } })
    const published = Number(url.searchParams.get('published') ?? 0)
    return {
      rollback: here.publish,
      propose: here.propose,
      published: published || null,
      versions: versions.map((version) => ({
        number: version.number,
        message: version.message,
        source: version.source,
        publishedBy: version.published_by,
        publishedAt: version.published_at,
        hash: version.hash,
        classification: version.classification,
        affected: version.affected,
        migration: version.migration,
        dispositions: version.dispositions,
        changes: version.changes as unknown as { op: string; text: string }[],
        yaml: version.yaml,
      })),
    }
  } catch (cause) {
    refused(cause, url)
  }
}
