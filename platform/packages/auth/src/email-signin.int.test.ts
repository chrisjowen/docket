// SPDX-License-Identifier: AGPL-3.0-only
import { EMAIL_ISSUER, TenancyError, identitiesOf, mayEnter, tenantRouter, type TenantRouter } from '@docket/platform-tenancy'
import { TEST_PG_URL, createTestDatabase, type TestDatabase } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { RESET_TTL_MS, VERIFY_TTL_MS, emailSignIn, pruneEmailTokens, requestPasswordReset, resetPassword, signUpWithEmail, verifyEmail } from './email-signin.js'
import { createSession, hashSecret, readSession } from './session.js'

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

  const signUp = (address: string, password = 'correct horse battery', extra: { name?: string; next?: string; now?: Date } = {}) =>
    router.withPlatform((tx) => signUpWithEmail(tx, { email: address, password, ...extra }))
  const verify = (token: string, now?: Date) => router.withPlatform((tx) => verifyEmail(tx, { token, ...(now ? { now } : {}) }))
  const signIn = (address: string, password: string) => router.withPlatform((tx) => emailSignIn(tx, { email: address, password }))

  it('signs up, confirms the email by its link, and then signs in with the password', async () => {
    const address = email()
    const started = await signUp(address.toUpperCase(), 'correct horse battery', { name: 'Ada Lovelace', next: '/invite/x' })
    expect(started).toMatchObject({ kind: 'verify', email: address })
    if (started.kind !== 'verify') throw new Error('no link')
    // Not before the link is followed.
    expect(await signIn(address, 'correct horse battery')).toBeNull()

    const entered = await verify(started.token)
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

  it('keeps only hashes: of the password and of each link', async () => {
    const address = email()
    const started = await signUp(address, 'a secret password')
    if (started.kind !== 'verify') throw new Error('no link')
    const { rows: tokens } = await db.superuser.query('SELECT hash, password_hash FROM platform.email_tokens WHERE email = $1', [address])
    expect(tokens[0].hash).toBe(hashSecret(started.token))
    expect(tokens[0].password_hash).toMatch(/^scrypt\$/)
    await verify(started.token)
    const { rows } = await db.superuser.query('SELECT * FROM platform.email_signins WHERE email = $1', [address])
    expect(rows[0].hash).toMatch(/^scrypt\$131072\$8\$1\$/)
    const everything = JSON.stringify([...rows, ...(await db.superuser.query('SELECT * FROM platform.email_tokens')).rows])
    expect(everything).not.toContain('a secret password')
    expect(everything).not.toContain(started.token)
  })

  it('uses a link once, and not after it expires', async () => {
    const address = email()
    const now = new Date('2026-11-29T10:00:00Z')
    const first = await signUp(address, 'correct horse battery', { now })
    if (first.kind !== 'verify') throw new Error('no link')
    expect(await verify(first.token, new Date(now.getTime() + VERIFY_TTL_MS + 1000))).toBeNull()
    // Expired is spent: a fresh sign-up sends a new link, which works once.
    const second = await signUp(address, 'correct horse battery')
    if (second.kind !== 'verify') throw new Error('no link')
    expect(await verify(second.token)).not.toBeNull()
    expect(await verify(second.token)).toBeNull()
    expect(await verify('not-a-token')).toBeNull()
    expect(await verify('A'.repeat(43))).toBeNull()
  })

  it('gives the mailbox owner the password they chose: an earlier sign-up by someone else plants nothing', async () => {
    const address = email()
    const mallory = await signUp(address, 'mallory chose this')
    const owner = await signUp(address, 'the owner chose this')
    if (mallory.kind !== 'verify' || owner.kind !== 'verify') throw new Error('no link')
    expect(await verify(owner.token)).not.toBeNull()
    expect(await signIn(address, 'mallory chose this')).toBeNull()
    expect(await signIn(address, 'the owner chose this')).not.toBeNull()
    // Confirming one link retires the others.
    expect(await verify(mallory.token)).toBeNull()
  })

  it('tells the owner of an email that has an account instead of sending a link, and keeps their password', async () => {
    const address = email()
    const started = await signUp(address, 'correct horse battery')
    if (started.kind !== 'verify') throw new Error('no link')
    await verify(started.token)
    expect(await signUp(address, 'another password here')).toEqual({ kind: 'registered', email: address })
    expect(await signIn(address, 'another password here')).toBeNull()
    expect(await signIn(address, 'correct horse battery')).not.toBeNull()
  })

  it('refuses a short password and an address that is not one', async () => {
    await expect(signUp(email(), 'short')).rejects.toThrow(/at least 10 characters/)
    await expect(signUp('not-an-email', 'correct horse battery')).rejects.toBeInstanceOf(TenancyError)
  })

  it('resets a password by its link, once, ending every session', async () => {
    const address = email()
    const started = await signUp(address, 'correct horse battery')
    if (started.kind !== 'verify') throw new Error('no link')
    const entered = await verify(started.token)
    const session = await router.withPlatform((tx) => createSession(tx, { userId: entered!.user.id, ip: null, userAgent: null }))

    expect(await router.withPlatform((tx) => requestPasswordReset(tx, { email: 'nobody@example.com' }))).toBeNull()
    const older = await router.withPlatform((tx) => requestPasswordReset(tx, { email: address }))
    const reset = await router.withPlatform((tx) => requestPasswordReset(tx, { email: address.toUpperCase(), next: '/a/x' }))
    expect(reset?.email).toBe(address)
    // The newer link retires the older.
    await expect(router.withPlatform((tx) => resetPassword(tx, { token: older!.token, password: 'an older new password' }))).resolves.toBeNull()
    await expect(router.withPlatform((tx) => resetPassword(tx, { token: reset!.token, password: 'short' }))).rejects.toThrow(/at least/)

    const done = await router.withPlatform((tx) => resetPassword(tx, { token: reset!.token, password: 'a brand new password' }))
    expect(done).toMatchObject({ next: '/a/x', user: { id: entered!.user.id } })
    expect(await router.withPlatform((tx) => readSession(tx, session.id))).toBeNull()
    expect(await signIn(address, 'correct horse battery')).toBeNull()
    expect(await signIn(address, 'a brand new password')).not.toBeNull()
    expect(await router.withPlatform((tx) => resetPassword(tx, { token: reset!.token, password: 'yet another password' }))).toBeNull()
  })

  it('expires a reset link after an hour', async () => {
    const address = email()
    const started = await signUp(address, 'correct horse battery')
    if (started.kind !== 'verify') throw new Error('no link')
    await verify(started.token)
    const now = new Date()
    const reset = await router.withPlatform((tx) => requestPasswordReset(tx, { email: address, now }))
    const late = new Date(now.getTime() + RESET_TTL_MS + 1000)
    expect(await router.withPlatform((tx) => resetPassword(tx, { token: reset!.token, password: 'a brand new password', now: late }))).toBeNull()
  })

  it('lets a confirmed email in by an invite or the allowlist on an invite-only server, like any verified email', async () => {
    const address = email()
    const started = await signUp(address, 'correct horse battery')
    if (started.kind !== 'verify') throw new Error('no link')
    const entered = await verify(started.token)
    expect(await router.withPlatform((tx) => mayEnter(tx, entered!.identity))).toBe(false)
    await db.superuser.query("INSERT INTO platform.signin_allowlist (kind, value) VALUES ('email', $1)", [address])
    expect(await router.withPlatform((tx) => mayEnter(tx, entered!.identity))).toBe(true)
    expect(await router.withPlatform((tx) => mayEnter(tx, entered!.identity, { open: true }))).toBe(true)
  })

  it('prunes links long expired', async () => {
    const address = email()
    await signUp(address, 'correct horse battery', { now: new Date('2020-01-01T00:00:00Z') })
    expect(await router.withPlatform((tx) => pruneEmailTokens(tx))).toBeGreaterThan(0)
    expect((await db.superuser.query('SELECT 1 FROM platform.email_tokens WHERE email = $1', [address])).rowCount).toBe(0)
  })
})
