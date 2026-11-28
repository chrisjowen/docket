// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import { accessSummary, grantRow, placeLabel } from '$lib/views'

import type { PageLoad } from './$types'

/**
 * A space's Users & system accounts (tenancy v2 §3, §8): what the caller may do on the space and why
 * (`access.explain`); for whoever manages access or system accounts here, everyone who reaches it
 * (`access.who`), the grants on it (`grants.list`) and the roles to give (`roles.list`), and whether they may
 * invite people who are not in the account yet straight into it.
 */
export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const acct = { acct: params.acct }
  const key = `space:${params.space}`
  try {
    const { orgs } = await parent()
    const explained = await call(fetch, 'access.explain', { params: acct, query: { place: key } })
    const you = { summary: accessSummary(explained.owner, explained.caps), caps: explained.caps, because: explained.because }
    const place = { key, label: placeLabel(explained.place) }
    const manages = explained.caps.includes('access') || explained.caps.includes('system')
    const guest = orgs.find((org) => org.slug === params.acct)?.role === 'guest'
    const invites = explained.caps.includes('access') && !guest
    if (!manages) return { you, manages, place, reach: [], onSpace: [], onAccount: [], roles: [], people: [], invites }
    const [who, grants, roles] = await Promise.all([
      call(fetch, 'access.who', { params: acct, query: { place: key } }),
      call(fetch, 'grants.list', { params: acct, query: { place: key } }),
      call(fetch, 'roles.list', { params: acct }),
    ])
    return {
      you,
      manages,
      place,
      reach: who.reach,
      onSpace: grants.grants.map(grantRow),
      // Grants on the whole account cover the space too; they are changed on Users.
      onAccount: who.covering.map(grantRow).filter((grant) => grant.place.kind === 'account'),
      roles: roles.roles,
      people: who.candidates.map((candidate) => ({ id: candidate.ref, label: candidate.label })),
      invites,
    }
  } catch (cause) {
    refused(cause, url)
  }
}
