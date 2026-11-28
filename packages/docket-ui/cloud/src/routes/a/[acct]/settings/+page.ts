// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from '@sveltejs/kit'

import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/**
 * The account's Settings (`accounts.settings.overview`), for whoever may change settings on the whole account.
 * Anyone else who reaches Settings goes straight to the settings they do have: the account's roles.
 */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const { permissions } = await parent()
  if (!permissions.settings) redirect(303, `/a/${encodeURIComponent(params.acct)}/settings/roles`)
  try {
    return await call(fetch, 'accounts.settings.overview', { params: { acct: params.acct } })
  } catch (cause) {
    refused(cause, url)
  }
}
