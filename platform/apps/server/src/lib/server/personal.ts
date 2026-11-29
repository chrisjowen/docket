// SPDX-License-Identifier: AGPL-3.0-only
import { audit, type AuditEventInput } from '@docket/platform-audit'
import { personalMcpUrl } from '@docket/platform-auth'
import { listWorkspaces, WorkspaceError } from '@docket/platform-canonical-store'
import { createWorkspace } from '@docket/platform-ontology-service'
import {
  GENERAL_SPACE_ID,
  PERSONAL_DOCKET,
  TenancyError,
  discardUnprovisionedOrg,
  identitiesOf,
  insertPersonalOrg,
  newTenantId,
  personalAccountOf,
  personalSlugBase,
  type Org,
} from '@docket/platform-tenancy'

import { docketNumbers } from '$lib/docket'

import { mayCreateAccounts, type SignedIn } from './request'
import { getRuntime } from './runtime'
import { docketLimitOf } from './workspace'

/**
 * Personal accounts (quick start): a person's own account, named for them,
 * with a docket called Me started from the personal-knowledge template. It is
 * made on their first sign-in (the web UI's quick start calls
 * `personal.ensure`), or when an AI client they sign in at the bare MCP address
 * (`/mcp`) is allowed and they have none yet. The bare address then always
 * reaches it.
 */

export interface PersonalAccount {
  org: Pick<Org, 'id' | 'slug' | 'name'>
  /** Its Me docket; null when it was deleted since. */
  docket: { id: string; slug: string; name: string; number: string | null } | null
}

/** Where a person's personal account and Me docket are, if they have them: nothing is made. */
export async function findPersonalAccount(userId: string): Promise<PersonalAccount | null> {
  const { router } = getRuntime()
  const org = await router.withPlatform((tx) => personalAccountOf(tx, userId))
  if (!org || org.status !== 'active') return null
  return { org: { id: org.id, slug: org.slug, name: org.name }, docket: await meDocketOf(org.id) }
}

async function meDocketOf(orgId: string): Promise<PersonalAccount['docket']> {
  const all = await getRuntime().router.withTenant(orgId, listWorkspaces)
  const me = all.find((workspace) => workspace.slug === PERSONAL_DOCKET.slug)
  return me ? { id: me.id, slug: me.slug, name: me.name, number: docketNumbers(all).get(me.slug) ?? null } : null
}

/** The personal account's view, as `personal.get` and `personal.ensure` answer it. */
export function personalView(user: Pick<SignedIn, 'allowlisted'>, found: PersonalAccount | null) {
  const { origin } = getRuntime()
  return {
    account: found ? { slug: found.org.slug, name: found.org.name } : null,
    docket: found?.docket ? { slug: found.docket.slug, name: found.docket.name, number: found.docket.number } : null,
    mcp_url: personalMcpUrl(origin),
    agents_md_url: new URL('/AGENTS.md', origin).toString(),
    may_create: mayCreateAccounts(user),
  }
}

export class PersonalAccountError extends Error {
  override name = 'PersonalAccountError'
  constructor(
    readonly code: 'forbidden' | 'limit' | 'failed',
    message: string,
  ) {
    super(message)
  }
}

/**
 * The person's personal account and its Me docket, made when they have none:
 * the account at their name (their GitHub login, or for an identity with no
 * handle a name from their email, made unique), provisioned, then Me in its
 * General space. A sign-in that may not create accounts (an invite-only
 * server's, off its list) is refused. Each step is recorded in the account's
 * log. Two calls at once make one account.
 */
export async function ensurePersonalAccount(user: SignedIn, meta: { requestId: string; ip: string | null; userAgent: string | null }): Promise<{ account: PersonalAccount; created: boolean }> {
  const started = performance.now()
  const actor = `user:${user.id}` as const
  const event = (orgId: string | null, action: string, target: string[], args?: unknown) => ({
    orgId,
    actor,
    ip: meta.ip,
    userAgent: meta.userAgent,
    action,
    target,
    ...(args === undefined ? {} : { args }),
    outcome: 'ok' as const,
    latencyMs: performance.now() - started,
    requestId: meta.requestId,
  })

  const existing = await findPersonalAccount(user.id)
  if (existing) {
    // An account whose Me never got made (or that holds no docket at all now) gets it; one with other dockets is left be.
    if (!existing.docket && (await makeMe(existing.org.id, user, meta.requestId, event))) return { account: (await findPersonalAccount(user.id)) ?? existing, created: false }
    return { account: existing, created: false }
  }
  if (!mayCreateAccounts(user)) {
    throw new PersonalAccountError('forbidden', 'This server is invite-only: only people on its list can have an account made. Ask someone for an invite to theirs instead.')
  }
  const { router, provisioner, maxOrgs } = getRuntime()

  let made: { org: Org; created: boolean }
  try {
    made = await router.withPlatform(async (tx) => {
      const handle = (await identitiesOf(tx, user.id)).some((identity) => identity.provider !== 'oidc')
      const result = await insertPersonalOrg(tx, { id: newTenantId(), base: personalSlugBase({ login: user.login, emails: user.emails, handle }), ownerId: user.id, maxOrgs })
      if (result.created) await audit(tx, event(null, 'org.create', [`org:${result.org.id}`, `slug:${result.org.slug}`], { personal: true }))
      return result
    })
  } catch (cause) {
    if (cause instanceof TenancyError && cause.code === 'limit') throw new PersonalAccountError('limit', cause.message)
    throw cause
  }
  const orgId = made.org.id
  if (made.org.status === 'provisioning') {
    // Another sign-in is making it right now, or this one is: provisioning is idempotent, so both finish it.
    try {
      await provisioner.provision({ orgId })
    } catch (caught) {
      console.error(`[${meta.requestId}] provisioning personal account ${orgId}: ${caught instanceof Error ? caught.message : String(caught)}`)
      if (made.created) await router.withPlatform((tx) => discardUnprovisionedOrg(tx, orgId))
      throw new PersonalAccountError('failed', 'Your Docket could not be set up. Nothing was kept; try again.')
    }
    await router.withTenant(orgId, (tx) => audit(tx, event(orgId, 'org.provision', [`org:${orgId}`], { personal: true })))
  }
  if (made.created) await makeMe(orgId, user, meta.requestId, event)
  const account = await findPersonalAccount(user.id)
  if (!account) throw new PersonalAccountError('failed', 'Your Docket could not be set up. Try again.')
  return { account, created: made.created }
}

type EventOf = (orgId: string | null, action: string, target: string[], args?: unknown) => AuditEventInput

/**
 * Makes Me in the account's General space, from the personal-knowledge
 * template, when the account holds no docket yet. False when it did not: it
 * holds one already, or Me could not be made (the account then stands without
 * it, and the next `personal.ensure` tries again).
 */
async function makeMe(orgId: string, user: SignedIn, requestId: string, event: EventOf): Promise<boolean> {
  const { router, keyring } = getRuntime()
  try {
    const keys = await keyring.forOrg(orgId)
    return await router.withTenant(orgId, async (tx) => {
      if ((await listWorkspaces(tx)).length > 0) return false
      const { workspace, version } = await createWorkspace(
        { tx, keys },
        {
          name: PERSONAL_DOCKET.name,
          slug: PERSONAL_DOCKET.slug,
          start: { template: PERSONAL_DOCKET.template },
          spaceId: GENERAL_SPACE_ID,
          publisher: { actor: `user:${user.id}`, login: user.login },
          requestId,
          docketLimit: await docketLimitOf(orgId),
        },
      )
      await audit(tx, {
        ...event(orgId, 'workspace.create', [`workspace:${workspace.id}`, `ontology:v${version.number}`, `space:${GENERAL_SPACE_ID}`], { slug: workspace.slug, source: version.source, personal: true }),
        workspaceId: workspace.id,
      })
      return true
    })
  } catch (caught) {
    if (!(caught instanceof WorkspaceError)) console.error(`[${requestId}] personal docket in ${orgId}: ${caught instanceof Error ? caught.message : String(caught)}`)
    return false
  }
}
