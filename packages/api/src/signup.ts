import { z } from 'zod'

import { SESSION, acct, op } from './define.js'

/**
 * Signing up (tenancy v2 §6), for the web UI's wizard: step 1 and 2 read
 * what the person may do (`signup.overview`) and either accept an open
 * invite (`me.invites.accept`) or create an account (`accounts.create`);
 * steps 3 to 6 set the new account up - what everyone gets on General and
 * more spaces, the first docket (New docket), connecting a client, and
 * inviting people - for an admin of the whole account, in their own
 * browser session. Each change is all or none, as the wizard's pages were.
 */

const timestamp = z.iso.datetime({ offset: true })
const EVERYONE = z.enum(['reader', 'writer', 'none'])
const ADMIN = { capability: 'access', on: 'account', text: 'An admin of the whole account, setting it up' } as const

export const SignupOverview = z.object({
  /** May create an account: everyone while sign-up is open; on an invite-only server, only the people on its list. */
  allowlisted: z.boolean(),
  /** Whether the platform holds as many accounts as it may. */
  full: z.boolean(),
  limit: z.number().int(),
  /** Whether you already own as many accounts as one person may: then you cannot create another. */
  owns_max: z.boolean(),
  /** What a new account may hold and spend: the server's limits, such as the free ones where its operator set them. */
  limits: z.object({
    /** Accounts one person may own; null for a platform admin, who is given no limit. */
    accounts_per_person: z.number().int().nullable(),
    seats: z.number().int(),
    dockets: z.number().int(),
    documents_per_docket: z.number().int(),
    /** `free`: the cheap model only, and no enrichment, consolidation or cognee; `full`: every model, and those may be turned on. */
    ai_tier: z.enum(['free', 'full']),
  }),
  /** Open invites: accepting one skips ahead, into its account. */
  invites: z.array(z.object({ id: z.string(), account_name: z.string(), gives: z.string(), invited_by: z.string(), expires_at: timestamp })),
  /** The monthly AI cap a new account starts with, in US dollars. */
  ai_cap_usd: z.number(),
})

/** The account being set up, as steps 3, 5 and 6 show it. */
export const SetupView = z.object({
  /** What everyone in the account gets on General. */
  everyone: EVERYONE,
  spaces: z.array(z.object({ slug: z.string(), name: z.string(), general: z.boolean() })),
  /** How many more spaces step 3 names at once. */
  more_spaces: z.number().int(),
  /** The account's MCP address: one for every docket, which a client signs in to. */
  mcp_endpoint: z.string(),
  roles: z.array(z.object({ id: z.string(), name: z.string() })),
  /** The places step 6 may invite to, as the invite forms offer them. */
  places: z.array(z.object({ key: z.string(), label: z.string() }).loose()),
  dockets: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string() })),
  /** How many people step 6 invites at once. */
  invite_rows: z.number().int(),
})

const Invited = z.object({ to: z.string(), gives: z.string(), link: z.string(), emailed: z.boolean(), emailed_to: z.string().nullable(), note: z.string() })

export const SIGNUP_OPERATIONS = [
  op({
    id: 'signup.overview',
    method: 'GET',
    path: '/api/v1/signup',
    tag: 'Accounts',
    summary: 'Signing up, steps 1 and 2: whether you may create an account, whether the platform has room, and the open invites that would skip you ahead.',
    auth: SESSION,
    needs: { capability: 'signed-in', text: 'Your own browser session' },
    response: SignupOverview,
    status: 200,
  }),
  op({
    id: 'setup.get',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/setup',
    tag: 'Accounts',
    summary: 'The account being set up (steps 3, 5 and 6): what everyone gets on General, its spaces, its MCP address, and the roles and places to invite to.',
    auth: SESSION,
    params: acct,
    needs: ADMIN,
    response: SetupView,
    status: 200,
  }),
  op({
    id: 'setup.spaces',
    method: 'PUT',
    path: '/api/v1/accounts/{acct}/setup/spaces',
    tag: 'Accounts',
    summary: 'Step 3: what everyone in the account gets on General, and more spaces by name - all or none: a name that cannot be a space changes nothing.',
    auth: SESSION,
    params: acct,
    body: z.object({ everyone: EVERYONE, spaces: z.array(z.string().max(80)).max(20).optional() }),
    needs: ADMIN,
    response: z.object({ everyone: EVERYONE, spaces: z.array(z.object({ slug: z.string(), name: z.string() })) }),
    status: 200,
  }),
  op({
    id: 'setup.invites',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/setup/invites',
    tag: 'Accounts',
    summary: 'Step 6: invites people, one row each - a GitHub login or an email, a role and a place - all or none; each a link that works once, emailed where there is an address.',
    auth: SESSION,
    params: acct,
    body: z.object({ rows: z.array(z.object({ to: z.string().min(1).max(320), role: z.string().min(1).max(80), place: z.string().min(1).max(120) })).min(1).max(20) }),
    needs: ADMIN,
    response: z.object({ invited: z.array(Invited) }),
    status: 201,
  }),
] as const
