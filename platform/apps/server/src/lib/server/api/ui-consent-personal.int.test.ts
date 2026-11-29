// SPDX-License-Identifier: AGPL-3.0-only
import { randomInt, randomUUID, webcrypto } from 'node:crypto'

import type { ConsentRequest } from '@docket/platform-auth'
import { keyring, listWorkspaces } from '@docket/platform-canonical-store'
import { platformKeyService } from '@docket/platform-keys'
import { memoryBucketStore, rateLimiter } from '@docket/platform-limits'
import { postgresProvisioner } from '@docket/platform-provisioner'
import { LIMITS, configureLimits, personalAccountOf, tenantRouter, upsertGitHubUser, type TenantRouter } from '@docket/platform-tenancy'
import { TEST_PG_URL, createTestDatabase, type TestDatabase } from '@docket/platform-tenancy/testing'
import type { RequestEvent } from '@sveltejs/kit'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { rateLimiter as addressLimiter } from '../rate-limit'
import type { Runtime } from '../runtime'

let runtime: Runtime

vi.mock('../runtime', () => ({ getRuntime: () => runtime }))
// The authorization server's side of a consent, so the test decides what a sign-in asks for; the rest is real.
const consents = vi.hoisted(() => ({ request: null as unknown, approved: [] as { accountId: string; resource: string; grantId: string }[] }))
vi.mock('@docket/platform-auth', async (actual) => ({
  ...(await actual<typeof import('@docket/platform-auth')>()),
  interactionCookieValid: () => true,
  describeConsent: async () => consents.request,
  approveConsent: async (_provider: unknown, _uid: string, approved: { accountId: string; resource: string; grantId: string }) => {
    consents.approved.push(approved)
    return { continueTo: 'https://docket.example/oauth/resume' }
  },
}))
const { handleApiV1 } = await import('./v1')

// The consent screen at the bare address (/mcp, quick start) against real Postgres: it is the person's personal
// account's, with Me first; allowing it makes that account when they have none yet, and the connection reaches Me.
describe.skipIf(!TEST_PG_URL)('consenting at the bare MCP address', () => {
  let db: TestDatabase
  let router: TenantRouter
  const run = randomInt(1e6, 9e6)
  const users: Record<string, { id: string; login: string; emails: string[]; allowlisted: boolean }> = {}
  const saved = { ...LIMITS }

  const request = (resource: string): ConsentRequest => ({
    uid: `uid-${randomUUID()}`,
    clientId: 'https://claude.ai/oauth/claude-code-client-metadata',
    clientName: 'Claude Code',
    device: false,
    preRegistered: false,
    metadataDocument: true,
    clientIdHost: 'claude.ai',
    redirectUri: 'http://localhost:43123/callback',
    redirectHost: 'localhost:43123',
    localApp: true,
    resource,
    requested: ['docket:read', 'docket:write'],
  })

  async function github(name: string) {
    const login = `${name}-${run}`
    const user = await router.withPlatform((tx) => upsertGitHubUser(tx, { id: randomInt(1, 2 ** 31), login, name: null, avatarUrl: null, emails: [] }))
    users[name] = { id: user.id, login, emails: [], allowlisted: false }
  }

  async function api(name: string, method: string, path: string, body?: unknown) {
    const url = new URL(path, 'https://docket.example')
    const event = {
      url,
      request: new Request(url, {
        method,
        headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      params: { path: url.pathname.replace(/^\/api\/v1\/?/, '') },
      locals: { user: { ...users[name]!, name: null, avatarUrl: null }, startedAt: performance.now(), requestId: randomUUID(), csrf: 'csrf' },
      cookies: { get: () => undefined, set: () => undefined, delete: () => undefined },
      getClientAddress: () => '192.0.2.2',
    } as unknown as RequestEvent
    const response = await handleApiV1(event)
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }

  beforeAll(async () => {
    configureLimits({ DOCKET_SIGNUP: 'open', DOCKET_ACCOUNT_DOCKETS: '1' })
    db = await createTestDatabase()
    router = tenantRouter(db.app)
    const keys = await platformKeyService({ kek: webcrypto.getRandomValues(new Uint8Array(32)), kekId: 'test' })
    runtime = {
      router,
      keyring: keyring({ keys, platform: (fn) => router.withPlatform(fn) }),
      provisioner: postgresProvisioner({ admin: db.admin, keys, appRole: db.appRole }),
      origin: 'https://docket.example',
      oauth: { provider: {} },
      oauthCookieKeys: [],
      maxOrgs: 100,
      signupOpen: true,
      platformAdmins: new Set<string>(),
      secureCookies: true,
      limiter: rateLimiter({ store: memoryBucketStore() }),
      refusedAuth: addressLimiter({ limit: 1000, windowMs: 60_000 }),
    } as unknown as Runtime
    await github('new')
    await github('back')
  })
  afterAll(async () => {
    Object.assign(LIMITS, saved)
    await db?.drop()
  })

  it('for someone with no personal account yet: says so, and allowing makes the account and connects it to Me', async () => {
    consents.request = request('https://docket.example/mcp')
    const shown = await api('new', 'GET', '/api/v1/oauth/consent/uid')
    expect(shown.status, JSON.stringify(shown.body)).toBe(200)
    expect(shown.body).toMatchObject({ personal: true, target: null, suggestedName: 'Claude Code — Mac', client: { redirectHost: 'localhost:43123', localApp: true } })

    consents.approved.length = 0
    const allowed = await api('new', 'POST', '/api/v1/oauth/consent/uid/approve', { name: 'Claude Code — Mac', reach: 'chosen', dockets: [] })
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200)
    const org = await router.withPlatform((tx) => personalAccountOf(tx, users.new!.id))
    expect(org).toMatchObject({ slug: users.new!.login, status: 'active' })
    const me = (await router.withTenant(org!.id, listWorkspaces)).find((docket) => docket.slug === 'me')
    expect(me).toBeDefined()
    // The grant is for the bare address, as the person; its connection is on their account and reaches Me.
    expect(consents.approved).toEqual([expect.objectContaining({ accountId: users.new!.id, resource: 'https://docket.example/mcp' })])
    const { rows } = await db.admin.query('SELECT org_id, user_id, name, read_only, dockets FROM platform.oauth_connections WHERE grant_id = $1', [consents.approved[0]!.grantId])
    expect(rows).toEqual([{ org_id: org!.id, user_id: users.new!.id, name: 'Claude Code — Mac', read_only: false, dockets: [me!.id] }])
  })

  it('for someone who has one: their personal account, Me first and the one to tick, the name filled in; read-only stays theirs to choose', async () => {
    expect((await api('back', 'POST', '/api/v1/me/personal', {})).status).toBe(200)
    consents.request = request('https://docket.example/mcp')
    const shown = await api('back', 'GET', '/api/v1/oauth/consent/uid')
    expect(shown.body).toMatchObject({
      personal: true,
      suggestedName: 'Claude Code — Mac',
      target: { orgSlug: users.back!.login, account: true, role: 'Owner', dockets: [{ slug: 'me', name: 'Me' }] },
    })
    const me = shown.body.target.dockets[0].id as string

    consents.approved.length = 0
    const allowed = await api('back', 'POST', '/api/v1/oauth/consent/uid/approve', { name: 'Claude Code — work laptop', read_only: true, reach: 'chosen', dockets: [me] })
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200)
    const { rows } = await db.admin.query('SELECT name, read_only, dockets FROM platform.oauth_connections WHERE grant_id = $1', [consents.approved[0]!.grantId])
    expect(rows).toEqual([{ name: 'Claude Code — work laptop', read_only: true, dockets: [me] }])
    // Nothing more was made: still one personal account.
    expect((await db.admin.query('SELECT count(*)::int AS n FROM platform.orgs WHERE personal_of = $1', [users.back!.id])).rows[0].n).toBe(1)
  })

  it("is an ordinary consent at an account's own address", async () => {
    consents.request = request(`https://docket.example/mcp/${users.back!.login}`)
    const shown = await api('back', 'GET', '/api/v1/oauth/consent/uid')
    expect(shown.body).toMatchObject({ personal: false, target: { orgSlug: users.back!.login, account: true } })
    // Someone else's account is not theirs to allow.
    expect((await api('new', 'GET', '/api/v1/oauth/consent/uid')).body).toMatchObject({ personal: false, target: null })
  })
})
