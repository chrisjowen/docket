// SPDX-License-Identifier: AGPL-3.0-only
import { convertOntologyText } from '@chrisjowen/docket'
import { audit } from '@docket/platform-audit'
import { ATTRIBUTE_TYPES, EVIDENCE_LOCATION_FIELDS, ICON_NAMES, WorkspaceError, connectedRepositories, spaceById, type StoreContext } from '@docket/platform-canonical-store'
import {
  MigrationInvalid,
  OntologyInvalid,
  VersionNotFound,
  acceptDocketDraft,
  checkNewDocket,
  discardDocketDraft,
  docketDraftById,
  migrationSteps,
  updateDocketDraft,
  type DocketDraft,
} from '@docket/platform-ontology-service'
import { TenancyError, docketPlace, placeKey, setGrant, spacePlace, type Access } from '@docket/platform-tenancy'

import { scoreSample } from '../sample-score'
import { directory, registry } from '../trust'
import { actorNames, docketLimitOf } from '../workspace'
import { ApiFailure, type AccountCaller } from './caller'
import { account, auditFields, inTenant, runtime, type ApiCall, type Handler } from './context'

/**
 * A new docket's AI-drafted ontology, reviewed in the schema editor before
 * the docket exists (New docket's "Describe your domain"): read, saved,
 * discarded, checked, and made into the docket ("Create docket"). Only its
 * author reaches it, while they may still add dockets to its space; anyone
 * else gets 404, as for a draft that is gone.
 */

/** The draft the path names, its author's, in a space where they may still add dockets. */
async function ownDraft(call: ApiCall, acct: AccountCaller, ctx: StoreContext): Promise<DocketDraft> {
  const found = await docketDraftById(ctx.tx, call.params.id ?? '', call.caller.actor)
  if (!found) throw new ApiFailure('not_found', 'Not found.')
  if (!acct.capsAt(spacePlace(found.spaceId)).has('create')) throw new ApiFailure('forbidden', 'You do not have access to that.')
  return found
}

/** Reads in the account's schema as the caller, refusing whoever may create dockets nowhere first. */
async function reading<T>(call: ApiCall, fn: (acct: AccountCaller, ctx: StoreContext) => Promise<T>): Promise<T> {
  const acct = await account(call)
  if (!acct.canAnywhere('create')) throw new ApiFailure('forbidden', 'You do not have access to that.')
  const { router, keyring } = runtime()
  const keys = await keyring.forOrg(acct.org.id)
  return router.withTenant(acct.org.id, (tx) => fn(acct, { tx, keys }))
}

const invalid = (caught: OntologyInvalid) =>
  new ApiFailure(
    'invalid_request',
    'That is not a valid docket ontology.',
    caught.diagnostics.map((d) => ({ path: 'body.yaml', message: d.message, code: d.code })),
  )

const yamlOf = (call: ApiCall) => String(call.body.yaml ?? '').replace(/\r\n/g, '\n')
const messageOf = (call: ApiCall) => (typeof call.body.message === 'string' ? call.body.message.trim() || null : null)

/** The initial access chosen on New docket, given as the creator (with the new docket in its space): null, or what could not be given. */
async function giveInitialAccess(call: ApiCall, acct: AccountCaller, workspace: { id: string; spaceId: string }, rows: DocketDraft['access']): Promise<string | null> {
  if (!rows.length) return null
  const actor: Access = { ...acct.principal, spaces: new Map([...(acct.principal.spaces ?? []), [workspace.id, workspace.spaceId]]) }
  const place = docketPlace(workspace.id)
  const { router } = runtime()
  try {
    await router.withPlatform(async (tx) => {
      const given = []
      for (const row of rows) {
        const who = row.who === 'everyone' ? ({ kind: 'everyone' } as const) : ({ kind: 'user', id: row.who } as const)
        given.push((await setGrant(tx, { orgId: acct.org.id, who, place, roleId: row.roleId, actor, actorId: call.caller.user.id })).grant)
      }
      await router.enterTenant(tx, acct.org.id)
      for (const grant of given) {
        const target = [`grant:${grant.id}`, grant.who.kind === 'user' ? `user:${grant.who.id}` : 'everyone']
        const args = { place: placeKey(place), role: grant.role.id, add: [], remove: [], initial: true }
        await audit(tx, auditFields({ ...call, action: 'access.grant', audit: { ...call.audit, workspaceId: workspace.id, target, args } }, 'ok'))
      }
    })
    return null
  } catch (cause) {
    if (cause instanceof TenancyError) return cause.message
    throw cause
  }
}

export const DOCKET_DRAFT_HANDLERS: Record<string, Handler> = {
  'docket-drafts.get': async (call) => {
    const read = await reading(call, async (acct, ctx) => {
      const found = await ownDraft(call, acct, ctx)
      return {
        acct,
        draft: found,
        space: await spaceById(ctx.tx, found.spaceId),
        people: await directory(acct, ctx),
        registered: await registry(ctx, null),
        repositories: await connectedRepositories(ctx),
      }
    })
    const name = await actorNames(read.acct)
    return {
      body: {
        pending: {
          id: read.draft.id,
          name: read.draft.name,
          slug: read.draft.slug,
          yaml: read.draft.yaml,
          message: read.draft.message,
          source: read.draft.source,
          author: name(read.draft.author),
          space: read.space ? { slug: read.space.slug, name: read.space.name } : null,
          access: read.draft.access.length,
        },
        usage: { types: {}, relationships: {} },
        trust: { people: read.people, registered: read.registered, repositories: read.repositories, records: [], manage: read.acct.can('settings') },
        vocabulary: { icons: [...ICON_NAMES], attributeTypes: [...ATTRIBUTE_TYPES], locationFields: [...EVIDENCE_LOCATION_FIELDS] },
      },
    }
  },

  'docket-drafts.update': async (call) => {
    const acct = await account(call)
    if (!acct.canAnywhere('create')) throw new ApiFailure('forbidden', 'You do not have access to that.')
    try {
      await inTenant(call, acct, async (ctx) => {
        await ownDraft(call, acct, ctx)
        call.audit.target = [`docket-draft:${call.params.id}`]
        await updateDocketDraft(ctx.tx, call.params.id ?? '', call.caller.actor, { yaml: yamlOf(call), message: messageOf(call) })
      })
    } catch (caught) {
      if (caught instanceof OntologyInvalid) throw invalid(caught)
      if (caught instanceof VersionNotFound) throw new ApiFailure('not_found', caught.message)
      throw caught
    }
    return { body: { id: call.params.id } }
  },

  'docket-drafts.delete': async (call) => {
    const acct = await account(call)
    if (!acct.canAnywhere('create')) throw new ApiFailure('forbidden', 'You do not have access to that.')
    try {
      await inTenant(call, acct, async (ctx) => {
        await ownDraft(call, acct, ctx)
        call.audit.target = [`docket-draft:${call.params.id}`]
        await discardDocketDraft(ctx.tx, call.params.id ?? '', call.caller.actor)
      })
    } catch (caught) {
      if (caught instanceof VersionNotFound) throw new ApiFailure('not_found', caught.message)
      throw caught
    }
    return { status: 204, body: null }
  },

  /** "Create docket": the docket is made with the text as its first published version, and the draft goes. */
  'docket-drafts.accept': async (call) => {
    const acct = await account(call)
    if (!acct.canAnywhere('create')) throw new ApiFailure('forbidden', 'You do not have access to that.')
    const yaml = yamlOf(call)
    const docketLimit = await docketLimitOf(acct.org.id)
    let made: { workspace: { id: string; slug: string; spaceId: string }; access: DocketDraft['access'] }
    try {
      made = await inTenant(call, acct, async (ctx) => {
        await ownDraft(call, acct, ctx)
        const { workspace, version, draft } = await acceptDocketDraft(ctx, call.params.id ?? '', {
          ...(yaml ? { yaml } : {}),
          message: messageOf(call),
          publisher: { actor: call.caller.actor, login: call.caller.user.login },
          requestId: call.meta.requestId,
          docketLimit,
        })
        call.audit.workspaceId = workspace.id
        call.audit.target = [`workspace:${workspace.id}`, `ontology:v${version.number}`, `docket-draft:${call.params.id}`, `space:${workspace.spaceId}`]
        call.audit.args = { slug: workspace.slug, source: version.source }
        return { workspace, access: draft.access }
      })
    } catch (caught) {
      if (caught instanceof OntologyInvalid) throw invalid(caught)
      if (caught instanceof WorkspaceError) throw new ApiFailure('invalid_request', `${caught.message} Discard this draft and describe the docket again under another address.`)
      if (caught instanceof VersionNotFound) throw new ApiFailure('not_found', caught.message)
      throw caught
    }
    // Its initial access, chosen on New docket, as its creator; anything that could not be given shows on its Access tab.
    const problem = await giveInitialAccess(call, acct, made.workspace, made.access)
    return { status: 201, body: { docket: made.workspace.slug, problem } }
  },

  'docket-drafts.check': async (call) => {
    const migration = migrationSteps(call.body.migration ?? [])
    if (!migration) throw new ApiFailure('invalid_request', 'The migration is not a list.')
    const body = await reading(call, async (acct, ctx) => {
      await ownDraft(call, acct, ctx)
      try {
        return { ok: true, check: await checkNewDocket(ctx, String(call.body.yaml), { migration, login: call.caller.user.login }) }
      } catch (caught) {
        if (caught instanceof OntologyInvalid) return { ok: false, invalid: caught.diagnostics }
        if (caught instanceof MigrationInvalid) return { ok: false, migration: caught.problems }
        throw caught
      }
    })
    return { body }
  },

  'docket-drafts.convert': async (call) => {
    await reading(call, (acct, ctx) => ownDraft(call, acct, ctx))
    try {
      return { body: { ok: true, ...convertOntologyText(String(call.body.yaml)) } }
    } catch (caught) {
      return { body: { ok: false, problem: caught instanceof Error ? caught.message : 'The draft is not an ontology.' } }
    }
  },

  'docket-drafts.score': async (call) => {
    const body = await reading(call, async (acct, ctx) => {
      await ownDraft(call, acct, ctx)
      return scoreSample(ctx, null, call.body, String(call.body.yaml), String(call.body.source))
    })
    return { body }
  },
}
