import { z } from 'zod'

import { acct, op } from './define.js'

/**
 * The account's own pages - its users, settings, roles, system accounts,
 * templates and audit log - beside the resource operations in
 * operations.ts: what each page reads in one call, with the checks the page
 * makes. A page view answers in the page's own shape (its fields camelCase,
 * as the page's components read them); the resources it shows are changed
 * through the resource operations (invites, grants, members...).
 */

const timestamp = z.iso.datetime({ offset: true })
/** Described by the view that draws it, not here. */
const loose = z.record(z.string(), z.unknown())

/**
 * Users, as its page shows them (`members.overview`): the people of the
 * account, each with their role on the whole account and every grant they
 * hold (as `grants.list` describes a grant, in the page's words); grants to
 * everyone; for whoever manages access somewhere, the places they may invite
 * to and the invites they may manage; emails only for whoever manages access
 * on the whole account; the seats used.
 */
export const MembersOverview = z.object({
  me: z.string().nullable(),
  manage: z.boolean(),
  manageAccount: z.boolean(),
  isOwner: z.boolean(),
  limit: z.number().int(),
  seats: z.number().int(),
  systemAccounts: z.number().int(),
  roles: z.array(loose),
  invitePlaces: z.array(z.object({ key: z.string(), label: z.string() })),
  everyone: z.array(loose),
  people: z.array(
    z
      .object({
        id: z.string(),
        login: z.string(),
        name: z.string().nullable(),
        email: z.string().nullable(),
        owner: z.boolean(),
        guest: z.boolean(),
        role: z.string(),
        accountRole: z.string().nullable(),
        grants: z.array(loose),
        joinedAt: timestamp.nullable(),
        lastSeenAt: timestamp.nullable(),
      })
      .loose(),
  ),
  invites: z.array(loose),
  accountPlace: z.string(),
})

export const ACCOUNT_OPERATIONS = [
  op({
    id: 'members.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/members/overview',
    tag: 'Users',
    summary: 'The Users page: the people of the account with their grants, the invites you may manage, and where you may invite to.',
    params: acct,
    needs: { capability: 'member', on: 'account', text: 'A member who is not a guest; invites and emails where you manage access' },
    response: MembersOverview,
    status: 200,
  }),
] as const
