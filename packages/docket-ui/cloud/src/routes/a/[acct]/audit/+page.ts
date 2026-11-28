// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** The account's audit log (`audit.overview`): in full for whoever sees audit on the account, your own otherwise. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const view = await call(fetch, 'audit.overview', { params: { acct: params.acct }, query: { request: url.searchParams.get('request')?.slice(0, 100) || undefined } })
    // The hash chain's verdict, as the audit package words it.
    return { ...view, verdict: view.verdict as { ok: boolean; brokenAt?: string; events: number } | null }
  } catch (cause) {
    refused(cause, url)
  }
}
