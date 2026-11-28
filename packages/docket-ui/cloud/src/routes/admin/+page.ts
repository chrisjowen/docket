// SPDX-License-Identifier: AGPL-3.0-only
import { error, redirect } from '@sveltejs/kit'

import type { PageLoad } from './$types'

/** The operator console opens on its accounts; anyone but an operator gets 404. */
export const load: PageLoad = async ({ parent }) => {
  const { user } = await parent()
  // Anyone but an operator gets 404, as if there were nothing here.
  if (!user?.platformAdmin) error(404, 'Not found')
  redirect(307, '/admin/accounts')
}
