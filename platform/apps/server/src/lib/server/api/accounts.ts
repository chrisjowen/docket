// SPDX-License-Identifier: AGPL-3.0-only
import { placeNames, type PlaceNames } from '../grants'
import { membersOverview } from '../members'
import { account, type Handler } from './context'

/**
 * What the account's own pages read (`@docket/api`'s accounts.ts), with the
 * checks those pages make: the same functions the pages' loads were.
 */

/**
 * A place as a page's forms name it, by id (`docket:<id>`), as the API names it (`docket:<slug>`), so a form
 * posts what `grants.create` and `invites.create` take.
 */
export function refOfKey(key: string, names: PlaceNames): string {
  const [kind, id] = key.split(':') as [string, string | undefined]
  if (kind === 'space' && id) return `space:${names.spaces.get(id)?.slug ?? id}`
  if (kind === 'docket' && id) return `docket:${names.dockets.get(id)?.slug ?? id}`
  return key
}

/** A grant as a page shows it, its place named as the API names it. */
const withRef = <T extends { place: { key: string } }>(grant: T, names: PlaceNames): T => ({ ...grant, place: { ...grant.place, key: refOfKey(grant.place.key, names) } })

export const ACCOUNT_HANDLERS: Record<string, Handler> = {
  'members.overview': async (call) => {
    const acct = await account(call)
    const [view, names] = await Promise.all([membersOverview(acct, call.caller.user.login), placeNames(acct.org.id)])
    return {
      body: {
        ...view,
        invitePlaces: view.invitePlaces.map((place) => ({ ...place, key: refOfKey(place.key, names) })),
        everyone: view.everyone.map((grant) => withRef(grant, names)),
        people: view.people.map((person) => ({
          ...person,
          accountGrant: person.accountGrant ? withRef(person.accountGrant, names) : null,
          grants: person.grants.map((grant) => withRef(grant, names)),
        })),
        accountPlace: refOfKey(view.accountPlace, names),
      },
    }
  },
}
