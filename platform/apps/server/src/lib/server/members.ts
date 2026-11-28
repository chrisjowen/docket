// SPDX-License-Identifier: AGPL-3.0-only
import {
  ACCOUNT,
  GENERAL_SPACE_ID,
  accountLimits,
  grantRoleLabel,
  listGrants,
  listMembers,
  listSystemAccounts,
  mayGrant,
  openInvitesOf,
  spacePlace,
  type Invite,
  type Member,
  type Tx,
} from '@docket/platform-tenancy'
import { error } from '@sveltejs/kit'

import { grantView, placeKey, placeLabel, placeNames, placesToGive, rolesFor } from './grants'
import type { OrgAccess } from './request'
import { getRuntime } from './runtime'

/**
 * How each member reads across the account, in one word or a few: Owner, the
 * role their grant on the whole account gives (with its adjustments), or,
 * with none, the role they hold on General ("Writer on General", where
 * account-wide Writers and Readers went with spaces), or Guest, or "Spaces
 * and dockets" when they hold only grants on single spaces or dockets.
 */
export async function accountRoles(tx: Tx, orgId: string, members: readonly Pick<Member, 'id' | 'owner' | 'guest'>[]): Promise<Map<string, string>> {
  const labels = async (place: typeof ACCOUNT) =>
    new Map((await listGrants(tx, orgId, { place })).flatMap((grant) => (grant.who.kind === 'user' ? [[grant.who.id, grantRoleLabel(grant)] as const] : [])))
  const onAccount = await labels(ACCOUNT)
  const onGeneral = await labels(spacePlace(GENERAL_SPACE_ID))
  const role = (member: Pick<Member, 'id' | 'owner' | 'guest'>) => {
    if (member.owner) return 'Owner'
    const account = onAccount.get(member.id)
    if (account) return account
    const general = onGeneral.get(member.id)
    if (general) return `${general} on General`
    return member.guest ? 'Guest' : 'Spaces and dockets'
  }
  return new Map(members.map((member) => [member.id, role(member)]))
}

/**
 * Users (tenancy v2 §3), as its page shows them (`members.overview`): the
 * people of the account, each with their role on the whole account and every
 * grant they hold; for anyone who manages access somewhere, the places they
 * may invite to and the invites they may manage; emails for whoever manages
 * access on the whole account. A guest sees only what they are given, not
 * this list.
 */
export async function membersOverview(access: OrgAccess, me: string | null) {
  if (access.principal.guest) error(404, 'Not found')
  const managesAnywhere = access.canAnywhere('access')
  const managesAccount = access.can('access')
  const names = await placeNames(access.org.id)
  const { members, invites, grants, roles, managed, limits } = await getRuntime().router.withPlatform(async (tx) => {
    const members = await listMembers(tx, access.org.id)
    return {
      members,
      invites: managesAnywhere ? await openInvitesOf(tx, access.org.id) : [],
      grants: await listGrants(tx, access.org.id),
      roles: await accountRoles(tx, access.org.id, members),
      managed: new Set((await listSystemAccounts(tx, access.org.id)).filter((account) => account.managed).map((account) => account.id)),
      limits: await accountLimits(tx, access.org.id),
    }
  })
  const iso = (date: Date | null) => (date ? date.toISOString() : null)
  const view = (grant: (typeof grants)[number]) => grantView(grant, access.principal, names, access.org.name)
  const roleList = await rolesFor(access.org.id)
  const roleCaps = new Map(roleList.map((role) => [role.id, role.caps]))
  const mayManageInvite = (invite: Invite) =>
    invite.owner ? access.owner : mayGrant(access.principal, invite.place, roleCaps.get(invite.roleId) ?? [], 'human')
  return {
    me,
    manage: managesAnywhere,
    manageAccount: managesAccount,
    isOwner: access.owner,
    limit: limits.maxMembers,
    seats: members.filter((member) => !managed.has(member.id)).length + invites.length,
    systemAccounts: members.filter((member) => member.kind === 'service' && !managed.has(member.id)).length,
    roles: roleList,
    invitePlaces: managesAnywhere ? placesToGive(access, names) : [],
    everyone: grants.filter((grant) => grant.who.kind === 'everyone').map(view),
    people: members
      .filter((member) => member.kind === 'human')
      .map((member) => {
        const own = grants.filter((grant) => grant.who.kind === 'user' && grant.who.id === member.id)
        const onAccount = own.find((grant) => grant.place.kind === 'account')
        return {
          id: member.id,
          login: member.login,
          name: member.name,
          email: managesAccount ? member.email : null,
          owner: member.owner,
          guest: member.guest,
          role: roles.get(member.id) ?? '',
          accountRole: onAccount?.role.id ?? null,
          accountGrant: onAccount ? view(onAccount) : null,
          grants: own.map(view),
          joinedAt: iso(member.joinedAt),
          lastSeenAt: iso(member.lastSeenAt),
        }
      }),
    invites: invites.filter(mayManageInvite).map((invite) => ({
      id: invite.id,
      githubLogin: invite.githubLogin,
      email: invite.email,
      role: invite.owner ? 'Owner' : invite.roleName,
      place: placeLabel(invite.place, names, access.org.name),
      guest: invite.guest,
      invitedByLogin: invite.invitedByLogin,
      emailed: invite.emailedAt !== null,
      emailedTo: invite.emailedTo,
      createdAt: iso(invite.createdAt),
      expiresAt: iso(invite.expiresAt),
    })),
    accountPlace: placeKey(ACCOUNT),
  }
}
