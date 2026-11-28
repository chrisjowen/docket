// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import { capabilityMap } from '$lib/views'

import type { LayoutLoad } from './$types'

/** A space's pages (tenancy v2 §2): the space (`spaces.get`), and what the caller may do on it. */
export const load: LayoutLoad = async ({ fetch, params, url }) => {
  try {
    const space = await call(fetch, 'spaces.get', { params: { acct: params.acct, space: params.space } })
    return {
      space: { id: space.id, slug: space.slug, name: space.name, description: space.description, general: space.general },
      onSpace: capabilityMap(space.caps),
    }
  } catch (cause) {
    refused(cause, url)
  }
}
