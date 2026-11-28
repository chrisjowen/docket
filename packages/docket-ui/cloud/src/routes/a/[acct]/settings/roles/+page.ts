// SPDX-License-Identifier: AGPL-3.0-only
import { error } from '@sveltejs/kit'

import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/**
 * Settings › Roles (`roles.list`): the built-in roles and the account's own. Only an admin on the whole account
 * changes them; everyone else who reaches Settings reads them. A guest sees none of it.
 */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const { orgs, accountAdmin } = await parent()
  if (orgs.find((org) => org.slug === params.acct)?.role === 'guest') error(404, 'Not found')
  try {
    const { roles } = await call(fetch, 'roles.list', { params: { acct: params.acct } })
    return { roles, mayEdit: accountAdmin, editing: url.searchParams.get('edit') }
  } catch (cause) {
    refused(cause, url)
  }
}
