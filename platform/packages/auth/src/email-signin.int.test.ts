// SPDX-License-Identifier: AGPL-3.0-only
import { EMAIL_ISSUER, TenancyError, identitiesOf, mayEnter, tenantRouter, type TenantRouter } from '@docket/platform-tenancy'
import { TEST_PG_URL, createTestDatabase, type TestDatabase } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { RESET_TTL_MS, VERIFY_TTL_MS, emailSignIn, pruneEmailTokens, requestPasswordReset, resetPassword, signUpWithEmail, verifyEmail } from './email-signin.js'
import { createSession, hashSecret, readSession } from './session.js'
import { issueApiToken } from './tokens/api-token.js'

describe.skipIf(!TEST_PG_URL)('self-service email sign-in', () => {
  let db: TestDatabase
  let router: TenantRouter
  let count = 0
  const email = () => `person${++count}@example.com`

  beforeAll(async () => {
    db = await createTestDatabase()
    router = tenantRouter(db.app)
  })
  afterAll(() => db?.drop())

  const signUp = (address: string, extra: { next?: string; now?: Date } = {}) => router.withPlatform((tx) => signUpWithEmail(tx, { email: address, ...extra }))
  const verify = (token: string, password = 'correct horse battery', extra: { name?: string; now?: Date } = {}) =>
    router.withPlatform((tx) => verifyEmail(tx, { token, password, ...extra }))
  const signIn = (address: string, password: string) => router.withPlatform((tx) => emailSignIn(tx, { email: address, password }))
  /** A confirmed account for a new email, with this password. */
  const account = async (address: string, password = 'correct horse battery') => {
    const started = await signUp(address)
    if (started.kind !== 'verify') throw new Error('no link')
    const entered = await verify(started.token, password)
    if (!entered) throw new Error('not confirmed')
    return entered
  }

  it('signs up with an email alone, takes the password on the link, and then signs in with it', async () => {
    const address = email()
    const started = await signUp(address.toUpperCase(), { next: '/invite/x' })
    expect(started).toMatchObject({ kind: 'verify', email: address })
    if (started.kind !== 'verify') throw new Error('no link')
    // Not before the link is followed with a password.
    expect(await signIn(address, 'correct horse battery')).toBeNull()

    const entered = await verify(started.token, 'correct horse battery', { name: 'Ada Lovelace' })
    expect(entered?.next).toBe('/invite/x')
    expect(entered?.user).toMatchObject({ name: 'Ada Lovelace', email: address, emails: [address] })
    expect(entered?.user.login).toMatch(/^person\d+\.email$/)
    expect(entered?.identity).toMatchObject({ provider: 'password', issuer: EMAIL_ISSUER, emails: [address] })
    // The identity is the sign-up's own id, never the email.
    expect(entered?.identity.subject).not.toContain('@')
    const identities = await router.withPlatform((tx) => identitiesOf(tx, entered!.user.id))
    expect(identities).toEqual([expect.objectContaining({ provider: 'password', issuer: EMAIL_ISSUER, subject: entered!.identity.subject })])

    expect((await signIn(address, 'correct horse battery'))?.user.id).toBe(entered!.user.id)
    expect((await signIn(` ${address.toUpperCase()} `, 'correct horse battery'))?.user.id).toBe(entered!.user.id)
    expect(await signIn(address, 'wrong horse battery')).toBeNull()
    expect(await signIn('nobody@example.com', 'correct horse battery')).toBeNull()
  })

  it('keeps only hashes: of the password and of each link, and no password at all until the link is followed', async () => {
    const address = email()
    const started = await signUp(address)
    if (started.kind !== 'verify') throw new Error('no link')
    const { rows: tokens } = await db.superuser.query('SELECT * FROM platform.email_tokens WHERE email = $1', [address])
    expect(tokens[0].hash).toBe(hashSecret(started.token))
    expect(Object.keys(tokens[0])).not.toContain('password_hash')
    await verify(started.token, 'a secret password')
    const { rows } = await db.superuser.query('SELECT * FROM platform.email_signins WHERE email = $1', [address])
    expect(rows[0].hash).toMatch(/^scrypt\$131072\$8\$1\$/)
    const everything = JSON.stringify([...rows, ...(await db.superuser.query('SELECT * FROM platform.email_tokens')).rows])
    expect(everything).not.toContain('a secret password')
    expect(everything).not.toContain(started.token)
  })

  it('uses a link once, and not after it expires', async () => {
    const address = email()
    const now = new Date('2026-11-29T10:00:00Z')
    const first = await signUp(address, { now })
    if (first.kind !== 'verify') throw new Error('no link')
    expect(await verify(first.token, 'correct horse battery', { now: new Date(now.getTime() + VERIFY_TTL_MS + 1000) })).toBeNull()
    // Expired is spent: a fresh sign-up sends a new link, which works once.
    const second = await signUp(address)
    if (second.kind !== 'verify') throw new Error('no link')
    expect(await verify(second.token)).not.toBeNull()
    expect(await verify(second.token)).toBeNull()
    expect(await verify('not-a-token')).toBeNull()
    expect(await verify('A'.repeat(43))).toBeNull()
  })

  it('never gives an attacker who signed up with the victim’s email a password that works, once the victim follows the link', async () => {
    const victim = email()
    // The attacker can type the victim's email, and the sign-up form takes nothing else they could plant.
    const attacker = await signUp(victim, { next: '/invite/attacker' })
    if (attacker.kind !== 'verify') throw new Error('no link')
    // The link goes to the victim's mailbox; the victim follows it and chooses their own password.
    const entered = await verify(attacker.token, 'the victim chose this')
    expect(entered).not.toBeNull()
    expect(await signIn(victim, 'the victim chose this')).not.toBeNull()
    // Whatever the attacker would have chosen is nobody's password; the email now has an account, so signing it up again sends no link.
    for (const guess of ['correct horse battery', 'mallory chose this', '']) expect(await signIn(victim, guess)).toBeNull()
    expect(await signUp(victim)).toEqual({ kind: 'registered', email: victim })
    const { rows } = await db.superuser.query('SELECT count(*)::int AS n FROM platform.email_tokens WHERE email = $1 AND used_at IS NULL', [victim])
    expect(rows[0].n).toBe(0)
  })

  it('makes no account for a link opened but never given a password, and refuses a short one without spending the link', async () => {
    const address = email()
    const started = await signUp(address)
    if (started.kind !== 'verify') throw new Error('no link')
    await expect(verify(started.token, 'short')).rejects.toThrow(/at least 10 characters/)
    expect((await db.superuser.query('SELECT 1 FROM platform.email_signins WHERE email = $1', [address])).rowCount).toBe(0)
    expect(await verify(started.token, 'long enough now')).not.toBeNull()
  })

  it('confirming one link retires the others', async () => {
    const address = email()
    const first = await signUp(address)
    const second = await signUp(address)
    if (first.kind !== 'verify' || second.kind !== 'verify') throw new Error('no link')
    expect(await verify(second.token, 'the owner chose this')).not.toBeNull()
    expect(await verify(first.token, 'another one chosen')).toBeNull()
    expect(await signIn(address, 'another one chosen')).toBeNull()
    expect(await signIn(address, 'the owner chose this')).not.toBeNull()
  })

  it('tells the owner of an email that has an account instead of sending a link, and keeps their password', async () => {
    const address = email()
    await account(address)
    expect(await signUp(address)).toEqual({ kind: 'registered', email: address })
    expect(await signIn(address, 'correct horse battery')).not.toBeNull()
  })

  it('refuses an address that is not one', async () => {
    await expect(signUp('not-an-email')).rejects.toBeInstanceOf(TenancyError)
  })

  it('resets a password by its link, once, ending every session', async () => {
    const address = email()
    const entered = await account(address)
    const session = await router.withPlatform((tx) => createSession(tx, { userId: entered.user.id, ip: null, userAgent: null }))

    expect(await router.withPlatform((tx) => requestPasswordReset(tx, { email: 'nobody@example.com' }))).toBeNull()
    const older = await router.withPlatform((tx) => requestPasswordReset(tx, { email: address }))
    const reset = await router.withPlatform((tx) => requestPasswordReset(tx, { email: address.toUpperCase(), next: '/a/x' }))
    expect(reset?.email).toBe(address)
    // The newer link retires the older.
    await expect(router.withPlatform((tx) => resetPassword(tx, { token: older!.token, password: 'an older new password' }))).resolves.toBeNull()
    await expect(router.withPlatform((tx) => resetPassword(tx, { token: reset!.token, password: 'short' }))).rejects.toThrow(/at least/)

    const done = await router.withPlatform((tx) => resetPassword(tx, { token: reset!.token, password: 'a brand new password' }))
    expect(done).toMatchObject({ next: '/a/x', user: { id: entered.user.id } })
    expect(await router.withPlatform((tx) => readSession(tx, session.id))).toBeNull()
    expect(await signIn(address, 'correct horse battery')).toBeNull()
    expect(await signIn(address, 'a brand new password')).not.toBeNull()
    expect(await router.withPlatform((tx) => resetPassword(tx, { token: reset!.token, password: 'yet another password' }))).toBeNull()
  })

  it('revokes the API tokens and OAuth grants of the account whose password is reset, and nobody else’s', async () => {
    const address = email()
    const entered = await account(address)
    const userId = entered.user.id
    const other = (await account(email())).user.id
    const org = `resetorg${count}`
    await db.superuser.query("INSERT INTO platform.orgs (id, slug, name, status, created_by) VALUES ($1, $1, 'Reset', 'active', $2)", [org, userId])
    await db.superuser.query("INSERT INTO platform.users (id, kind, login, service_org_id, created_by) VALUES ($1, 'service', $1, $2, $3)", [`${org}-bot`, org, userId])
    await db.superuser.query('INSERT INTO platform.memberships (org_id, user_id) VALUES ($1, $2), ($1, $3), ($1, $4)', [org, userId, other, `${org}-bot`])
    const issue = (ownerId: string, createdBy = userId) => router.withPlatform((tx) => issueApiToken(tx, { orgId: org, ownerId, createdBy }))
    const own = await issue(userId)
    const theirs = await issue(other, other)
    // A system account's token they made could be the former password holder's, and goes too; one another person made stays.
    const system = await issue(`${org}-bot`)
    const othersSystem = await issue(`${org}-bot`, other)
    /** A named connection, its grant with an access and a refresh token, and the authorization server's session for the user. */
    const grant = async (grantId: string, accountId: string) => {
      await db.superuser.query("INSERT INTO platform.oauth_connections (grant_id, org_id, user_id, client_id, name) VALUES ($1, $2, $3, 'client', 'Claude Code')", [
        grantId,
        org,
        accountId,
      ])
      for (const model of ['Grant', 'AccessToken', 'RefreshToken', 'Session']) {
        await db.superuser.query(
          `INSERT INTO platform.oauth_store (model, id_hash, payload, grant_id, account_id, client_id, expires_at)
           VALUES ($1, $2, '{}', $3, $4, 'client', now() + interval '1 day')`,
          [model, hashSecret(`${grantId}:${model}`), model === 'Session' ? null : grantId, accountId],
        )
      }
    }
    await grant(`grant-${count}-own`, userId)
    await grant(`grant-${count}-theirs`, other)

    const reset = await router.withPlatform((tx) => requestPasswordReset(tx, { email: address }))
    expect(await router.withPlatform((tx) => resetPassword(tx, { token: reset!.token, password: 'a brand new password' }))).not.toBeNull()

    const live = async (id: string) => (await db.superuser.query('SELECT revoked_at FROM platform.api_tokens WHERE id = $1', [id])).rows[0].revoked_at === null
    expect(await live(own.id)).toBe(false)
    expect(await live(theirs.id)).toBe(true)
    expect(await live(system.id)).toBe(false)
    expect(await live(othersSystem.id)).toBe(true)
    const store = await db.superuser.query('SELECT model, account_id FROM platform.oauth_store WHERE account_id IN ($1, $2) ORDER BY model', [userId, other])
    expect(store.rows).toEqual(['AccessToken', 'Grant', 'RefreshToken', 'Session'].map((model) => ({ model, account_id: other })))
    const connections = await db.superuser.query('SELECT user_id FROM platform.oauth_connections WHERE user_id IN ($1, $2)', [userId, other])
    expect(connections.rows).toEqual([{ user_id: other }])
  })

  it('signs nobody in to an account whose password was cleared, as for a wrong one, until a reset sets a new one', async () => {
    const address = email()
    const entered = await account(address, 'planted by someone else')
    // What platform 0026 leaves an email sign-in made before it: no password.
    await db.superuser.query('UPDATE platform.email_signins SET hash = NULL WHERE user_id = $1', [entered.user.id])
    expect(await signIn(address, 'planted by someone else')).toBeNull()
    expect(await signIn(address, '')).toBeNull()

    const reset = await router.withPlatform((tx) => requestPasswordReset(tx, { email: address }))
    expect(reset).toMatchObject({ email: address })
    expect(await router.withPlatform((tx) => resetPassword(tx, { token: reset!.token, password: 'chosen by the owner' }))).toMatchObject({ user: { id: entered.user.id } })
    expect((await signIn(address, 'chosen by the owner'))?.user.id).toBe(entered.user.id)
    expect(await signIn(address, 'planted by someone else')).toBeNull()
  })

  it('expires a reset link after an hour', async () => {
    const address = email()
    await account(address)
    const now = new Date()
    const reset = await router.withPlatform((tx) => requestPasswordReset(tx, { email: address, now }))
    const late = new Date(now.getTime() + RESET_TTL_MS + 1000)
    expect(await router.withPlatform((tx) => resetPassword(tx, { token: reset!.token, password: 'a brand new password', now: late }))).toBeNull()
  })

  it('lets a confirmed email in by an invite or the allowlist on an invite-only server, like any verified email', async () => {
    const address = email()
    const entered = await account(address)
    expect(await router.withPlatform((tx) => mayEnter(tx, entered.identity))).toBe(false)
    await db.superuser.query("INSERT INTO platform.signin_allowlist (kind, value) VALUES ('email', $1)", [address])
    expect(await router.withPlatform((tx) => mayEnter(tx, entered.identity))).toBe(true)
    expect(await router.withPlatform((tx) => mayEnter(tx, entered.identity, { open: true }))).toBe(true)
  })

  it('prunes links long expired', async () => {
    const address = email()
    await signUp(address, { now: new Date('2020-01-01T00:00:00Z') })
    expect(await router.withPlatform((tx) => pruneEmailTokens(tx))).toBeGreaterThan(0)
    expect((await db.superuser.query('SELECT 1 FROM platform.email_tokens WHERE email = $1', [address])).rowCount).toBe(0)
  })
})
