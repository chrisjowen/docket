// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The limits every account is held to (§12): the defaults, unless the
 * operator sets other ones by environment (`configureLimits`), such as the
 * free limits, or the platform operator sets an account's own seats and
 * dockets in the operator console. A limit only ever refuses something new:
 * an account already past one keeps everything it has.
 */
export interface Limits {
  /** Accounts on the platform, while costs are watched (`DOCKET_BETA_ORG_LIMIT`). */
  orgs: number
  /** Accounts one person may own, or null for no limit; platform admins are exempt (`DOCKET_ACCOUNTS_PER_PERSON`). */
  accountsPerPerson: number | null
  /** Seats per account: people, service accounts and open invites (`DOCKET_ACCOUNT_SEATS`). */
  membersPerOrg: number
  /** Dockets per account (`DOCKET_ACCOUNT_DOCKETS`). */
  workspacesPerOrg: number
  /** Documents per docket (`DOCKET_DOCUMENTS_PER_DOCKET`). */
  documentsPerWorkspace: number
  /** One canonical document's raw text, in UTF-8 bytes. */
  documentBytes: number
  /** Refused MCP credentials per minute per client address, before any lookup is made. */
  refusedMcpAuthPerMinute: number
}

/** What every account gets unless the operator says otherwise, on a server whose sign-up is invite-only. */
export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  orgs: 8,
  accountsPerPerson: null,
  membersPerOrg: 25,
  workspacesPerOrg: 5,
  documentsPerWorkspace: 10_000,
  documentBytes: 64 * 1024,
  refusedMcpAuthPerMinute: 30,
})

/** Where anyone may sign up (`DOCKET_SIGNUP=open`), the defaults hold 200 accounts, one to each person. */
export const OPEN_SIGNUP_LIMITS: Readonly<Pick<Limits, 'orgs' | 'accountsPerPerson'>> = Object.freeze({ orgs: 200, accountsPerPerson: 1 })

/** The limits in force: the defaults, or what `configureLimits` set. Read them when they apply, not once at load. */
export const LIMITS: Readonly<Limits> = { ...DEFAULT_LIMITS }

/** The variables that set each configurable limit. */
const LIMIT_VARIABLES = {
  orgs: 'DOCKET_BETA_ORG_LIMIT',
  accountsPerPerson: 'DOCKET_ACCOUNTS_PER_PERSON',
  membersPerOrg: 'DOCKET_ACCOUNT_SEATS',
  workspacesPerOrg: 'DOCKET_ACCOUNT_DOCKETS',
  documentsPerWorkspace: 'DOCKET_DOCUMENTS_PER_DOCKET',
} as const satisfies Partial<Record<keyof Limits, string>>

/**
 * Sets the limits from the environment: each variable a whole number of 1 or
 * more, unset or empty for the default (`OPEN_SIGNUP_LIMITS` when
 * `DOCKET_SIGNUP=open`). The free limits are `DOCKET_ACCOUNT_SEATS=3`,
 * `DOCKET_ACCOUNT_DOCKETS=1` and `DOCKET_DOCUMENTS_PER_DOCKET=1000`. A
 * malformed value is an error, so the server and the worker do not start on it.
 */
export function configureLimits(env: Record<string, string | undefined>): Readonly<Limits> {
  const next: Limits = { ...DEFAULT_LIMITS, ...(env.DOCKET_SIGNUP?.trim() === 'open' ? OPEN_SIGNUP_LIMITS : {}) }
  for (const [limit, name] of Object.entries(LIMIT_VARIABLES) as [keyof typeof LIMIT_VARIABLES, string][]) {
    const raw = env[name]?.trim()
    if (!raw) continue
    const value = Number(raw)
    if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number of 1 or more, not ${JSON.stringify(raw)}`)
    next[limit] = value
  }
  Object.assign(LIMITS as Limits, next)
  return LIMITS
}

/** "1 docket", "1,000 documents". */
const howMany = (limit: number, one: string) => `${limit.toLocaleString('en-US')} ${limit === 1 ? one : `${one}s`}`

/** What someone who hits a limit reads: which limit, and what makes room. */
export const LIMIT_MESSAGES = {
  owned: (limit: number) =>
    `Each person may own ${howMany(limit, 'account')} here, and you already own ${limit === 1 ? 'one' : 'that many'}. Delete one first, or ask someone to invite you to theirs instead.`,
  dockets: (limit: number) => `This account is at its limit of ${howMany(limit, 'docket')}. Delete one to make room for another.`,
  documents: (limit: number) => `This docket is at its limit of ${howMany(limit, 'document')}. Retire some to make room for more.`,
} as const

/** Invites expire after 7 days and work once (§8.1). */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** An org still provisioning after this long is abandoned and reaped on the next org creation. */
export const PROVISIONING_TIMEOUT_MS = 15 * 60 * 1000
