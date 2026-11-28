// SPDX-License-Identifier: AGPL-3.0-only
import { error } from '@sveltejs/kit'

import type { PageLoad } from './$types'

/** Spaces + (tenancy v2 §2): a new space. Admins on the whole account make them (§10, question 9). */
export const load: PageLoad = async ({ parent }) => {
  const { createsSpaces } = await parent()
  if (!createsSpaces) error(403, 'Only an admin on the whole account can make a space.')
  return {}
}
