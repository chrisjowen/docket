// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import { vocabularyOf } from '$lib/records'
import { asGraph } from '$lib/views'

import type { PageLoad } from './$types'

/** The graph browser: the docket's graph (`dockets.graph`), and what the capture forms offer (`records.vocabulary`). */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const docket = { acct: params.acct, docket: params.docket }
  const { here } = await parent()
  try {
    const [graph, vocabulary] = await Promise.all([
      call(fetch, 'dockets.graph', { params: docket }),
      here.write ? call(fetch, 'records.vocabulary', { params: docket }).then(vocabularyOf) : null,
    ])
    return {
      graph: asGraph(graph),
      // Rebuilding resets and replays every projection: an admin's call.
      canRebuild: here.publish,
      // The policy chips in a record's "Why" open the schema editor on the policy.
      canEditSchema: here.propose,
      capture: { canWrite: here.write, vocabulary: vocabulary ?? { types: [], relationships: [], sources: [], locationFields: [] } },
    }
  } catch (cause) {
    refused(cause, url)
  }
}
