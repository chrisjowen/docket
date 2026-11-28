// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/**
 * The consent screen of the MCP OAuth flow (`oauth.consent.get`, §8.2 step 4): who is asking, where the code goes,
 * and what the connection would reach. Only the browser that started the request sees it.
 */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    return { uid: params.uid, ...(await call(fetch, 'oauth.consent.get', { params: { uid: params.uid } })) }
  } catch (cause) {
    refused(cause, url)
  }
}
