// SPDX-License-Identifier: AGPL-3.0-only
import { error } from '@sveltejs/kit'

import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** Signing up, step 5 (`setup.get`): connect an AI client, at the account's one MCP address. */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const { accountAdmin } = await parent()
  // Setting the account up takes an admin of the whole account, as the wizard's pages did.
  if (!accountAdmin) error(403, 'Only an admin of the whole account sets it up.')
  const docket = url.searchParams.get('docket')
  try {
    const setup = await call(fetch, 'setup.get', { params: { acct: params.acct } })
    return { endpoint: setup.mcp_endpoint, docket: docket && /^[a-z0-9][a-z0-9-]{0,39}$/.test(docket) ? docket : null }
  } catch (cause) {
    refused(cause, url)
  }
}
