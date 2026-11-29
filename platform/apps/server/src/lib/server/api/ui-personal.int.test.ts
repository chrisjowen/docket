// SPDX-License-Identifier: AGPL-3.0-only
import { randomInt, randomUUID, webcrypto } from 'node:crypto'

import { keyring, listWorkspaces } from '@docket/platform-canonical-store'
import { platformKeyService } from '@docket/platform-keys'
import { memoryBucketStore, rateLimiter } from '@docket/platform-limits'
import { postgresProvisioner } from '@docket/platform-provisioner'
import {
  LIMITS,
  configureLimits,
  countOwnedOrgs,
  listMembers,
  personalAccountOf,
  resolveIdentity,
  tenantRouter,
  upsertGitHubUser,
  type TenantRouter,
} from '@docket/platform-tenancy'
import { TEST_PG_URL, createTestDatabase, type TestDatabase } from '@docket/platform-tenancy/testing'
import type { RequestEvent } from '@sveltejs/kit'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { rateLimiter as addressLimiter } from '../rate-limit'
import type { Runtime } from '../runtime'

let runtime: Runtime

vi.mock('../runtime', () => ({ getRuntime: () => runtime }))
const { handleApiV1 } = await import('./v1')

// The quick start's personal account (personal.get, personal.ensure) against real Postgres: made on the first sign-in,
// named for the person, with a docket called Me from the personal-knowledge template, once however often it is asked
// for, and not counted against the accounts one person may own.
describe.skipIf(!TEST_PG_URL)('a personal account', () => {
  let db: TestDatabase
  let router: TenantRouter
  const run = randomInt(1e6, 9e6)
  const users: Record<string, { id: string; login: string; emails: string[]; allowlisted: boolean }> = {}
  const saved = { ...LIMITS }

  async function github(name: string, options: { allowlisted?: boolean } = {}) {
    const login = `${name}-${run}`
    const user = await router.withPlatform((tx) => upsertGitHubUser(tx, { id: randomInt(1, 2 ** 31), login, name: null, avatarUrl: null, emails: [`${login}@example.com`] }))
    users[name] = { id: user.id, login, emails: [`${login}@example.com`], allowlisted: options.allowlisted ?? false }
  }

  /** One /api/v1 call as `name`'s browser session (or signed out), as the web UI's quick start makes it. */
  async function api(name: string | null, method: string, path: string, body?: unknown) {
    const url = new URL(path, 'https://docket.example')
    const user = name ? { ...users[name]!, name: null, avatarUrl: null } : null
    const event = {
      url,
      request: new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) }),
      params: { path: url.pathname.replace(/^\/api\/v1\/?/, '') },
      locals: { user, startedAt: performance.now(), requestId: randomUUID(), csrf: user ? 'csrf' : null },
      cookies: { get: () => undefined, set: () => undefined, delete: () => undefined },
      getClientAddress: () => '192.0.2.1',
    } as unknown as RequestEvent
    const response = await handleApiV1(event)
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }

  beforeAll(async () => {
    // Docket Cloud's free limits: one owned account a person, one docket an account.
    configureLimits({ DOCKET_SIGNUP: 'open', DOCKET_ACCOUNT_DOCKETS: '1', DOCKET_ACCOUNT_SEATS: '3' })
    db = await createTestDatabase()
    router = tenantRouter(db.app)
    const keys = await platformKeyService({ kek: webcrypto.getRandomValues(new Uint8Array(32)), kekId: 'test' })
    runtime = {
      router,
      keyring: keyring({ keys, platform: (fn) => router.withPlatform(fn) }),
      provisioner: postgresProvisioner({ admin: db.admin, keys, appRole: db.appRole }),
      origin: 'https://docket.example',
      maxOrgs: 100,
      signupOpen: true,
      platformAdmins: new Set<string>(),
      secureCookies: true,
      limiter: rateLimiter({ store: memoryBucketStore() }),
      refusedAuth: addressLimiter({ limit: 1000, windowMs: 60_000 }),
    } as unknown as Runtime
    await github('sam')
    await github('admin')
  })
  afterAll(async () => {
    Object.assign(LIMITS, saved)
    await db?.drop()
  })

  it('is made on the first ask, at the person’s GitHub login, with Me from the personal-knowledge template; asking again makes nothing', async () => {
    expect((await api(null, 'GET', '/api/v1/me/personal')).status).toBe(401)
    expect((await api('sam', 'GET', '/api/v1/me/personal')).body).toEqual({
      account: null,
      docket: null,
      mcp_url: 'https://docket.example/mcp',
      agents_md_url: 'https://docket.example/AGENTS.md',
      may_create: true,
    })

    const made = await api('sam', 'POST', '/api/v1/me/personal', {})
    expect(made.status, JSON.stringify(made.body)).toBe(200)
    expect(made.body).toMatchObject({
      created: true,
      account: { slug: users.sam!.login, name: users.sam!.login },
      docket: { slug: 'me', name: 'Me', number: expect.stringMatching(/^MEX-\d{2}-0001$/) },
      mcp_url: 'https://docket.example/mcp',
    })
    const org = await router.withPlatform((tx) => personalAccountOf(tx, users.sam!.id))
    expect(org).toMatchObject({ slug: users.sam!.login, status: 'active' })
    expect((await router.withPlatform((tx) => listMembers(tx, org!.id))).map((member) => [member.login, member.owner])).toEqual([[users.sam!.login, true]])
    const dockets = await router.withTenant(org!.id, listWorkspaces)
    expect(dockets.map((docket) => [docket.slug, docket.name, docket.spaceId])).toEqual([['me', 'Me', 'general']])
    const ontology = await api('sam', 'GET', `/api/v1/accounts/${users.sam!.login}/dockets/me/ontology/versions`)
    expect(JSON.stringify(ontology.body)).toContain('personal-knowledge')

    // Twice, and at once: the same account.
    const again = await Promise.all([api('sam', 'POST', '/api/v1/me/personal', {}), api('sam', 'POST', '/api/v1/me/personal', {})])
    expect(again.map((each) => [each.status, each.body.created, each.body.account.slug])).toEqual([
      [200, false, users.sam!.login],
      [200, false, users.sam!.login],
    ])
    expect((await db.admin.query('SELECT count(*)::int AS n FROM platform.orgs WHERE personal_of = $1', [users.sam!.id])).rows[0].n).toBe(1)
    expect((await api('sam', 'GET', '/api/v1/me/personal')).body).toMatchObject({ account: { slug: users.sam!.login }, docket: { slug: 'me' } })
  })

  it('is not counted against the accounts one person may own: setting up a team stays open', async () => {
    expect(await router.withPlatform((tx) => countOwnedOrgs(tx, users.sam!.id))).toBe(0)
    expect((await api('sam', 'GET', '/api/v1/signup')).body).toMatchObject({ owns_max: false })
    const team = `team-${run}`
    expect((await api('sam', 'POST', '/api/v1/accounts', { name: 'Sam’s team', slug: team })).status).toBe(201)
    // The one owned account is the team's; a second team is past the limit.
    expect((await api('sam', 'GET', '/api/v1/signup')).body).toMatchObject({ owns_max: true })
  })

  it('takes the next free address when the login is taken, and names an identity with no handle from its email', async () => {
    // Someone else already holds an account at admin's login.
    const taken = users.admin!.login
    await db.admin.query("INSERT INTO platform.orgs (id, slug, name, created_by, status) VALUES ($1, $2, 'Taken', $3, 'active')", [`taken${run}`, taken, users.sam!.id])
    const made = await api('admin', 'POST', '/api/v1/me/personal', {})
    expect(made.body.account.slug).toBe(`${taken}-2`)

    // An OIDC identity has no handle: its login is `jo.okta`; the account is named from its email.
    const jo = await router.withPlatform((tx) =>
      resolveIdentity(tx, { provider: 'oidc', issuer: 'https://idp.example', subject: `jo-${run}`, login: `jo-${run}.okta`, name: 'Jo', avatarUrl: null, emails: [`Jo.Bloggs+${run}@corp.example`] }),
    )
    users.jo = { id: jo.id, login: jo.login, emails: jo.emails, allowlisted: false }
    expect((await api('jo', 'POST', '/api/v1/me/personal', {})).body.account.slug).toBe(`jo-bloggs-${run}`)
  })

  it('is refused off an invite-only server’s list, and to a token', async () => {
    runtime = { ...runtime, signupOpen: false } as Runtime
    try {
      await github('closed')
      expect((await api('closed', 'GET', '/api/v1/me/personal')).body).toMatchObject({ account: null, may_create: false })
      const refused = await api('closed', 'POST', '/api/v1/me/personal', {})
      expect(refused).toMatchObject({ status: 403, body: { error_description: expect.stringContaining('invite-only') } })
      expect(await router.withPlatform((tx) => personalAccountOf(tx, users.closed!.id))).toBeNull()
    } finally {
      runtime = { ...runtime, signupOpen: true } as Runtime
    }
  })
})
