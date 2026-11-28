// SPDX-License-Identifier: AGPL-3.0-only
import { renameApiToken } from '@docket/platform-auth'
import { describeServiceAccount } from '@docket/platform-tenancy'

import { auditOverview } from '../audit-log'
import { placeNames, type PlaceNames } from '../grants'
import { membersOverview } from '../members'
import { systemAccountDetail, systemAccountsOverview } from '../system-accounts'
import { account, inPlatform, refuse, type ApiCall, type Handler } from './context'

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

/** The system account a call names, which the caller may change: not managed by the org admin API, and reaching only where they manage it. */
async function changeableSystemAccount(call: ApiCall) {
  const acct = await account(call)
  const detail = await systemAccountDetail(acct, call.caller.user.id, call.params.id ?? '', false)
  if (!detail.mayChange) refuse(detail.account.managed ? 'This system account is managed through the org admin API.' : 'You do not manage system accounts where it reaches.')
  call.audit.target = [`user:${detail.account.id}`]
  return { acct, detail }
}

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

  'audit.overview': async (call) => {
    const acct = await account(call)
    const request = typeof call.query.request === 'string' && call.query.request ? call.query.request.slice(0, 100) : null
    const view = await auditOverview(acct, call.caller.user.id, request)
    return { body: { ...view, events: view.events.map((entry) => ({ ...entry, ip: entry.ip ?? null, latencyMs: entry.latencyMs ?? null })) } }
  },

  'system-accounts.overview': async (call) => {
    const acct = await account(call)
    const [view, names] = await Promise.all([systemAccountsOverview(acct), placeNames(acct.org.id)])
    return { body: { ...view, places: view.places.map((place) => ({ ...place, key: refOfKey(place.key, names) })) } }
  },

  'system-accounts.detail': async (call) => {
    const acct = await account(call)
    const [view, names] = await Promise.all([
      systemAccountDetail(acct, call.caller.user.id, call.params.id ?? '', typeof call.query.created === 'string'),
      placeNames(acct.org.id),
    ])
    return {
      body: {
        ...view,
        grants: view.grants.map((grant) => withRef(grant, names)),
        places: view.places.map((place) => ({ ...place, key: refOfKey(place.key, names) })),
      },
    }
  },

  'system-accounts.update': async (call) => {
    const { acct, detail } = await changeableSystemAccount(call)
    const description = typeof call.body.description === 'string' ? call.body.description.trim().slice(0, 200) || null : null
    await inPlatform(call, acct, (tx) => describeServiceAccount(tx, { orgId: acct.org.id, serviceId: detail.account.id, description }))
    return { status: 204, body: null }
  },

  'system-accounts.tokens.update': async (call) => {
    const { acct, detail } = await changeableSystemAccount(call)
    const tokenId = call.params.token ?? ''
    await inPlatform(call, acct, async (tx) => {
      const renamed = await renameApiToken(tx, { orgId: acct.org.id, tokenId, ownerId: detail.account.id, name: String(call.body.name ?? '') })
      call.audit.target = [tokenId]
      call.audit.args = { prefix: renamed.prefix, from: renamed.before, to: renamed.after }
    })
    return { status: 204, body: null }
  },
}
