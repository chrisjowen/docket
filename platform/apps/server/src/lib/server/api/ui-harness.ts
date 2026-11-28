// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes, randomInt, randomUUID } from 'node:crypto'

import { operation, type Operation, type OperationId } from '@docket/api'
import { SESSION_COOKIE, createSession, csrfToken, issueApiToken, tokenHash, tokenResolver } from '@docket/platform-auth'
import { insertWorkspace } from '@docket/platform-canonical-store'
import { createTestOrg, type TestOrg } from '@docket/platform-canonical-store/testing'
import { memoryBucketStore, rateLimiter } from '@docket/platform-limits'
import { upsertGitHubUser } from '@docket/platform-tenancy'
import type { RequestEvent } from '@sveltejs/kit'
import { expect } from 'vitest'

import { rateLimiter as addressLimiter } from '../rate-limit'
import type { Runtime } from '../runtime'

/**
 * The account the web UI's contract tests (`ui*.int.test.ts`) call the API
 * in, through the app's hooks and the API's one route: an owner, an account
 * Admin and Writer, a guest holding Reader on the docket `main` alone, a
 * member holding nothing and an outsider, each with a browser session; API
 * tokens for the admin (also read-only), the writer (also limited to `main`)
 * and the guest; and an OAuth connection's token for the writer. The test
 * file mocks `../runtime` with `getRuntime: () => fixture.runtime` and
 * imports the hooks and `handleApiV1` after it.
 */

export type Credential = { session: string } | { bearer: string } | null
export type Body = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any -- JSON answers, checked against their schemas
type Handle = (input: { event: RequestEvent; resolve: (event: RequestEvent) => Promise<Response> }) => Promise<Response>

export interface UiFixture {
  org: TestOrg
  /** The docket every member but nobody and the outsider reads, and another the guest does not see. */
  main: string
  other: string
  runtime: Runtime
  ids: Record<string, string>
  logins: Record<string, string>
  sessions: Record<string, string>
  tokens: Record<string, string>
  slug(): string
  as(name: string): Credential
  bearer(name: string): Credential
  acct(path?: string): string
  /** One call through the hooks, as the web UI (or a client) sends it. */
  api(as: Credential, method: string, path: string, body?: unknown, options?: { csrf?: string | false }): Promise<{ status: number; body: Body; headers: Headers }>
  /** Checks the answer against the operation's published response schema. */
  conforms(id: OperationId, body: unknown): void
  /** A fresh rate limiter for each test. */
  reset(): void
  /** Another member, with a session: holding `role` on the whole account (or nothing), and `onMain` on main. */
  member(name: string, role: string | null, options?: { guest?: boolean; onMain?: string; email?: string }): Promise<void>
}

export async function uiFixture(imports: () => Promise<{ handle: Handle; handleApiV1: (event: RequestEvent) => Promise<Response> }>): Promise<UiFixture> {
  // The app's hooks and the API's route, loaded while the account is made: loading them takes most of a cold start.
  const loading = imports()
  // Who reaches what from grants alone: without General's default Reader for everyone.
  const org = await createTestOrg({ everyoneReadsGeneral: false })
  const main = (await org.withOrg(({ tx }) => insertWorkspace(tx, { name: 'Main', slug: 'main', createdBy: org.userId }))).id
  const other = (await org.withOrg(({ tx }) => insertWorkspace(tx, { name: 'Other', slug: 'other', createdBy: org.userId }))).id
  const ids: Record<string, string> = { owner: org.userId }
  const logins: Record<string, string> = { owner: org.login }
  const sessions: Record<string, string> = {}
  const tokens: Record<string, string> = {}
  const slug = () => `o-${org.orgId}`

  const human = (login: string, emails: string[] = []) =>
    org.router.withPlatform((tx) => upsertGitHubUser(tx, { id: randomInt(1, 2 ** 31), login, name: null, avatarUrl: null, emails }))

  /** A member holding `role` on the whole account (or nothing), and `onMain` on the docket main. */
  async function member(name: string, role: string | null, options: { guest?: boolean; onMain?: string; email?: string } = {}) {
    const user = await human(`${name}${org.orgId.slice(0, 6)}`, options.email ? [options.email] : [])
    await org.db.admin.query('INSERT INTO platform.memberships (org_id, user_id, guest) VALUES ($1, $2, $3)', [org.orgId, user.id, options.guest ?? false])
    const grant = (kind: string, id: string | null, roleId: string) =>
      org.db.admin.query('INSERT INTO platform.grants (id, org_id, principal_id, place_kind, place_id, role_id) VALUES ($1, $2, $3, $4, $5, $6)', [
        `g_${randomUUID()}`,
        org.orgId,
        user.id,
        kind,
        id,
        roleId,
      ])
    if (role) await grant('account', null, role)
    if (options.onMain) await grant('docket', main, options.onMain)
    ids[name] = user.id
    logins[name] = user.login
  }

  const session = async (userId: string) => (await org.router.withPlatform((tx) => createSession(tx, { userId, ip: null, userAgent: null }))).id
  const token = (userId: string, input: { readOnly?: boolean; dockets?: string[] | null } = {}) =>
    org.router.withPlatform(async (tx) =>
      (await issueApiToken(tx, { orgId: org.orgId, ownerId: userId, createdBy: userId, readOnly: input.readOnly ?? false, dockets: input.dockets ?? null, name: 'test' })).token,
    )

  /** An OAuth access token for the account's MCP address, from a named connection reaching every docket. */
  async function oauthToken(userId: string) {
    const raw = randomBytes(32).toString('base64url')
    const grantId = randomUUID()
    const resource = `https://docket.example/mcp/${slug()}`
    await org.db.admin.query(
      'INSERT INTO platform.oauth_connections (grant_id, org_id, user_id, client_id, name, read_only, dockets) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [grantId, org.orgId, userId, 'client', 'Claude Code', false, null],
    )
    await org.db.admin.query(
      `INSERT INTO platform.oauth_store (model, id_hash, payload, grant_id, account_id, client_id, resource, expires_at) VALUES
         ('Grant', $1, '{}', $2, $3, 'client', $4, now() + interval '1 day'),
         ('AccessToken', $5, $6, $2, $3, 'client', $4, now() + interval '15 minutes')`,
      [
        tokenHash(`grant:${grantId}`),
        grantId,
        userId,
        resource,
        tokenHash(raw),
        { accountId: userId, clientId: 'client', aud: resource, scope: 'docket:read docket:write', grantId, exp: Math.floor(Date.now() / 1000) + 900, extra: { org_id: org.orgId } },
      ],
    )
    return raw
  }

  await member('admin', 'admin')
  await member('writer', 'writer')
  // A guest holding Reader on main alone, and a member holding nothing.
  await member('guest', null, { guest: true, onMain: 'reader' })
  await member('nobody', null)
  const outsider = await human(`outsider${org.orgId.slice(0, 6)}`)
  ids.outsider = outsider.id
  logins.outsider = outsider.login
  for (const name of ['owner', 'admin', 'writer', 'guest', 'nobody', 'outsider']) sessions[name] = await session(ids[name] as string)
  for (const name of ['admin', 'writer', 'guest']) tokens[name] = await token(ids[name] as string)
  tokens.adminReadOnly = await token(ids.admin as string, { readOnly: true })
  tokens.writerMain = await token(ids.writer as string, { dockets: [main] })
  tokens.writerOAuth = await oauthToken(ids.writer as string)

  const runtime = {
    router: org.router,
    keyring: org.keyring,
    origin: 'https://docket.example',
    tokens: tokenResolver({ platform: (fn) => org.router.withPlatform(fn), ttlMs: 0 }),
    caps: { status: async () => ({ spentUsd: 1.5, capUsd: 20, fraction: 0.075, warnedAt: null }) },
    platformAdmins: new Set<string>([logins.admin as string]),
    frameAncestors: "'none'",
  } as unknown as Runtime

  await loading
  const fixture: UiFixture = {
    org,
    main,
    other,
    runtime,
    ids,
    logins,
    sessions,
    tokens,
    slug,
    as: (name) => ({ session: sessions[name] as string }),
    bearer: (name) => ({ bearer: tokens[name] as string }),
    acct: (path = '') => `/api/v1/accounts/${slug()}${path}`,
    async api(as, method, path, body, options = {}) {
      const { handle, handleApiV1 } = await imports()
      const url = new URL(path, 'https://docket.example')
      const headers = new Headers({ 'user-agent': 'ui-contract-test' })
      if (as && 'bearer' in as) headers.set('authorization', `Bearer ${as.bearer}`)
      if (as && 'session' in as && method !== 'GET' && options.csrf !== false) headers.set('x-csrf-token', options.csrf ?? csrfToken(as.session))
      if (body !== undefined) {
        headers.set('content-type', 'application/json')
        headers.set('content-length', String(Buffer.byteLength(JSON.stringify(body))))
      }
      const cookie = as && 'session' in as ? as.session : undefined
      const event = {
        url,
        request: new Request(url, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
        params: { path: url.pathname.replace(/^\/api\/v1\/?/, '') },
        route: { id: '/api/v1/[...path]' },
        locals: {},
        cookies: { get: (name: string) => (name === SESSION_COOKIE ? cookie : undefined), delete: () => undefined },
        getClientAddress: () => '192.0.2.30',
      } as unknown as RequestEvent
      const response = await handle({ event, resolve: (resolved: RequestEvent) => handleApiV1(resolved) })
      const text = await response.text()
      return { status: response.status, body: (text ? JSON.parse(text) : null) as Body, headers: response.headers }
    },
    conforms(id, body) {
      const schema = (operation(id) as Operation).response
      if (!schema) return
      const result = schema.safeParse(body)
      expect(result.success, `${id}: ${JSON.stringify(result.error?.issues ?? [])}`).toBe(true)
    },
    async member(name, role, options = {}) {
      await member(name, role, options)
      sessions[name] = await session(ids[name] as string)
    },
    reset() {
      const at = Date.now()
      runtime.limiter = rateLimiter({ store: memoryBucketStore({ now: () => at }), now: () => at })
      runtime.refusedAuth = addressLimiter({ limit: 1000, windowMs: 60_000 })
    },
  }
  return fixture
}
