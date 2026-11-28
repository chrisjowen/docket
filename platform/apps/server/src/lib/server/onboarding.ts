// SPDX-License-Identifier: AGPL-3.0-only
import { isAccountAdmin } from '@docket/platform-tenancy'
import { error, type RequestEvent } from '@sveltejs/kit'

import { ONBOARDING_PARAM } from '$lib/onboarding'

import { orgAccess, type OrgAccess } from './request'

/**
 * The account being set up (tenancy v2 §6, steps 3 to 6): whoever made it
 * is its Owner, and setting it up takes an Admin on the whole account, who
 * may make spaces and give access anywhere in it. Anyone else is refused.
 */
export async function settingUp(event: RequestEvent): Promise<OrgAccess> {
  const access = await orgAccess(event)
  if (!isAccountAdmin(access.principal)) error(403, 'Only an admin of the whole account sets it up.')
  return access
}

/** The docket step 4 made, as the later steps carry it (`?docket=`): a slug, or null. */
export function firstDocketOf(url: URL): string | null {
  const slug = url.searchParams.get('docket')
  return slug && /^[a-z0-9][a-z0-9-]{0,39}$/.test(slug) ? slug : null
}

/** Whether New docket is step 4 of signing up: opened, and posted, with `?start=1`. */
export const onboarding = (event: Pick<RequestEvent, 'url'>): boolean => event.url.searchParams.get(ONBOARDING_PARAM) === '1'
