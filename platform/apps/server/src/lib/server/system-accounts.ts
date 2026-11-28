// SPDX-License-Identifier: AGPL-3.0-only
import { DEFAULT_SYSTEM_TOKEN_DAYS, MAX_SYSTEM_TOKEN_DAYS, listApiTokens } from '@docket/platform-auth'
import {
  ACCOUNT,
  TenancyError,
  accessOf,
  capsAt,
  docketPlace,
  listGrants,
  listSystemAccounts,
  spacePlace,
  tokenNotices,
  type Tx,
} from '@docket/platform-tenancy'
import { error, fail, type ActionFailure, type RequestEvent } from '@sveltejs/kit'

import { grantView, placeNames, placesToGive, rolesFor } from './grants'
import { orgAccess, recordAudit, requireUser, type OrgAccess } from './request'
import { getRuntime } from './runtime'
import { accountDockets, tokenView, type DocketRef } from './tokens'

/**
 * Settings › System accounts (tenancy v2 §3.3): the one place to create a
 * system account, give it access, and issue and revoke its tokens. Anyone who
 * manages system accounts somewhere does it here, for the places they manage.
 */

/** Whether the member manages system accounts (or access) anywhere: who reaches Settings › System accounts at all. */
export function mayManageSystemAccounts(access: OrgAccess): boolean {
  return access.owner || access.canAnywhere('system') || access.canAnywhere('access')
}

/**
 * Whether the member may see or change one system account: they manage
 * system accounts (or access) on a place its grants reach; one that reaches
 * nothing yet only to those who manage system accounts on the whole account,
 * or own it.
 */
export function mayChangeAccount(access: OrgAccess, grants: readonly { place: { key: string } }[]): boolean {
  if (access.owner) return true
  const manages = (key: string) => {
    const caps = access.capsAt(key === 'account' ? ACCOUNT : key.startsWith('space:') ? spacePlace(key.slice(6)) : docketPlace(key.slice(7)))
    return caps.has('system') || caps.has('access')
  }
  return grants.length ? grants.some((grant) => manages(grant.place.key)) : access.can('system') || access.can('access')
}

/** What a system account may do, in a line: each of its grants as a role on a place. */
export function accessSummary(grants: readonly { label: string; place: { label: string } }[]): string {
  return grants.length ? grants.map((grant) => `${grant.label} on ${grant.place.label}`).join('; ') : 'Nothing yet: give it access below'
}

/** One change to a system account, audited in the org's own log in the same transaction (§10). */
export async function manage<T extends { flash: string }>(
  event: RequestEvent,
  change: (
    tx: Tx,
    scope: { access: OrgAccess; userId: string; form: FormData },
  ) => Promise<T & { action: string; target: string[]; args?: unknown }>,
  refusals: (cause: unknown) => ActionFailure<{ problem: string }> | null = () => null,
): Promise<ActionFailure<{ problem: string }> | Omit<T, 'action' | 'target' | 'args'>> {
  const user = requireUser(event)
  const access = await orgAccess(event)
  if (!mayManageSystemAccounts(access)) return fail(403, { problem: 'You do not manage system accounts.' })
  const form = await event.request.formData()
  const { router } = getRuntime()
  try {
    return await router.withPlatform(async (tx) => {
      const result = await change(tx, { access, userId: user.id, form })
      await router.enterTenant(tx, access.org.id)
      await recordAudit(tx, event, { action: result.action, orgId: access.org.id, target: result.target, args: result.args })
      const shown: Partial<typeof result> = { ...result }
      delete shown.action
      delete shown.target
      delete shown.args
      return shown as Omit<T, 'action' | 'target' | 'args'>
    })
  } catch (cause) {
    if (cause instanceof TenancyError) return fail(cause.code === 'forbidden' ? 403 : cause.code === 'not-found' ? 404 : 400, { problem: cause.message })
    const refused = refusals(cause)
    if (refused) return refused
    throw cause
  }
}

const iso = (date: Date | null) => (date ? date.toISOString() : null)

/**
 * Settings › System accounts (`system-accounts.overview`): the system accounts that reach where the caller manages
 * system accounts or access, the roles and places to give a new one, and the owners' token notices.
 */
export async function systemAccountsOverview(access: OrgAccess) {
  if (!mayManageSystemAccounts(access)) error(403, 'You do not have access to that.')
  const names = await placeNames(access.org.id)
  const { accounts, notices, grants } = await getRuntime().router.withPlatform(async (tx) => ({
    accounts: await listSystemAccounts(tx, access.org.id),
    notices: await tokenNotices(tx, access.org.id),
    grants: await listGrants(tx, access.org.id),
  }))
  const grantsOf = (id: string) =>
    grants.filter((grant) => grant.who.kind === 'user' && grant.who.id === id).map((grant) => grantView(grant, access.principal, names, access.org.name))
  const visible = accounts.map((account) => ({ account, views: grantsOf(account.id) })).filter(({ views }) => mayChangeAccount(access, views))
  const visibleIds = new Set(visible.map(({ account }) => account.id))
  return {
    roles: await rolesFor(access.org.id),
    places: placesToGive(access, names, 'service'),
    accounts: visible.map(({ account, views }) => ({
      id: account.id,
      name: account.name,
      description: account.description,
      access: accessSummary(views),
      managed: account.managed,
      createdAt: iso(account.createdAt),
      createdBy: account.createdByLogin,
      liveTokens: account.liveTokens,
      lastUsedAt: iso(account.lastUsedAt),
      nextExpiry: iso(account.nextExpiry),
    })),
    notices: notices.filter((notice) => visibleIds.has(notice.accountId)).map((notice) => ({ ...notice, expiresAt: notice.expiresAt.toISOString() })),
  }
}

/**
 * One system account (tenancy v2 §3.3; `system-accounts.detail`): what it may do across the account, its tokens with
 * their names, reach and expiry, the dockets a new token may name, and whether the caller may change it. A token acts
 * as the system account, narrowed to read-only or some dockets; it lasts at most a year, and the account's owners
 * are told before it expires. The org admin API's own accounts are shown, never changed.
 */
const EXPIRY_CHOICES = [30, DEFAULT_SYSTEM_TOKEN_DAYS, 180, MAX_SYSTEM_TOKEN_DAYS]

async function systemAccount(tx: Tx, orgId: string, id: string) {
  const account = (await listSystemAccounts(tx, orgId)).find((candidate) => candidate.id === id)
  if (!account) error(404, 'No such system account.')
  return account
}

/** The dockets a system account reaches now, by its grants: what its tokens may name. */
async function reachable(tx: Tx, orgId: string, accountId: string, dockets: ReadonlyMap<string, DocketRef>) {
  const access = await accessOf(tx, orgId, accountId)
  return [...dockets.values()].flatMap((docket) => {
    const caps = capsAt(access, docketPlace(docket.id))
    return caps.has('read') ? [{ ...docket, readOnly: !caps.has('write') }] : []
  })
}

export async function systemAccountDetail(access: OrgAccess, userId: string, id: string, created: boolean) {
  if (!mayManageSystemAccounts(access)) error(403, 'You do not have access to that.')
  const { dockets } = await accountDockets(access.org)
  const names = await placeNames(access.org.id)
  const { account, tokens, reach, notices, grants } = await getRuntime().router.withPlatform(async (tx) => ({
    account: await systemAccount(tx, access.org.id, id),
    tokens: await listApiTokens(tx, { orgId: access.org.id, ownerId: id }),
    reach: await reachable(tx, access.org.id, id, dockets),
    notices: (await tokenNotices(tx, access.org.id)).filter((notice) => notice.accountId === id),
    grants: await listGrants(tx, access.org.id, { userId: id }),
  }))
  const views = grants.map((grant) => grantView(grant, access.principal, names, access.org.name))
  if (!mayChangeAccount(access, views)) error(404, 'No such system account.')
  const now = Date.now()
  return {
    created,
    account: {
      id: account.id,
      name: account.name,
      description: account.description,
      access: accessSummary(views),
      managed: account.managed,
      createdAt: iso(account.createdAt),
      createdBy: account.createdByLogin,
    },
    mayChange: !account.managed && mayChangeAccount(access, views),
    grants: account.managed ? views.map((grant) => ({ ...grant, mayChange: false })) : views,
    roles: await rolesFor(access.org.id),
    places: placesToGive(access, names, 'service'),
    reachable: reach,
    expiryChoices: EXPIRY_CHOICES,
    defaultDays: DEFAULT_SYSTEM_TOKEN_DAYS,
    tokens: tokens.map((token) => tokenView(token, userId, dockets, now)),
    notices: notices.map((notice) => ({ ...notice, expiresAt: notice.expiresAt.toISOString() })),
  }
}
