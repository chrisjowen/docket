// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes, randomUUID } from 'node:crypto'

import {
  EMAIL_ISSUER,
  TenancyError,
  identityUser,
  normaliseEmail,
  oidcLogin,
  resolveIdentity,
  type ExternalIdentity,
  type Tx,
  type User,
} from '@docket/platform-tenancy'

import { MAX_PASSWORD, hashPassword, verifyPassword } from './password.js'
import { hashSecret, newSecret } from './session.js'
import { revokeUserCredentials } from './tokens/revocation.js'

/**
 * Self-service email and password sign-in (§8.1), where the operator turns it
 * on (`auth.password.selfService`): anyone may sign up with an email, and
 * a link sent to it opens a page where they choose their password; then they
 * sign in with both, and set a new password by another emailed link when they
 * forget it.
 *
 * - A sign-up is only its emailed link until that link is followed, and it
 *   carries no password: whoever reads the mailbox chooses the password, on
 *   the page the link opens, and only then is the account made. Someone who
 *   signs up with another person's email plants nothing, since what they
 *   typed never becomes the account's password.
 * - Choosing the password makes the user, whose identity is the sign-up's own
 *   id under the issuer `email`, never the email; like every other way in it
 *   is never joined to another user whose email matches.
 * - Passwords are stored only as salted scrypt hashes (`hashPassword`); each
 *   link's secret only as its SHA-256. A link is used once and expires: a
 *   confirmation after a day, a password reset after an hour. A newer reset
 *   retires the older; following any link retires every other of its kind.
 * - Setting a new password ends every session the user has, and revokes every
 *   API token they own or made (a system account's included) and every OAuth
 *   grant they approved.
 *
 * Nothing here says whether an email has an account: the caller answers
 * every sign-up and reset request alike, and these functions return what to
 * send rather than sending it.
 */

/** At least this long: chosen by the person, so a little shorter than an operator-set password. */
export const MIN_SELF_SERVICE_PASSWORD = 10
export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000
export const RESET_TTL_MS = 60 * 60 * 1000
const MAX_NAME = 200
const MAX_NEXT = 2000

/** An email sign-in's identity, as the resolver and `mayEnter` take it. */
export type EmailIdentity = Extract<ExternalIdentity, { issuer: string }>

/** A person signed in, or about to be: their user and the identity they came in by. */
export interface EmailEntry {
  user: User
  identity: EmailIdentity
}

/** What a sign-up asks the caller to send. */
export type EmailSignUp =
  /** A new sign-up: email this link's secret to confirm the address. */
  | { kind: 'verify'; email: string; token: string; expiresAt: Date }
  /** The email already has an account: tell its owner, and how to sign in or reset. */
  | { kind: 'registered'; email: string }

/** The address as stored, or a refusal that says what is wrong. */
export function signupEmail(raw: string): string {
  const email = normaliseEmail(raw)
  if (!email) throw new TenancyError('invalid', 'Enter an email address.')
  return email
}

/** Refuses a password too short or too long to keep. */
export function checkNewPassword(password: string): void {
  if (password.length < MIN_SELF_SERVICE_PASSWORD) throw new TenancyError('invalid', `Choose a password of at least ${MIN_SELF_SERVICE_PASSWORD} characters.`)
  if (password.length > MAX_PASSWORD) throw new TenancyError('invalid', `A password is at most ${MAX_PASSWORD} characters.`)
}

const cleanName = (name: string | null | undefined) => name?.trim().slice(0, MAX_NAME) || null
const cleanNext = (next: string | null | undefined) => (next && next.length <= MAX_NEXT ? next : null)

type SigninRow = { id: string; email: string; hash: string | null; user_id: string }

async function signinByEmail(tx: Tx, email: string): Promise<SigninRow | null> {
  const { rows } = await tx.query<SigninRow>('SELECT id, email, hash, user_id FROM platform.email_signins WHERE email = $1', [email])
  return rows[0] ?? null
}

function identityOf(row: { id: string; email: string }, user: Pick<User, 'login' | 'name' | 'avatarUrl'>): EmailIdentity {
  return { provider: 'password', issuer: EMAIL_ISSUER, subject: row.id, login: user.login, name: user.name, avatarUrl: user.avatarUrl, emails: [row.email] }
}

async function lockEmail(tx: Tx, email: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`docket:email-signin:${email}`])
}

/**
 * Starts a sign-up with an email alone: a confirmation link for a new email,
 * whose page asks the mailbox owner for their password. An email that already
 * has an account gets no link and keeps its password: the caller tells its
 * owner instead.
 */
export async function signUpWithEmail(tx: Tx, input: { email: string; next?: string | null; now?: Date }): Promise<EmailSignUp> {
  const email = signupEmail(input.email)
  const now = input.now ?? new Date()
  await lockEmail(tx, email)
  if (await signinByEmail(tx, email)) return { kind: 'registered', email }
  const token = newSecret()
  const expiresAt = new Date(now.getTime() + VERIFY_TTL_MS)
  await tx.query(
    `INSERT INTO platform.email_tokens (hash, purpose, email, next, created_at, expires_at) VALUES ($1, 'verify', $2, $3, $4, $5)`,
    [hashSecret(token), email, cleanNext(input.next), now, expiresAt],
  )
  return { kind: 'verify', email, token, expiresAt }
}

type TokenRow = { email: string; next: string | null }

/** Uses a link once: the row it names, if it is of this kind, unused and unexpired; null otherwise. */
async function consume(tx: Tx, purpose: 'verify' | 'reset', token: string, now: Date): Promise<TokenRow | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null
  const { rows } = await tx.query<TokenRow>(
    `UPDATE platform.email_tokens SET used_at = $3
      WHERE hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > $3
      RETURNING email, next`,
    [hashSecret(token), purpose, now],
  )
  return rows[0] ?? null
}

/** Retires every unused link of a kind for an email. */
async function retire(tx: Tx, purpose: 'verify' | 'reset', email: string, now: Date): Promise<void> {
  await tx.query('UPDATE platform.email_tokens SET used_at = $3 WHERE email = $1 AND purpose = $2 AND used_at IS NULL', [email, purpose, now])
}

/**
 * Follows a confirmation link with the password its reader chose there: the
 * email is confirmed, and its account made with that password (and the name
 * they gave, if any). Null for a link that is unknown, used, expired, or for
 * an email that has an account by now.
 */
export async function verifyEmail(
  tx: Tx,
  input: { token: string; password: string; name?: string | null; now?: Date },
): Promise<(EmailEntry & { next: string | null }) | null> {
  checkNewPassword(input.password)
  const now = input.now ?? new Date()
  const row = await consume(tx, 'verify', input.token, now)
  if (!row) return null
  const hash = await hashPassword(input.password)
  await lockEmail(tx, row.email)
  if (await signinByEmail(tx, row.email)) return null
  const id = randomUUID()
  const identity: EmailIdentity = {
    provider: 'password',
    issuer: EMAIL_ISSUER,
    subject: id,
    login: oidcLogin('email', { username: null, email: row.email }),
    name: cleanName(input.name),
    avatarUrl: null,
    emails: [row.email],
  }
  const user = await resolveIdentity(tx, identity)
  await tx.query(
    `INSERT INTO platform.email_signins (id, email, hash, user_id, verified_at, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5, $5)`,
    [id, row.email, hash, user.id, now],
  )
  await retire(tx, 'verify', row.email, now)
  return { user, identity: identityOf({ id, email: row.email }, user), next: row.next }
}

/** A hash no password matches, checked when the email is unknown so a miss takes as long as a wrong password. */
let decoy: Promise<string> | undefined

/** The person an email and password sign in as, or null: an unknown email, an unconfirmed one, one with no password until it is reset and a wrong password look the same, and take as long. */
export async function emailSignIn(tx: Tx, input: { email: string; password: string; now?: Date }): Promise<EmailEntry | null> {
  const email = normaliseEmail(input.email)
  const row = email ? await signinByEmail(tx, email) : null
  if (!row?.hash) {
    await verifyPassword(input.password, await (decoy ??= hashPassword(randomBytes(16).toString('hex'))))
    return null
  }
  if (!(await verifyPassword(input.password, row.hash))) return null
  const user = await identityUser(tx, { provider: 'password', issuer: EMAIL_ISSUER, subject: row.id })
  if (!user) return null
  const now = input.now ?? new Date()
  await tx.query("UPDATE platform.identities SET last_seen_at = $3 WHERE provider = 'password' AND issuer = $1 AND subject = $2", [EMAIL_ISSUER, row.id, now])
  await tx.query('UPDATE platform.users SET last_seen_at = $2 WHERE id = $1', [user.id, now])
  return { user, identity: identityOf(row, user) }
}

/**
 * A password-reset link for an email with an account, retiring any older
 * one; null when the email has none (the caller answers alike either way).
 */
export async function requestPasswordReset(tx: Tx, input: { email: string; next?: string | null; now?: Date }): Promise<{ email: string; token: string; expiresAt: Date } | null> {
  const email = normaliseEmail(input.email)
  if (!email) return null
  const now = input.now ?? new Date()
  await lockEmail(tx, email)
  if (!(await signinByEmail(tx, email))) return null
  await retire(tx, 'reset', email, now)
  const token = newSecret()
  const expiresAt = new Date(now.getTime() + RESET_TTL_MS)
  await tx.query(
    `INSERT INTO platform.email_tokens (hash, purpose, email, next, created_at, expires_at) VALUES ($1, 'reset', $2, $3, $4, $5)`,
    [hashSecret(token), email, cleanNext(input.next), now, expiresAt],
  )
  return { email, token, expiresAt }
}

/**
 * Follows a reset link: the new password replaces the old, every session the
 * user had ends, and every API token they own or made (a system account's
 * included) and OAuth grant they approved is revoked, so nothing a former holder of the password made outlives it.
 * Null for a link that is unknown, used or expired.
 */
export async function resetPassword(tx: Tx, input: { token: string; password: string; now?: Date }): Promise<(EmailEntry & { next: string | null }) | null> {
  checkNewPassword(input.password)
  const now = input.now ?? new Date()
  const row = await consume(tx, 'reset', input.token, now)
  if (!row) return null
  const signin = await signinByEmail(tx, row.email)
  if (!signin) return null
  await tx.query('UPDATE platform.email_signins SET hash = $2, updated_at = $3 WHERE id = $1', [signin.id, await hashPassword(input.password), now])
  await tx.query('UPDATE platform.sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL', [signin.user_id, now])
  await revokeUserCredentials(tx, { userId: signin.user_id, by: signin.user_id, now })
  await retire(tx, 'reset', row.email, now)
  const user = await identityUser(tx, { provider: 'password', issuer: EMAIL_ISSUER, subject: signin.id })
  if (!user) return null
  return { user, identity: identityOf(signin, user), next: row.next }
}

/** Deletes links that expired more than a day ago, used or not: housekeeping, run with the other jobs. */
export async function pruneEmailTokens(tx: Tx, now: Date = new Date()): Promise<number> {
  const { rowCount } = await tx.query("DELETE FROM platform.email_tokens WHERE expires_at < $1::timestamptz - interval '1 day'", [now])
  return rowCount ?? 0
}
