// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'
import { renameApiToken } from '@docket/platform-auth'
import { listWorkspaces } from '@docket/platform-canonical-store'
import { TemplateError, VersionNotFound, deleteOrgTemplate, saveOrgTemplate, updateOrgTemplate } from '@docket/platform-ontology-service'
import { describeServiceAccount } from '@docket/platform-tenancy'

import { accountSettingsView } from '../account-settings'
import { auditOverview } from '../audit-log'
import { casebookOf } from '../casebook'
import { describeDocket, newDocketView } from '../new-docket-page'
import { placeNames, type PlaceNames } from '../grants'
import { membersOverview } from '../members'
import { readsDocket } from '../request'
import { spaceSettingsView } from '../space-settings'
import { spaceOfSlug, spaceOverview } from '../spaces'
import { systemAccountDetail, systemAccountsOverview } from '../system-accounts'
import { templatesOverview } from '../templates'
import { ApiFailure, type AccountCaller } from './caller'
import { account, auditFields, inPlatform, inTenant, reading, refuse, type ApiCall, type Handler } from './context'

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

/** A docket a template is saved from, by id or slug: one the caller reads. */
async function templateDocket(acct: AccountCaller, ref: unknown): Promise<string> {
  const wanted = String(ref ?? '')
  const docket = (await reading(acct, listWorkspaces)).find((each) => each.id === wanted || each.slug === wanted)
  if (!docket || !readsDocket(acct, docket.id)) throw new ApiFailure('invalid_request', 'Choose the docket to save.')
  return docket.id
}

/** A template change, as whoever may change the account's settings, audited in its log. */
async function templateChange<T>(call: ApiCall, fn: (acct: AccountCaller, actor: string) => Promise<T>): Promise<T> {
  const acct = await account(call)
  if (!acct.can('settings')) refuse('You cannot change this account’s templates.')
  try {
    return await fn(acct, call.caller.actor)
  } catch (caught) {
    if (caught instanceof TemplateError) throw new ApiFailure(caught.code === 'not-found' ? 'not_found' : 'invalid_request', caught.message)
    if (caught instanceof VersionNotFound) throw new ApiFailure('invalid_request', caught.message)
    throw caught
  }
}

const details = (body: Record<string, unknown>) => ({
  ...(typeof body.name === 'string' ? { name: body.name } : {}),
  ...(typeof body.description === 'string' ? { description: body.description } : {}),
  ...(typeof body.tags === 'string' ? { tags: body.tags } : {}),
})

export const ACCOUNT_HANDLERS: Record<string, Handler> = {
  'accounts.casebook': async (call) => ({ body: await casebookOf(await account(call)) }),

  'spaces.overview': async (call) => {
    const scope = await spaceOfSlug(await account(call), call.params.space ?? '')
    if (!scope) throw new ApiFailure('not_found', 'Not found.')
    return { body: await spaceOverview(scope) }
  },

  'dockets.new': async (call) => {
    const scope = await spaceOfSlug(await account(call), call.params.space ?? '')
    if (!scope) throw new ApiFailure('not_found', 'Not found.')
    if (!scope.caps.has('create')) refuse(`You cannot add dockets to ${scope.space.name}.`)
    return { body: await newDocketView(scope, call.caller.actor) }
  },

  'docket-drafts.create': async (call) => {
    const scope = await spaceOfSlug(await account(call), call.params.space ?? '')
    if (!scope) throw new ApiFailure('not_found', 'Not found.')
    call.audit.orgId = scope.access.org.id
    if (!scope.caps.has('create')) refuse(`You cannot add dockets to ${scope.space.name}.`)
    const slug = String(call.body.slug).trim().toLowerCase()
    const done = await describeDocket(
      scope,
      {
        name: String(call.body.name).trim(),
        slug,
        description: String(call.body.description ?? ''),
        grants: (call.body.grants as { who: string; role: string }[] | undefined) ?? [],
        actor: call.caller.actor,
        userId: call.caller.user.id,
      },
      async (tx, id) => {
        call.audit.target = [`docket-draft:${id}`, `space:${scope.space.id}`]
        call.audit.args = { slug, space: scope.space.slug }
        await audit(tx, auditFields(call, 'ok'))
        call.audit.written = true
      },
    )
    if ('problem' in done) throw new ApiFailure('invalid_request', done.problem)
    return { status: 201, body: done }
  },

  'templates.overview': async (call) => ({ body: await templatesOverview(await account(call)) }),

  'templates.create': async (call) => {
    const saved = await templateChange(call, async (acct, actor) => {
      const workspace = await templateDocket(acct, call.body.docket)
      call.audit.workspaceId = workspace
      return inTenant(call, acct, async (ctx) => {
        const made = await saveOrgTemplate(ctx.tx, { name: '', description: '', tags: '', ...details(call.body), fromWorkspaceId: workspace, actor })
        call.audit.target = [`template:${made.id}`]
        return made
      })
    })
    return { status: 201, body: { id: saved.id, name: saved.name } }
  },

  'templates.update': async (call) => {
    const updated = await templateChange(call, async (acct, actor) => {
      const workspace = call.body.docket !== undefined ? await templateDocket(acct, call.body.docket) : null
      if (workspace) call.audit.workspaceId = workspace
      call.audit.target = [`template:${call.params.id}`]
      return inTenant(call, acct, (ctx) => updateOrgTemplate(ctx.tx, call.params.id ?? '', { ...details(call.body), ...(workspace ? { fromWorkspaceId: workspace } : {}), actor }))
    })
    return { body: { id: updated.id, name: updated.name } }
  },

  'templates.delete': async (call) => {
    await templateChange(call, async (acct) => {
      call.audit.target = [`template:${call.params.id}`]
      return inTenant(call, acct, (ctx) => deleteOrgTemplate(ctx.tx, call.params.id ?? ''))
    })
    return { status: 204, body: null }
  },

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

  'accounts.settings.overview': async (call) => {
    const acct = await account(call)
    if (!acct.can('settings')) refuse(`You cannot change ${acct.org.name}'s settings.`)
    const view = await accountSettingsView(acct)
    return { body: { ...view, models: view.models.map((slot) => ({ ...slot, choices: [...slot.choices], offers: [...slot.offers], allowed: [...slot.allowed] })) } }
  },

  'spaces.settings.overview': async (call) => {
    const scope = await spaceOfSlug(await account(call), call.params.space ?? '')
    if (!scope) throw new ApiFailure('not_found', 'Not found.')
    if (!scope.caps.has('settings')) refuse('Changing settings here needs the Change settings capability on this space.')
    const view = await spaceSettingsView(scope.access, scope.space)
    const slots = view.models.map((slot) => ({ ...slot, choices: [...slot.choices], offers: [...slot.offers], allowed: [...slot.allowed] }))
    return { body: { ...view, models: slots } }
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
