// SPDX-License-Identifier: AGPL-3.0-only
import { randomInt, randomUUID, webcrypto } from 'node:crypto'

import { keyring, listSpaces, listWorkspaces } from '@docket/platform-canonical-store'
import { platformKeyService } from '@docket/platform-keys'
import { createWorkspace } from '@docket/platform-ontology-service'
import { memoryBucketStore, rateLimiter } from '@docket/platform-limits'
import { postgresProvisioner } from '@docket/platform-provisioner'
import { allowlist, listGrants, listMembers, openInvitesOf, spacePlace, tenantRouter, upsertGitHubUser, type TenantRouter } from '@docket/platform-tenancy'
import { TEST_PG_URL, createTestDatabase, type TestDatabase } from '@docket/platform-tenancy/testing'
import type { RequestEvent } from '@sveltejs/kit'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { memoryMailer } from '../mail'
import { rateLimiter as addressLimiter } from '../rate-limit'
import type { Runtime } from '../runtime'

let runtime: Runtime
vi.mock('../runtime', () => ({ getRuntime: () => runtime }))
const { handleApiV1 } = await import('./v1')

// Signing up (tenancy v2 §6) against real Postgres, step by step through /api/v1, as the web UI's wizard calls it
// (its pages were the server's; their test drove them): account, General and more spaces, the first docket,
// connecting, inviting by link and email, and landing in the docket's Chat.
describe.skipIf(!TEST_PG_URL)('signing up', () => {
  let db: TestDatabase
  let router: TenantRouter
  const mailer = memoryMailer()
  const slug = `acme-${randomInt(1e6, 9e6)}`
  const users: Record<string, { id: string; login: string; emails: string[]; allowlisted: boolean }> = {}

  async function person(name: string, options: { allowlisted?: boolean; emails?: string[] } = {}) {
    const login = `${name}-${slug.slice(5)}`
    const user = await router.withPlatform(async (tx) => {
      if (options.allowlisted) await allowlist(tx, [login])
      return upsertGitHubUser(tx, { id: randomInt(1, 2 ** 31), login, name: null, avatarUrl: null, emails: options.emails ?? [] })
    })
    users[name] = { id: user.id, login, emails: options.emails ?? [], allowlisted: options.allowlisted ?? false }
  }

  /** One /api/v1 call as `name`'s browser session (or signed out), as the web UI's screens make it. */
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

  const setup = (path = '') => `/api/v1/accounts/${slug}/setup${path}`

  beforeAll(async () => {
    db = await createTestDatabase()
    router = tenantRouter(db.app)
    const keys = await platformKeyService({ kek: webcrypto.getRandomValues(new Uint8Array(32)), kekId: 'test' })
    runtime = {
      router,
      keyring: keyring({ keys, platform: (fn) => router.withPlatform(fn) }),
      provisioner: postgresProvisioner({ admin: db.admin, keys, appRole: db.appRole }),
      origin: 'https://docket.example',
      maxOrgs: 100,
      mailer,
      secureCookies: true,
      limiter: rateLimiter({ store: memoryBucketStore() }),
      refusedAuth: addressLimiter({ limit: 1000, windowMs: 60_000 }),
    } as unknown as Runtime
    await person('owner', { allowlisted: true })
    await person('stranger')
    await person('pat', { emails: ['pat@personal.example'] })
    await person('sam')
  })
  afterAll(() => db?.drop())

  it('steps 1 and 2: signs in first, then makes the account, its owner the one who made it; only from the beta list', async () => {
    expect((await api(null, 'GET', '/api/v1/signup')).status).toBe(401)
    const page = (await api('owner', 'GET', '/api/v1/signup')).body
    expect(page).toMatchObject({ allowlisted: true, full: false, invites: [], ai_cap_usd: expect.any(Number) })

    const refused = await api('stranger', 'POST', '/api/v1/accounts', { name: 'Nope', slug: `nope-${slug}` })
    expect(refused).toMatchObject({ status: 403, body: { error_description: expect.stringContaining('beta list') } })

    expect((await api('owner', 'POST', '/api/v1/accounts', { name: 'Acme Wizard', slug })).status).toBe(201)
    const orgId = (await db.admin.query('SELECT id FROM platform.orgs WHERE slug = $1', [slug])).rows[0].id as string
    expect((await router.withPlatform((tx) => listMembers(tx, orgId))).map((member) => [member.login, member.owner])).toEqual([[users.owner!.login, true]])
  })

  it('step 3: General, where everyone gets Reader unless chosen otherwise, and more spaces; only an admin of the account sets it up', async () => {
    expect((await api('stranger', 'GET', setup())).status).toBe(404)
    const loaded = (await api('owner', 'GET', setup())).body
    expect(loaded).toMatchObject({ everyone: 'reader', spaces: [{ slug: 'general', name: 'General', general: true }] })

    // A name that cannot be a space is shown, and nothing changes.
    const clash = await api('owner', 'PUT', setup('/spaces'), { everyone: 'writer', spaces: ['Legal', 'legal!'] })
    expect(clash).toMatchObject({ status: 400, body: { error_description: expect.stringContaining('Two spaces') } })

    expect(await api('owner', 'PUT', setup('/spaces'), { everyone: 'writer', spaces: ['Engineering', 'Legal', ''] })).toMatchObject({
      status: 200,
      body: { everyone: 'writer', spaces: [{ slug: 'engineering' }, { slug: 'legal' }] },
    })
    const orgId = (await db.admin.query('SELECT id FROM platform.orgs WHERE slug = $1', [slug])).rows[0].id as string
    const spaces = await router.withTenant(orgId, listSpaces)
    expect(spaces.map((each) => each.slug)).toEqual(['general', 'engineering', 'legal'])
    const onGeneral = await router.withPlatform((tx) => listGrants(tx, orgId, { place: spacePlace('general') }))
    expect(onGeneral.filter((grant) => grant.who.kind === 'everyone').map((grant) => grant.role.id)).toEqual(['writer'])

    // Nothing for everyone takes the grant away.
    await api('owner', 'PUT', setup('/spaces'), { everyone: 'none' })
    expect((await router.withPlatform((tx) => listGrants(tx, orgId, { place: spacePlace('general') }))).some((grant) => grant.who.kind === 'everyone')).toBe(false)
    await api('owner', 'PUT', setup('/spaces'), { everyone: 'reader' })
    expect((await api('owner', 'GET', setup())).body.everyone).toBe('reader')
  })

  it('step 4: the same New docket page, from General, which then goes on to step 5', async () => {
    // Step 4 is the web UI's: it opens General's New docket with ?start=1, which once the docket is made
    // (dockets.create) goes on to step 5 (signin.e2e drives it). Here, the docket it makes in General, as dockets.create makes one.
    const orgId = (await db.admin.query('SELECT id FROM platform.orgs WHERE slug = $1', [slug])).rows[0].id as string
    const keys = await runtime.keyring.forOrg(orgId)
    // Outside signing up, New docket makes a docket just the same (and opens its schema): Handbook.
    for (const [name, docketSlug] of [
      ['Payments', 'payments'],
      ['Handbook', 'handbook'],
    ] as const) {
      await router.withTenant(orgId, (tx) =>
        createWorkspace(
          { tx, keys },
          { name, slug: docketSlug, start: { template: 'sdlc' }, spaceId: 'general', publisher: { actor: `user:${users.owner!.id}`, login: users.owner!.login }, requestId: randomUUID() },
        ),
      )
    }
    expect((await router.withTenant(orgId, listWorkspaces)).map((each) => each.slug).sort()).toEqual(['handbook', 'payments'])
  })

  it("step 5: connect an AI client at the account's one MCP address", async () => {
    expect((await api('owner', 'GET', setup())).body.mcp_endpoint).toBe(`https://docket.example/mcp/${slug}`)
  })

  it('step 6: invites one row each, all or none, by link and by email; step 7 lands in the docket’s Chat', async () => {
    const loaded = (await api('owner', 'GET', setup())).body
    expect(loaded.places.map((place: { key: string }) => place.key)).toContain('space:general')
    const payments = `docket:${loaded.dockets.find((each: { slug: string }) => each.slug === 'payments').id}`

    // A row that cannot be an invite sends none of them.
    const bad = await api('owner', 'POST', setup('/invites'), {
      rows: [
        { to: 'pat@corp.example', role: 'reader', place: 'space:general' },
        { to: 'not a login!', role: 'writer', place: payments },
      ],
    })
    expect(bad).toMatchObject({ status: 400, body: { error_description: expect.stringMatching(/^Row 2 \(not a login!\)/) } })
    const orgId = (await db.admin.query('SELECT id FROM platform.orgs WHERE slug = $1', [slug])).rows[0].id as string
    expect(await router.withPlatform((tx) => openInvitesOf(tx, orgId))).toEqual([])

    const sent = await api('owner', 'POST', setup('/invites'), {
      rows: [
        { to: 'pat@corp.example', role: 'reader', place: 'space:general' },
        { to: users.sam!.login, role: 'writer', place: payments },
      ],
    })
    expect(sent.status).toBe(201)
    const invited = sent.body.invited as { to: string; gives: string; link: string; emailed_to: string | null }[]
    expect(invited.map((each) => [each.to, each.gives, each.emailed_to])).toEqual([
      ['pat@corp.example', 'Reader on General (space)', 'pat@corp.example'],
      [`@${users.sam!.login}`, 'Writer on Payments (docket)', null],
    ])
    expect(mailer.sent).toEqual([
      expect.objectContaining({ to: 'pat@corp.example', subject: `@${users.owner!.login} invited you to Acme Wizard on Docket`, text: expect.stringContaining(invited[0]!.link) }),
    ])

    // Pat opens the emailed link signed out, signs in as whoever GitHub knows them by, and joins.
    const link = invited[0]!.link.split('/invite/')[1]!
    const signedOut = await api(null, 'GET', `/api/v1/invite-links/${link}`)
    expect(signedOut.body).toMatchObject({ signed_in: false, invite: { account_name: 'Acme Wizard', gives: 'Reader on General (space)', state: 'open', mine: false } })
    expect((await api('pat', 'GET', `/api/v1/invite-links/${link}`)).body.invite.mine).toBe(true)
    expect(await api('pat', 'POST', `/api/v1/invite-links/${link}/accept`)).toMatchObject({ status: 200, body: { landing: `/a/${slug}/s/general` } })
    expect((await router.withPlatform((tx) => listMembers(tx, orgId))).map((member) => member.login)).toContain(users.pat!.login)
    // It worked once.
    expect((await api('stranger', 'POST', `/api/v1/invite-links/${link}/accept`)).status).toBe(404)
    expect((await api('stranger', 'GET', `/api/v1/invite-links/${link}`)).body.invite.state).toBe('accepted')

    // An invite to a login is that login's: anyone else holding its link is refused, and Sam lands in the docket.
    const samLink = invited[1]!.link.split('/invite/')[1]!
    expect((await api('stranger', 'GET', `/api/v1/invite-links/${samLink}`)).body.invite.mine).toBe(false)
    expect((await api('stranger', 'POST', `/api/v1/invite-links/${samLink}/accept`)).status).toBe(403)
    expect(await api('sam', 'POST', `/api/v1/invite-links/${samLink}/accept`)).toMatchObject({ status: 200, body: { landing: `/a/${slug}/d/payments/overview` } })
    // A link that is not one opens nothing.
    expect((await api(null, 'GET', '/api/v1/invite-links/nonsense')).status).toBe(400)
    expect((await api(null, 'GET', `/api/v1/invite-links/dki_${'x'.repeat(32)}`)).status).toBe(404)
    const dockets = await router.withTenant(orgId, listWorkspaces)
    expect(dockets.map((each) => each.slug).sort()).toEqual(['handbook', 'payments'])
  })

  it('lets an open invite skip ahead: accepted on the account step, it lands in its account', async () => {
    const orgId = (await db.admin.query('SELECT id FROM platform.orgs WHERE slug = $1', [slug])).rows[0].id as string
    await api('owner', 'POST', setup('/invites'), { rows: [{ to: users.stranger!.login, role: 'reader', place: 'account' }] })
    const page = (await api('stranger', 'GET', '/api/v1/signup')).body
    expect(page.allowlisted).toBe(false)
    expect(page.invites).toEqual([expect.objectContaining({ account_name: 'Acme Wizard', gives: 'Reader on Acme Wizard (the whole account)' })])
    expect(await api('stranger', 'POST', `/api/v1/me/invites/${page.invites[0].id}/accept`)).toMatchObject({ status: 200, body: { landing: `/a/${slug}` } })
    expect((await router.withPlatform((tx) => listMembers(tx, orgId))).map((member) => member.login)).toContain(users.stranger!.login)
    // A member who is not an admin of the whole account does not set it up.
    expect((await api('stranger', 'GET', setup())).status).toBe(403)
    expect((await api('stranger', 'POST', setup('/invites'), { rows: [{ to: 'someone', role: 'reader', place: 'account' }] })).status).toBe(403)
  })
})
