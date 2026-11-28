// SPDX-License-Identifier: AGPL-3.0-only
import { refused } from '$lib/api'
import { loadQueue } from '$lib/proposals'

import type { PageLoad } from './$types'

/** One proposal, beside the queue (`proposals.list` with its id). */
export const load: PageLoad = async ({ fetch, params, url, parent, depends }) => {
  depends('api:proposals')
  const { here } = await parent()
  try {
    return await loadQueue(fetch, params, url, here, params.id)
  } catch (cause) {
    refused(cause, url)
  }
}
