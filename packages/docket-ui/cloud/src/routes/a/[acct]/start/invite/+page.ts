// SPDX-License-Identifier: AGPL-3.0-only
import { error } from '@sveltejs/kit'

import { call, refused } from '$lib/api'
import { onboardingDone } from '$platform/onboarding'

import type { PageLoad } from './$types'

/**
 * Signing up, step 6 (`setup.get`): invite users, one row each - a GitHub login or an email, a role and a place.
 * Then step 7: done, in the first docket's Chat tab.
 */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const { accountAdmin } = await parent()
  // Setting the account up takes an admin of the whole account, as the wizard's pages did.
  if (!accountAdmin) error(403, 'Only an admin of the whole account sets it up.')
  const slug = url.searchParams.get('docket')
  try {
    const setup = await call(fetch, 'setup.get', { params: { acct: params.acct } })
    const first = slug ? setup.dockets.find((docket) => docket.slug === slug) : undefined
    return {
      roles: setup.roles,
      places: setup.places,
      /** Where a row invites to unless changed: General, where everyone already reads, so a role there widens it. */
      defaultPlace: 'space:general',
      firstDocket: first ? { slug: first.slug, name: first.name, place: `docket:${first.id}` } : null,
      rows: setup.invite_rows,
      done: onboardingDone(params.acct, first ? first.slug : null),
    }
  } catch (cause) {
    refused(cause, url)
  }
}
