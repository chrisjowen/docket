// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import { asGraph } from '$lib/views'
import { FILINGS_SHOWN, overviewOf } from '$platform/overview'

import type { PageLoad } from './$types'

/** A docket's overview: its graph (`dockets.graph`) and latest filings (`activity.list`), with its MCP address. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  const docket = { acct: params.acct, docket: params.docket }
  try {
    const [graph, activity, found] = await Promise.all([
      call(fetch, 'dockets.graph', { params: docket }),
      call(fetch, 'activity.list', { params: docket, query: { limit: String(FILINGS_SHOWN) } }),
      call(fetch, 'dockets.get', { params: docket }),
    ])
    return overviewOf(asGraph(graph), activity.events, found.mcp_url)
  } catch (cause) {
    refused(cause, url)
  }
}
