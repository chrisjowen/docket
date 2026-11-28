// SPDX-License-Identifier: AGPL-3.0-only
import { error, redirect } from '@sveltejs/kit'

import { ONBOARDING_PARAM } from '$platform/onboarding'

import type { PageLoad } from './$types'

/**
 * Signing up, step 4 (tenancy v2 §6): the first docket, made on the same New docket page as every other, opened
 * from General's + (or the first space the admin may add a docket to). Made there, it goes on to step 5.
 */
export const load: PageLoad = async ({ params, parent }) => {
  const { accountAdmin, spaces } = await parent()
  if (!accountAdmin) error(403, 'Only an admin of the whole account sets it up.')
  const space = spaces.find((each) => each.slug === 'general' && each.create) ?? spaces.find((each) => each.create)
  if (!space) error(403, 'You cannot add a docket anywhere in this account.')
  redirect(307, `/a/${encodeURIComponent(params.acct)}/s/${encodeURIComponent(space.slug)}/new?${ONBOARDING_PARAM}=1`)
}
