// SPDX-License-Identifier: AGPL-3.0-only
import type { Tx } from './db.js'
import { LIMITS, PROVISIONING_TIMEOUT_MS } from './limits.js'
import { countLiveOrgs, reapStaleOrgs, TenancyError, type Org } from './model.js'
import { slugProblem } from './names.js'

/**
 * Personal accounts (quick start): one account of a person's own, made on
 * their first sign-in with a docket called Me, which the bare MCP address
 * (`/mcp`) reaches after OAuth. It is an ordinary account in every other way,
 * owned by them; `platform.orgs.personal_of` names whose it is. It does not
 * count against the accounts one person may own, so "Set up a team" stays open.
 */

/** The docket a personal account starts with, and the template it starts from. */
export const PERSONAL_DOCKET = { slug: 'me', name: 'Me', template: 'personal-knowledge' } as const

/** A personal account's address before it is made unique: what the person is called, made into a slug. */
export function personalSlugBase(input: { login: string; emails: readonly string[]; handle: boolean }): string {
  // A GitHub (or local) login is a handle already; an identity with none (OIDC: `jo.okta`) is named from its email.
  const raw = input.handle ? input.login : (input.emails[0]?.split('@')[0] ?? input.login.split('.')[0] ?? input.login)
  const slug = raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 34)
    .replace(/-+$/, '')
  return slug.length >= 2 && !slugProblem(slug) ? slug : `${slug || 'my'}-docket`.replace(/^-+/, '')
}

/** `base`, or `base-2`, `base-3`... : the first that no account (deleted ones included) holds and that is no reserved name. */
export async function freeAccountSlug(tx: Tx, base: string): Promise<string> {
  const { rows } = await tx.query<{ slug: string }>("SELECT slug FROM platform.orgs WHERE slug = $1 OR slug LIKE $1 || '-%'", [base])
  const taken = new Set(rows.map((row) => row.slug))
  for (let n = 1; n < 10_000; n += 1) {
    const suffix = n === 1 ? '' : `-${n}`
    const candidate = `${base.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`
    if (!taken.has(candidate) && !slugProblem(candidate)) return candidate
  }
  throw new TenancyError('conflict', 'No free address for your account. Try again.')
}

type PersonalRow = { id: string; slug: string; name: string; status: Org['status'] }

/**
 * A person's personal account: live, or still being made (not yet past the
 * provisioning timeout); null when they have none.
 */
export async function personalAccountOf(tx: Tx, userId: string): Promise<Org | null> {
  const { rows } = await tx.query<PersonalRow>(
    `SELECT id, slug, name, status FROM platform.orgs
      WHERE personal_of = $1 AND status <> 'deleted'
        AND NOT (status = 'provisioning' AND created_at < now() - make_interval(secs => $2))`,
    [userId, PROVISIONING_TIMEOUT_MS / 1000],
  )
  const row = rows[0]
  return row ? { id: row.id, slug: row.slug, name: row.name, status: row.status } : null
}

/**
 * Records a person's personal account and their membership as its owner, at
 * the first free address from `base`; or answers the one they already have.
 * Serialised with every other account made, so the platform's account limit
 * holds and two sign-ins at once make one account.
 */
export async function insertPersonalOrg(
  tx: Tx,
  input: { id: string; base: string; ownerId: string; maxOrgs?: number },
): Promise<{ org: Org; created: boolean }> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('docket-cloud:org-create'))")
  await reapStaleOrgs(tx)
  const existing = await personalAccountOf(tx, input.ownerId)
  if (existing) return { org: existing, created: false }
  const maxOrgs = input.maxOrgs ?? LIMITS.orgs
  if ((await countLiveOrgs(tx)) >= maxOrgs) {
    throw new TenancyError('limit', `Docket isn't taking new accounts right now: it is at its limit of ${maxOrgs.toLocaleString('en-US')} accounts. Please try again later.`)
  }
  const slug = await freeAccountSlug(tx, input.base)
  await tx.query('INSERT INTO platform.orgs (id, slug, name, created_by, personal_of) VALUES ($1, $2, $3, $4, $4)', [input.id, slug, slug, input.ownerId])
  await tx.query('INSERT INTO platform.memberships (org_id, user_id, owner) VALUES ($1, $2, true)', [input.id, input.ownerId])
  return { org: { id: input.id, slug, name: slug, status: 'provisioning' }, created: true }
}
