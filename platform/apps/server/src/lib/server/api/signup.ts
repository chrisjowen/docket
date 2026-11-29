// SPDX-License-Identifier: AGPL-3.0-only
import { AI_ALLOWANCE } from '@docket/platform-ai'
import { audit } from '@docket/platform-audit'
import { accountMcpUrl } from '@docket/platform-auth'
import { WorkspaceError, insertSpace, listSpaces, newSpaceProblem } from '@docket/platform-canonical-store'
import {
  GENERAL_SPACE_ID,
  LIMITS,
  TenancyError,
  countLiveOrgs,
  countOwnedOrgs,
  createInvite,
  isAccountAdmin,
  listGrants,
  openInvitesFor,
  placeKey,
  removeGrant,
  setGrant,
  spacePlace,
  type IssuedInvite,
} from '@docket/platform-tenancy'

import { placeLabel, placeNames, placeOf, placesToGive, rolesFor } from '../grants'
import { isPlatformAdmin, mayCreateAccounts } from '../request'
import { inviteGives, inviteeOf, sendInvite, sentNote } from '../invites'
import { ApiFailure, type AccountCaller } from './caller'
import { account, auditFields, refuse, runtime, type ApiCall, type Handler } from './context'

/**
 * Signing up (tenancy v2 §6), as the web UI's wizard calls it: steps 1 and 2
 * (`signup.overview`; the account itself is `accounts.create`), and setting
 * the new account up - steps 3, 5 and 6 - for an admin of the whole account.
 * Each change is all or none and recorded in the account's log event by
 * event, as the wizard's pages recorded them.
 */

/** What everyone in the account may get on General: Reader by default (tenancy v2 §10, question 5). */
const EVERYONE = ['reader', 'writer', 'none'] as const
type Everyone = (typeof EVERYONE)[number]
/** How many more spaces step 3 names at once; Spaces + makes more later. */
const MORE_SPACES = 4
/** How many people step 6 invites at once; Users › Invite invites more later. */
const INVITE_ROWS = 5

/** A space's address from its name: what Spaces + suggests too. */
function slugFor(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
}

/** The account being set up: setting it up takes an admin of the whole account, as the wizard's pages did. */
async function settingUp(call: ApiCall): Promise<AccountCaller> {
  const acct = await account(call)
  if (!isAccountAdmin(acct.principal)) refuse('Only an admin of the whole account sets it up.')
  return acct
}

/** One event in the account's log, beside the call's: as the wizard's page recorded it. */
const event = (call: ApiCall, action: string, target: string[], args: unknown) => auditFields({ ...call, action, audit: { ...call.audit, target, args } }, 'ok')

export const SIGNUP_HANDLERS: Record<string, Handler> = {
  'signup.overview': async (call) => {
    const user = call.caller.session
    if (!user) refuse('Only your own browser session can do this, never a token.')
    const { router, maxOrgs } = runtime()
    const { live, invites, owned } = await router.withPlatform(async (tx) => ({
      live: await countLiveOrgs(tx),
      invites: await openInvitesFor(tx, user),
      owned: await countOwnedOrgs(tx, user.id),
    }))
    // The accounts one person may own; the platform's admins are given no limit.
    const ownLimit = isPlatformAdmin(user) ? null : LIMITS.accountsPerPerson
    const named = await Promise.all(
      invites.map(async (invite) => {
        const names = await placeNames(invite.orgId)
        return {
          id: invite.id,
          account_name: invite.orgName,
          gives: inviteGives(invite, placeLabel(invite.place, names, invite.orgName)),
          invited_by: invite.invitedByLogin,
          expires_at: invite.expiresAt.toISOString(),
        }
      }),
    )
    return {
      body: {
        allowlisted: mayCreateAccounts(user),
        full: live >= maxOrgs,
        limit: maxOrgs,
        owns_max: ownLimit !== null && owned >= ownLimit,
        limits: { accounts_per_person: ownLimit, seats: LIMITS.membersPerOrg, dockets: LIMITS.workspacesPerOrg, documents_per_docket: LIMITS.documentsPerWorkspace, ai_tier: AI_ALLOWANCE.tier },
        invites: named,
        ai_cap_usd: AI_ALLOWANCE.monthlyUsd,
      },
    }
  },

  'setup.get': async (call) => {
    const acct = await settingUp(call)
    const { router, origin } = runtime()
    const [spaces, everyone, names, roles] = await Promise.all([
      router.withTenant(acct.org.id, listSpaces),
      router.withPlatform(async (tx) => (await listGrants(tx, acct.org.id, { place: spacePlace(GENERAL_SPACE_ID) })).find((grant) => grant.who.kind === 'everyone') ?? null),
      placeNames(acct.org.id),
      rolesFor(acct.org.id),
    ])
    const role = everyone?.role.id
    return {
      body: {
        everyone: (EVERYONE.find((value) => value === role) ?? (everyone ? 'reader' : 'none')) as Everyone,
        spaces: spaces.map((space) => ({ slug: space.slug, name: space.name, general: space.general })),
        more_spaces: MORE_SPACES,
        mcp_endpoint: accountMcpUrl(origin, acct.org.slug),
        roles: roles.map((each) => ({ id: each.id, name: each.name })),
        places: placesToGive(acct, names),
        dockets: [...names.dockets.entries()].map(([id, docket]) => ({ id, slug: docket.slug, name: docket.name })),
        invite_rows: INVITE_ROWS,
      },
    }
  },

  /** Step 3: more spaces first (a name that cannot be one changes nothing), then what everyone gets on General. */
  'setup.spaces': async (call) => {
    const acct = await settingUp(call)
    const everyone = call.body.everyone as Everyone
    const names = ((call.body.spaces as string[] | undefined) ?? []).map((name) => name.trim()).filter(Boolean).slice(0, MORE_SPACES)
    const { router } = runtime()
    let made: { slug: string; name: string }[]
    try {
      made = await router.withTenant(acct.org.id, async (tx) => {
        const seen = new Set<string>()
        for (const name of names) {
          const slug = slugFor(name)
          if (seen.has(slug)) throw new WorkspaceError('invalid', `Two spaces would be at /s/${slug}: name them apart.`)
          seen.add(slug)
          const problem = await newSpaceProblem(tx, { name, slug })
          if (problem) throw new WorkspaceError('invalid', `${name}: ${problem}`)
        }
        const out: { slug: string; name: string }[] = []
        for (const name of names) {
          const space = await insertSpace(tx, { name, slug: slugFor(name), createdBy: call.caller.actor })
          await audit(tx, event(call, 'space.create', [`space:${space.id}`], { slug: space.slug, name, onboarding: true }))
          out.push({ slug: space.slug, name: space.name })
        }
        return out
      })
    } catch (caught) {
      if (caught instanceof WorkspaceError) throw new ApiFailure('invalid_request', caught.message)
      throw caught
    }
    // What everyone gets on General: the grant there, changed, made or taken away.
    const general = spacePlace(GENERAL_SPACE_ID)
    await router.withPlatform(async (tx) => {
      const existing = (await listGrants(tx, acct.org.id, { place: general })).find((grant) => grant.who.kind === 'everyone') ?? null
      if (everyone === 'none') {
        if (!existing) return
        await removeGrant(tx, { orgId: acct.org.id, grantId: existing.id, actor: acct.principal })
      } else {
        if (existing?.role.id === everyone && existing.add.length === 0 && existing.remove.length === 0) return
        await setGrant(tx, { orgId: acct.org.id, who: { kind: 'everyone' }, place: general, roleId: everyone, actor: acct.principal, actorId: call.caller.user.id })
      }
      await router.enterTenant(tx, acct.org.id)
      const action = everyone === 'none' ? 'access.remove' : existing ? 'access.change' : 'access.grant'
      await audit(tx, event(call, action, ['everyone', `space:${GENERAL_SPACE_ID}`], { place: `space:${GENERAL_SPACE_ID}`, role: everyone, onboarding: true }))
    })
    call.audit.written = true
    return { body: { everyone, spaces: made } }
  },

  /** Step 6: invites, one row each, all or none; each a link, emailed where there is an address. */
  'setup.invites': async (call) => {
    const acct = await settingUp(call)
    const names = await placeNames(acct.org.id)
    const rows = (call.body.rows as { to: string; role: string; place: string }[]).map((row, index) => ({ ...row, to: row.to.trim(), row: index + 1 })).slice(0, INVITE_ROWS)
    const { router } = runtime()
    let made: { invite: IssuedInvite; placeName: string }[]
    try {
      // All or none: a row that cannot be sent is shown, and nothing is sent until every row can be.
      made = await router.withPlatform(async (tx) => {
        const out: { invite: IssuedInvite; placeName: string }[] = []
        for (const row of rows) {
          const place = placeOf(row.place, names)
          if (!place) throw new TenancyError('invalid', `Row ${row.row}: choose where.`)
          const invite = await createInvite(tx, { orgId: acct.org.id, who: row.to, roleId: row.role, place, actorId: call.caller.user.id, actor: acct.principal }).catch((cause: unknown) => {
            if (cause instanceof TenancyError) throw new TenancyError(cause.code, `Row ${row.row} (${row.to}): ${cause.message}`)
            throw cause
          })
          out.push({ invite, placeName: placeLabel(place, names, acct.org.name) })
        }
        await router.enterTenant(tx, acct.org.id)
        for (const { invite } of out) {
          await audit(tx, event(call, 'members.invite', [`invite:${invite.id}`], { who: inviteeOf(invite), role: invite.roleId, place: placeKey(invite.place), guest: false, onboarding: true }))
        }
        return out
      })
    } catch (caught) {
      if (caught instanceof TenancyError) throw new ApiFailure(caught.code === 'forbidden' ? 'forbidden' : 'invalid_request', caught.message)
      throw caught
    }
    call.audit.written = true
    const invited = []
    for (const { invite, placeName } of made) {
      const sent = await sendInvite(invite, { accountName: acct.org.name, placeName, invitedBy: call.caller.user.login, requestId: call.meta.requestId })
      invited.push({ to: inviteeOf(invite), gives: inviteGives(invite, placeName), link: sent.link, emailed: sent.emailed, emailed_to: sent.emailedTo, note: sentNote(invite, sent) })
    }
    return { status: 201, body: { invited } }
  },
}
