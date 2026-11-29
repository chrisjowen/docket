// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from '@sveltejs/kit'

import type { PageLoad } from './$types'

/** Way 1, step 1 done: opening their Docket. Signed out, they sign in first. */
export const load: PageLoad = async ({ parent }) => {
  const { user } = await parent()
  if (!user) redirect(303, '/quickstart/signin')
  return {}
}
