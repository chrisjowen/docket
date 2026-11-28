// SPDX-License-Identifier: AGPL-3.0-only
import { error } from '@sveltejs/kit'

import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** Signing up, step 3 (`setup.get`): what everyone gets on General, and more spaces. */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const { accountAdmin } = await parent()
  // Setting the account up takes an admin of the whole account, as the wizard's pages did.
  if (!accountAdmin) error(403, 'Only an admin of the whole account sets it up.')
  try {
    const setup = await call(fetch, 'setup.get', { params: { acct: params.acct } })
    return { everyone: setup.everyone, spaces: setup.spaces, more: setup.more_spaces }
  } catch (cause) {
    refused(cause, url)
  }
}
