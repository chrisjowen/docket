// SPDX-License-Identifier: AGPL-3.0-only
import { refused } from '$lib/api'
import { loadQueue } from '$lib/proposals'

import type { PageLoad } from './$types'

/** The Proposals queue, opened on the first in its filter (`proposals.list`). */
export const load: PageLoad = async ({ fetch, params, url, parent, depends }) => {
  depends('api:proposals')
  const { here } = await parent()
  try {
    return await loadQueue(fetch, params, url, here, null)
  } catch (cause) {
    refused(cause, url)
  }
}
