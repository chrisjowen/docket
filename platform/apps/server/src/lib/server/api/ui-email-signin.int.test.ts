// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto'

import { SESSION_COOKIE, readSession, syncPasswordUsers } from '@docket/platform-auth'
import { memoryBucketStore, rateLimiter } from '@docket/platform-limits'
import { tenantRouter, type TenantRouter } from '@docket/platform-tenancy'
import { TEST_PG_URL, createTestDatabase, type TestDatabase } from '@docket/platform-tenancy/testing'
import type { RequestEvent } from '@sveltejs/kit'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { bodyOf, fakeSmtp } from '../fake-smtp'
import { mailerFrom, memoryMailer } from '../mail'
import { rateLimiter as addressLimiter } from '../rate-limit'
import type { Runtime } from '../runtime'

let runtime: Runtime
vi.mock('../runtime', () => ({ getRuntime: () => runtime }))
const { handleApiV1 } = await import('./v1')

const ORIGIN = 'https://docket.example'

/**
 * Self-service email and password sign-in over `/api/v1` (`auth.email.*`, `auth.password` by email), as the web
 * UI's sign-up, confirm and reset screens call it, against real Postgres; only the process runtime is injected,
 * with a mailer that keeps what it sends.
 */
describe.skipIf(!TEST_PG_URL)('signing up and in with an email', () => {
  let db: TestDatabase
  let router: TenantRouter
  let mailer: ReturnType<typeof memoryMailer>
  let count = 0
  let address = '192.0.2.1'
  const email = () => `user${++count}-${randomUUID().slice(0, 6)}@example.com`

  beforeAll(async () => {
    db = await createTestDatabase()
    router = tenantRouter(db.app)
    await router.withPlatform((tx) => syncPasswordUsers(tx, [{ login: 'jo.bloggs', name: null, email: null, password: 'correct horse battery' }]))
  })
  afterAll(() => db?.drop())
  beforeEach(() => {
    const at = Date.now()
    mailer = memoryMailer()
    address = `192.0.2.${++count}`
    runtime = {
      origin: ORIGIN,
      password: true,
      emailSignup: true,
      signupOpen: true,
      mailer,
      router,
      limiter: rateLimiter({ store: memoryBucketStore({ now: () => at }), now: () => at }),
      refusedAuth: addressLimiter({ limit: 1000, windowMs: 60_000 }),
      secureCookies: false,
      github: null,
      oidc: new Map(),
      demo: null,
    } as unknown as Runtime
  })

  async function call(method: string, path: string, body?: unknown, options: { origin?: string | null } = {}) {
    const url = new URL(path, ORIGIN)
    const headers = new Headers({ 'content-type': 'application/json' })
    if (options.origin !== null) headers.set('origin', options.origin ?? ORIGIN)
    const set: Record<string, string> = {}
    const event = {
      url,
      request: new Request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      params: { path: url.pathname.replace(/^\/api\/v1\/?/, '') },
      locals: { startedAt: performance.now(), requestId: randomUUID() },
      cookies: { get: () => undefined, set: (name: string, value: string) => (set[name] = value), delete: () => undefined },
      getClientAddress: () => address,
    } as unknown as RequestEvent
    const response = await handleApiV1(event)
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null, cookies: set }
  }
  const signUp = (to: string, extra: Record<string, unknown> = {}) => call('POST', '/api/v1/auth/email/signup', { email: to, ...extra })
  const signIn = (login: string, password: string, extra: Record<string, unknown> = {}) => call('POST', '/api/v1/auth/password', { login, password, ...extra })
  /** The token of the last link mailed to an address. */
  const tokenIn = (to: string, path: string) => {
    const mail = mailer.sent.filter((sent) => sent.to === to).at(-1)
    const match = mail && new RegExp(`${ORIGIN}${path}\\?token=([A-Za-z0-9_-]+)`).exec(mail.text)
    if (!match) throw new Error(`no ${path} link mailed to ${to}`)
    return match[1] as string
  }
  /** Follows the last confirmation link mailed to an address, choosing this password on its page. */
  const confirm = (to: string, password = 'correct horse battery', extra: Record<string, unknown> = {}) =>
    call('POST', '/api/v1/auth/email/verify', { token: tokenIn(to, '/signin/verify'), password, ...extra })

  it('says email sign-up is on', async () => {
    expect((await call('GET', '/api/v1/auth/methods', undefined, { origin: null })).body).toMatchObject({ password: true, email_signup: true })
    runtime.emailSignup = false
    expect((await call('GET', '/api/v1/auth/methods', undefined, { origin: null })).body).toMatchObject({ email_signup: false })
  })

  it('signs up with an email, sets the password on its link (signed in, back where it started), then signs in with it', async () => {
    const to = email()
    expect(await signUp(to, { next: '/a/acme' })).toMatchObject({ status: 204, cookies: {} })
    expect(mailer.sent.at(-1)).toMatchObject({ to, kind: 'signin', subject: 'Confirm your email for Docket' })
    // Not yet: the same answer as a wrong password.
    expect(await signIn(to, 'correct horse battery')).toMatchObject({ status: 403, body: { error_description: 'That email and password do not match, or the email is not confirmed yet. Forgot your password? Reset it by email.' } })
    // The link alone makes nothing: it needs the password chosen on its page.
    expect(await call('POST', '/api/v1/auth/email/verify', { token: tokenIn(to, '/signin/verify') })).toMatchObject({ status: 400, body: { error: 'invalid_request' } })

    const verified = await confirm(to, 'correct horse battery', { name: 'Ada' })
    expect(verified).toMatchObject({ status: 200, body: { next: '/a/acme' } })
    expect(verified.cookies[SESSION_COOKIE]).toEqual(expect.any(String))
    const userId = (await router.withPlatform((tx) => readSession(tx, verified.cookies[SESSION_COOKIE] as string)))?.userId
    expect((await db.superuser.query('SELECT name, email FROM platform.users WHERE id = $1', [userId])).rows).toEqual([{ name: 'Ada', email: to }])
    // Once only.
    expect(await confirm(to)).toMatchObject({ status: 400, body: { error_description: expect.stringMatching(/expired or was already used/) } })

    const signedIn = await signIn(to.toUpperCase(), 'correct horse battery')
    expect(signedIn.status).toBe(204)
    expect(signedIn.cookies[SESSION_COOKIE]).toEqual(expect.any(String))
    expect(await signIn(to, 'wrong horse battery')).toMatchObject({ status: 403 })
    // A listed password user still signs in by login, as before.
    expect((await signIn('jo.bloggs', 'correct horse battery')).status).toBe(204)
  })

  it('never lets someone who signs up with another person’s email in with a password of their choosing', async () => {
    const victim = email()
    // The attacker signs the victim's email up, sending a password too as the old form did: it is not taken.
    expect(await signUp(victim, { password: 'the attacker chose this' })).toMatchObject({ status: 204 })
    expect(mailer.sent.at(-1)?.text).not.toContain('the attacker chose this')
    // The victim follows the link that reached their mailbox, and chooses their own password.
    expect((await confirm(victim, 'the victim chose this')).status).toBe(200)
    expect(await signIn(victim, 'the attacker chose this')).toMatchObject({ status: 403 })
    expect((await signIn(victim, 'the victim chose this')).status).toBe(204)
    // Signing the email up again, the attacker gets no link; the owner is told instead.
    expect(await signUp(victim, { password: 'the attacker chose this' })).toMatchObject({ status: 204 })
    expect(mailer.sent.at(-1)).toMatchObject({ to: victim, subject: 'You already have a Docket account' })
  })

  it('answers a sign-up for an email with an account the same, and mails its owner instead of a link', async () => {
    const to = email()
    await signUp(to)
    await confirm(to)
    const again = await signUp(to)
    expect(again).toMatchObject({ status: 204, body: null })
    expect(mailer.sent.at(-1)).toMatchObject({ to, subject: 'You already have a Docket account' })
    expect(mailer.sent.at(-1)?.text).not.toContain('token=')
  })

  it('resets a forgotten password by its link, signing in and ending every older session; an unknown email gets the same answer', async () => {
    const to = email()
    await signUp(to)
    const first = await confirm(to)
    const before = mailer.sent.length
    expect(await call('POST', '/api/v1/auth/email/reset-request', { email: 'nobody-here@example.com' })).toMatchObject({ status: 204, body: null })
    expect(mailer.sent.length).toBe(before)
    expect(await call('POST', '/api/v1/auth/email/reset-request', { email: to, next: '/a/x' })).toMatchObject({ status: 204, body: null })
    expect(mailer.sent.at(-1)).toMatchObject({ to, subject: 'Set a new Docket password' })
    const token = tokenIn(to, '/signin/reset')
    expect(await call('POST', '/api/v1/auth/email/reset', { token, password: 'short' })).toMatchObject({ status: 400, body: { error_description: expect.stringMatching(/at least 10/) } })
    const reset = await call('POST', '/api/v1/auth/email/reset', { token, password: 'a brand new password' })
    expect(reset).toMatchObject({ status: 200, body: { next: '/a/x' } })
    expect(reset.cookies[SESSION_COOKIE]).toEqual(expect.any(String))
    expect(await router.withPlatform((tx) => readSession(tx, first.cookies[SESSION_COOKIE] as string))).toBeNull()
    expect((await signIn(to, 'correct horse battery')).status).toBe(403)
    expect((await signIn(to, 'a brand new password')).status).toBe(204)
    expect(await call('POST', '/api/v1/auth/email/reset', { token, password: 'yet another password' })).toMatchObject({ status: 400 })
  })

  it('on an invite-only server, confirms the email but lets in only an invited or allowed one', async () => {
    runtime.signupOpen = false
    const to = email()
    await signUp(to)
    const refused = await confirm(to)
    expect(refused).toMatchObject({ status: 403, body: { error_description: expect.stringMatching(/^Your email is confirmed and your password is set\. This server is invite-only/) }, cookies: {} })
    expect(await signIn(to, 'correct horse battery')).toMatchObject({ status: 403, body: { error_description: expect.stringMatching(/invite-only/) } })
    await db.superuser.query("INSERT INTO platform.signin_allowlist (kind, value) VALUES ('email', $1)", [to])
    expect((await signIn(to, 'correct horse battery')).status).toBe(204)
  })

  it('refuses a bad address, a short password, and every email call where email sign-up is off', async () => {
    expect(await signUp('not-an-email')).toMatchObject({ status: 400, body: { error_description: 'Enter an email address.' } })
    const to = email()
    await signUp(to)
    expect(await confirm(to, 'short')).toMatchObject({ status: 400, body: { error_description: expect.stringMatching(/at least 10/) } })
    // A refused password leaves the link for a good one.
    expect((await confirm(to, 'long enough now')).status).toBe(200)
    runtime.emailSignup = false
    expect((await signUp(email())).status).toBe(404)
    expect((await call('POST', '/api/v1/auth/email/verify', { token: 'x', password: 'a brand new password' })).status).toBe(404)
    expect((await call('POST', '/api/v1/auth/email/reset-request', { email: email() })).status).toBe(404)
    expect((await call('POST', '/api/v1/auth/email/reset', { token: 'x', password: 'a brand new password' })).status).toBe(404)
    // By email, password sign-in is off with it; by login it stays.
    expect((await signIn('someone@example.com', 'correct horse battery')).status).toBe(400)
    expect((await signIn('jo.bloggs', 'correct horse battery')).status).toBe(204)
  })

  it('takes a change only from its own pages', async () => {
    expect(await call('POST', '/api/v1/auth/email/signup', { email: email() }, { origin: 'https://evil.example' })).toMatchObject({ status: 403, body: { error: 'csrf' } })
    expect(mailer.sent).toEqual([])
  })

  it('sends the confirmation over SMTP, and the link in the email that arrives confirms the email and signs in', async () => {
    const smtp = await fakeSmtp()
    try {
      // As production would send it: through DOCKET_MAIL=smtp://, to a server on this machine.
      runtime.mailer = mailerFrom(`smtp://127.0.0.1:${smtp.port}`, { production: true, smtp: { from: 'Docket <docket@docket.example>' } })
      const to = email()
      expect(await signUp(to, { next: '/a/acme' })).toMatchObject({ status: 204 })
      // Sent without the answer waiting on it, so it arrives a moment later.
      await vi.waitFor(() => expect(smtp.sessions.at(-1)?.data).toBeTruthy(), { timeout: 10_000 })
      const session = smtp.sessions.at(-1)
      expect(session?.commands).toContain(`RCPT TO:<${to}>`)
      const link = new URL(/https:\/\/\S+/.exec(bodyOf(session?.data ?? ''))?.[0] ?? '')
      expect(`${link.origin}${link.pathname}`).toBe(`${ORIGIN}/signin/verify`)
      const verified = await call('POST', '/api/v1/auth/email/verify', { token: link.searchParams.get('token'), password: 'correct horse battery' })
      expect(verified).toMatchObject({ status: 200, body: { next: '/a/acme' } })
      expect(verified.cookies[SESSION_COOKIE]).toEqual(expect.any(String))
      expect((await signIn(to, 'correct horse battery')).status).toBe(204)
    } finally {
      smtp.server.close()
    }
  })

  it('answers a reset request alike when SMTP fails, for an email with an account and one without', async () => {
    const to = email()
    await signUp(to)
    await confirm(to)
    // Nothing listens here: every send fails.
    runtime.mailer = mailerFrom('smtp://127.0.0.1:9', { production: true, smtp: { from: 'docket@docket.example' } })
    expect(await call('POST', '/api/v1/auth/email/reset-request', { email: to })).toMatchObject({ status: 204, body: null })
    expect(await call('POST', '/api/v1/auth/email/reset-request', { email: email() })).toMatchObject({ status: 204, body: null })
  })

  it('limits the emails sent to one address, and the sign-ups and resets from one client address', async () => {
    const to = email()
    for (let i = 0; i < 3; i++) expect((await signUp(to)).status).toBe(204)
    const refused = await signUp(to)
    expect(refused).toMatchObject({ status: 429, body: { error: 'rate_limited' } })
    // A reset to the same address counts against the same mailbox's limit.
    expect((await call('POST', '/api/v1/auth/email/reset-request', { email: to })).status).toBe(429)
    expect(mailer.sent.length).toBe(3)

    address = '198.51.100.7'
    for (let i = 0; i < 10; i++) expect((await signUp(email())).status).toBe(204)
    expect((await signUp(email())).status).toBe(429)
    for (let i = 0; i < 10; i++) expect((await call('POST', '/api/v1/auth/email/reset-request', { email: email() })).status).toBe(204)
    expect((await call('POST', '/api/v1/auth/email/reset-request', { email: email() })).status).toBe(429)
  })

  it('never lets wrong passwords from one address lock the account’s owner out from another', async () => {
    const to = email()
    await signUp(to)
    await confirm(to)
    address = '192.0.2.200'
    for (let i = 0; i < 10; i++) expect((await signIn(to, 'wrong password!')).status).toBe(403)
    // From that address, even the right password waits now.
    expect(await signIn(to, 'correct horse battery')).toMatchObject({ status: 429, body: { error: 'rate_limited' } })
    address = '198.51.100.200'
    expect((await signIn(to, 'correct horse battery')).status).toBe(204)
  })

  it('never lets wrong passwords from two addresses lock the account’s owner out from a third', async () => {
    const to = email()
    await signUp(to)
    await confirm(to)
    for (const from of ['192.0.2.201', '198.51.100.201']) {
      address = from
      for (let i = 0; i < 10; i++) expect((await signIn(to, 'wrong password!')).status).toBe(403)
      expect((await signIn(to, 'correct horse battery')).status).toBe(429)
    }
    address = '203.0.113.201'
    expect((await signIn(to, 'correct horse battery')).status).toBe(204)
  })

  it('limits password attempts per email from each address, and per client address across emails', async () => {
    const to = email()
    for (let i = 0; i < 10; i++) expect((await signIn(to, 'wrong password!')).status).toBe(403)
    expect((await signIn(to, 'wrong password!')).status).toBe(429)
    address = '203.0.113.9'
    for (let i = 0; i < 20; i++) expect((await signIn(email(), 'wrong password!')).status).toBe(403)
    expect((await signIn(email(), 'wrong password!')).status).toBe(429)
  })
})
