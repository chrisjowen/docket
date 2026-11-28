// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import type { GrantRow } from '$lib/views'

import type { PageLoad } from './$types'

/** A grant as the Users page shows it (the server's own view of one). */
type Grant = GrantRow & { add: string[]; remove: string[]; createdAt: string }

/** Users (`members.overview`): the people of the account with their grants, the invites and where to invite. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const view = await call(fetch, 'members.overview', { params: { acct: params.acct } })
    return {
      ...view,
      roles: view.roles as unknown as { id: string; name: string; description: string | null; caps: string[]; builtin: boolean }[],
      everyone: view.everyone as unknown as Grant[],
      people: view.people.map((person) => ({
        ...person,
        accountGrant: (person.accountGrant ?? null) as Grant | null,
        grants: person.grants as unknown as Grant[],
      })),
      invites: view.invites as unknown as {
        id: string
        githubLogin: string | null
        email: string | null
        role: string
        place: string
        guest: boolean
        invitedByLogin: string
        emailed: boolean
        emailedTo: string | null
        createdAt: string | null
        expiresAt: string | null
      }[],
    }
  } catch (cause) {
    refused(cause, url)
  }
}
