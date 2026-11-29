// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto'

import { configureAiAllowance } from '@docket/platform-ai'
import { SESSION_COOKIE, syncPasswordUsers } from '@docket/platform-auth'
import { memoryBucketStore, rateLimiter } from '@docket/platform-limits'
import { allowlist, configureLimits, identitiesOf, resolveIdentity, tenantRouter, type ExternalIdentity, type TenantRouter } from '@docket/platform-tenancy'
import { TEST_PG_URL, createTestDatabase, type TestDatabase } from '@docket/platform-tenancy/testing'
import type { RequestEvent } from '@sveltejs/kit'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { rateLimiter as addressLimiter } from '../rate-limit'
import type { Runtime } from '../runtime'

let runtime: Runtime
vi.mock('../runtime', () => ({ getRuntime: () => runtime }))
const { handleApiV1 } = await import('./v1')

const ORIGIN = 'https://docket.example'

/**
 * Signing in over `/api/v1` (`auth.*`), as the web UI's sign-in screens do, against real Postgres (migrations, rate
 * limiting arithmetic, password hashing); only the process runtime is injected. A sign-in sets the session cookie,
 * from the server's own origin only.
 */
describe.skipIf(!TEST_PG_URL)('signing in', () => {
  let db: TestDatabase
  let router: TenantRouter

  beforeAll(async () => {
    db = await createTestDatabase()
    router = tenantRouter(db.app)
    await router.withPlatform((tx) => syncPasswordUsers(tx, [{ login: 'jo.bloggs', name: null, email: null, password: 'correct horse battery' }]))
    await router.withPlatform((tx) => allowlist(tx, ['demo-lister']))
  })
  afterAll(() => db?.drop())
  beforeEach(() => {
    const at = Date.now()
    runtime = {
      origin: ORIGIN,
      password: true,
      router,
      limiter: rateLimiter({ store: memoryBucketStore({ now: () => at }), now: () => at }),
      refusedAuth: addressLimiter({ limit: 1000, windowMs: 60_000 }),
      secureCookies: false,
      github: null,
      oidc: new Map(),
      demo: null,
    } as unknown as Runtime
  })

  /** One call, as the browser sends it from the server's own pages (or `origin`); the cookies it set. */
  async function call(method: string, path: string, body?: unknown, options: { origin?: string | null; cookies?: Record<string, string> } = {}) {
    const url = new URL(path, ORIGIN)
    const headers = new Headers({ 'content-type': 'application/json' })
    if (options.origin !== null) headers.set('origin', options.origin ?? ORIGIN)
    const set: Record<string, string> = {}
    const event = {
      url,
      request: new Request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      params: { path: url.pathname.replace(/^\/api\/v1\/?/, '') },
      locals: { startedAt: performance.now(), requestId: randomUUID() },
      cookies: { get: (name: string) => options.cookies?.[name], set: (name: string, value: string) => (set[name] = value), delete: () => undefined },
      getClientAddress: () => '192.0.2.1',
    } as unknown as RequestEvent
    const response = await handleApiV1(event)
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null, cookies: set }
  }
  const attempt = (login: string, password: string) => call('POST', '/api/v1/auth/password', { login, password })

  it('says which ways in the server offers, to anyone', async () => {
    expect(await call('GET', '/api/v1/auth/methods', undefined, { origin: null })).toMatchObject({ status: 200, body: { github: false, oidc: [], password: true, demo_login: null } })
  })

  it('signs a listed password user in, and refuses an unknown login or wrong password alike', async () => {
    const wrongPassword = await attempt('jo.bloggs', 'not the password')
    expect(wrongPassword).toMatchObject({ status: 403, body: { error_description: 'That login and password do not match.' } })
    const unknownLogin = await attempt('nobody.here', 'correct horse battery')
    expect(unknownLogin).toMatchObject({ status: 403, body: { error_description: 'That login and password do not match.' } })
    const success = await attempt('jo.bloggs', 'correct horse battery')
    expect(success.status).toBe(204)
    expect(success.cookies[SESSION_COOKIE]).toEqual(expect.any(String))
    // From anywhere but the server's own pages, not at all.
    expect(await call('POST', '/api/v1/auth/password', { login: 'jo.bloggs', password: 'correct horse battery' }, { origin: 'https://evil.example' })).toMatchObject({
      status: 403,
      body: { error: 'csrf' },
      cookies: {},
    })
    const audited = await db.superuser.query("SELECT outcome FROM platform.audit_event WHERE action = 'auth.signin' ORDER BY seq")
    expect(audited.rows.map((row) => row.outcome)).toEqual(['denied', 'denied', 'ok'])
  })

  it('counts a login and its @-prefixed spelling against the same rate-limit bucket, not two', async () => {
    // 10 wrong attempts, alternating spelling, exhausts the shared bucket (passwordPerLogin capacity 10).
    for (let i = 0; i < 10; i++) {
      const spelling = i % 2 === 0 ? 'jo.bloggs' : '@jo.bloggs'
      const result = await attempt(spelling, 'wrong password')
      expect(result).toMatchObject({ status: 403 })
    }
    // Before the fix, "@jo.bloggs" kept its own untouched bucket here and would still authenticate.
    const refused = await attempt('@jo.bloggs', 'correct horse battery')
    expect(refused).toMatchObject({ status: 429 })
    const alsoRefused = await attempt('jo.bloggs', 'correct horse battery')
    expect(alsoRefused).toMatchObject({ status: 429 })
  })

  it("signs a local preview's demo user in, on an invite-only server only while it is on the list", async () => {
    expect((await call('POST', '/api/v1/auth/demo', {})).status).toBe(404)
    runtime.signupOpen = false
    runtime.demo = { login: 'demo-lister', githubId: 4242 } as Runtime['demo']
    const signedIn = await call('POST', '/api/v1/auth/demo', { next: '/' })
    expect(signedIn.status).toBe(204)
    expect(signedIn.cookies[SESSION_COOKIE]).toEqual(expect.any(String))
    runtime.demo = { login: 'not-listed', githubId: 4343 } as Runtime['demo']
    expect(await call('POST', '/api/v1/auth/demo', {})).toMatchObject({ status: 403, body: { error_description: expect.stringMatching(/This server is invite-only, and not-listed is not on its list/) } })
  })

  it('signs anyone in while sign-up is open, with no list at all', async () => {
    runtime.signupOpen = true
    runtime.demo = { login: 'not-listed', githubId: 4343 } as Runtime['demo']
    const signedIn = await call('POST', '/api/v1/auth/demo', { next: '/' })
    expect(signedIn.status).toBe(204)
    expect(signedIn.cookies[SESSION_COOKIE]).toEqual(expect.any(String))
  })

  it('says whether sign-up is open, and the limits a new account gets', async () => {
    // The free limits, as Docket Cloud sets them.
    const free = { DOCKET_SIGNUP: 'open', DOCKET_ACCOUNT_SEATS: '3', DOCKET_ACCOUNT_DOCKETS: '1', DOCKET_DOCUMENTS_PER_DOCKET: '1000', DOCKET_AI_MONTHLY_USD: '0.50', DOCKET_AI_TIER: 'free' }
    configureLimits(free)
    configureAiAllowance(free)
    runtime.signupOpen = true
    expect(await call('GET', '/api/v1/auth/methods')).toMatchObject({
      status: 200,
      body: { signup: 'open', limits: { seats: 3, dockets: 1, documents_per_docket: 1000, ai_monthly_usd: 0.5, ai_tier: 'free' } },
    })
    // An unconfigured server keeps the limits it always had.
    configureLimits({})
    configureAiAllowance({})
    runtime.signupOpen = false
    expect((await call('GET', '/api/v1/auth/methods')).body).toMatchObject({
      signup: 'invite-only',
      limits: { seats: 25, dockets: 5, documents_per_docket: 10_000, ai_monthly_usd: 20, ai_tier: 'full' },
    })
  })

  it('has no waitlist to read or describe any more', async () => {
    expect((await call('GET', '/api/v1/auth/waitlist')).status).toBe(404)
    expect((await call('PUT', '/api/v1/auth/waitlist', { email: 'sam@example.com', team_name: 'Sam & co', team_size: '2-5' })).status).toBe(404)
  })

  it('resolves two genuinely concurrent first sign-ins of the same brand-new OIDC identity to one user, not two', async () => {
    const identity: ExternalIdentity = {
      provider: 'oidc',
      issuer: 'https://idp.example.com',
      subject: `race-${randomUUID()}`,
      login: 'race.okta',
      name: 'Race Condition',
      avatarUrl: null,
      emails: ['race@example.com'],
    }

    // Holds each transaction's first query open until both resolveIdentity calls have reached it,
    // so they genuinely overlap instead of one finishing before the other starts (Promise.all alone
    // does not guarantee that on a fast local connection).
    const clientA = await db.app.connect()
    const clientB = await db.app.connect()
    await clientA.query('BEGIN')
    await clientB.query('BEGIN')
    let releaseGate: () => void
    const gate = new Promise<void>((resolve) => (releaseGate = resolve))
    const arrived = { a: false, b: false }
    function gated(client: typeof clientA, flag: 'a' | 'b') {
      let first = true
      return {
        query: async (sql: string, params?: unknown[]) => {
          if (first) {
            first = false
            arrived[flag] = true
            await gate
          }
          return client.query(sql, params)
        },
      } as unknown as Parameters<typeof resolveIdentity>[0]
    }

    const pA = resolveIdentity(gated(clientA, 'a'), identity).then(async (user) => {
      await clientA.query('COMMIT')
      clientA.release()
      return user
    })
    const pB = resolveIdentity(gated(clientB, 'b'), identity).then(async (user) => {
      await clientB.query('COMMIT')
      clientB.release()
      return user
    })

    const deadline = Date.now() + 2000
    while (!(arrived.a && arrived.b)) {
      if (Date.now() > deadline) throw new Error('both resolveIdentity calls never reached their gated first query')
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    releaseGate!()

    const [first, second] = await Promise.all([pA, pB])
    expect(first.id).toBe(second.id)
    expect(first.login).toBe('race.okta')
    const identities = await router.withPlatform((tx) => identitiesOf(tx, first.id))
    expect(identities).toHaveLength(1)
    expect(identities[0]).toMatchObject({ provider: 'oidc', issuer: identity.issuer, subject: identity.subject })
    const { rows } = await db.superuser.query('SELECT login FROM platform.users WHERE login LIKE $1', ['race.okta%'])
    expect(rows).toHaveLength(1)
  })
})
