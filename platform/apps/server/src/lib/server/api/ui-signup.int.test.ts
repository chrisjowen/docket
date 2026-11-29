// SPDX-License-Identifier: AGPL-3.0-only
import { randomInt, randomUUID, webcrypto } from 'node:crypto'

import { keyring, listSpaces, listWorkspaces } from '@docket/platform-canonical-store'
import { platformKeyService } from '@docket/platform-keys'
import { createWorkspace } from '@docket/platform-ontology-service'
import { memoryBucketStore, rateLimiter } from '@docket/platform-limits'
import { postgresProvisioner } from '@docket/platform-provisioner'
import { aiCaps, capOf, configureAiAllowance, setCap } from '@docket/platform-ai'
import {
  LIMITS,
  allowlist,
  configureLimits,
  listGrants,
  listMembers,
  openInvitesOf,
  spacePlace,
  tenantRouter,
  upsertGitHubUser,
  type TenantRouter,
} from '@docket/platform-tenancy'
import { TEST_PG_URL, createTestDatabase, type TestDatabase } from '@docket/platform-tenancy/testing'
import type { RequestEvent } from '@sveltejs/kit'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { memoryMailer } from '../mail'
import { rateLimiter as addressLimiter } from '../rate-limit'
import type { Runtime } from '../runtime'

let runtime: Runtime

/** The free limits, as Docket Cloud sets them. */
const FREE = {
  DOCKET_SIGNUP: 'open',
  DOCKET_ACCOUNT_SEATS: '3',
  DOCKET_ACCOUNT_DOCKETS: '1',
  DOCKET_DOCUMENTS_PER_DOCKET: '1000',
  DOCKET_AI_MONTHLY_USD: '0.50',
  DOCKET_AI_TIER: 'free',
}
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
      // Invite-only, as a closed server is; the open sign-up tests below open it.
      signupOpen: false,
      platformAdmins: new Set<string>(),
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

  it('steps 1 and 2: signs in first, then makes the account, its owner the one who made it; on an invite-only server only from its list', async () => {
    expect((await api(null, 'GET', '/api/v1/signup')).status).toBe(401)
    const page = (await api('owner', 'GET', '/api/v1/signup')).body
    expect(page).toMatchObject({ allowlisted: true, full: false, invites: [], ai_cap_usd: expect.any(Number) })

    const refused = await api('stranger', 'POST', '/api/v1/accounts', { name: 'Nope', slug: `nope-${slug}` })
    expect(refused).toMatchObject({ status: 403, body: { error_description: expect.stringContaining('This server is invite-only') } })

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

  describe('open sign-up, with the free limits', () => {
    // The server as Docket Cloud runs it: sign-up open, and every account held to the free limits.
    beforeAll(() => {
      configureLimits(FREE)
      configureAiAllowance(FREE)
      runtime.signupOpen = true
      runtime.maxOrgs = LIMITS.orgs
      runtime.cognee = true
      // A docket's Settings tab reads the account's cap.
      runtime.caps = aiCaps({ platform: (fn) => router.withPlatform(fn), notifyOwners: async () => undefined })
    })
    const free = `free-${slug.slice(5)}`
    const acct = (path = '') => `/api/v1/accounts/${free}${path}`

    it('lets anyone signed in create an account, with no list, and says what a free account gets', async () => {
      await person('newcomer')
      const page = (await api('newcomer', 'GET', '/api/v1/signup')).body
      expect(page).toMatchObject({
        allowlisted: true,
        full: false,
        limit: 200,
        owns_max: false,
        limits: { accounts_per_person: 1, seats: 3, dockets: 1, documents_per_docket: 1000, ai_tier: 'free' },
        ai_cap_usd: 0.5,
      })
      expect(await api('newcomer', 'POST', '/api/v1/accounts', { name: 'Free Co', slug: free })).toMatchObject({ status: 201 })
      const orgId = (await db.admin.query('SELECT id FROM platform.orgs WHERE slug = $1', [free])).rows[0].id as string
      expect((await router.withPlatform((tx) => listMembers(tx, orgId))).map((member) => [member.login, member.owner])).toEqual([[users.newcomer!.login, true]])
    })

    it('holds a free account to one docket and three seats, saying which limit was hit and what makes room', async () => {
      expect(await api('newcomer', 'POST', acct('/dockets'), { space: 'general', name: 'First', template: 'blank' })).toMatchObject({ status: 201 })
      expect(await api('newcomer', 'POST', acct('/dockets'), { space: 'general', name: 'Second', template: 'blank' })).toMatchObject({
        status: 403,
        body: { error_description: 'This account is at its limit of 1 docket. Delete one to make room for another.' },
      })
      // The owner takes one seat of three: two invites fit, a third does not.
      for (const to of ['one@example.com', 'two@example.com']) {
        expect((await api('newcomer', 'POST', acct('/invites'), { to, place: 'account', role: 'reader' })).status, to).toBe(201)
      }
      expect(await api('newcomer', 'POST', acct('/invites'), { to: 'three@example.com', place: 'account', role: 'reader' })).toMatchObject({
        status: 403,
        body: {
          error_description: 'This account is at its limit of 3 seats, counting people, system accounts and open invites. Remove someone or revoke an invite to make room.',
        },
      })
    })

    it('gives a free account $0.50 of AI a month on the cheap model, with enrichment and cognee off', async () => {
      expect(await api('newcomer', 'PATCH', acct('/settings'), { monthly_cap_usd: 5 })).toMatchObject({
        status: 400,
        body: { error_description: 'The AI allowance for free accounts is $0.50 a month, so the cap can be at most that.' },
      })
      expect((await api('newcomer', 'PATCH', acct('/settings'), { monthly_cap_usd: 0.25 })).status).toBe(200)
      // Every use runs on the cheap model; another is not on the list.
      const settings = (await api('newcomer', 'GET', acct('/settings'))).body
      expect(JSON.stringify(settings)).toContain('anthropic/claude-haiku-5.5')
      expect(JSON.stringify(settings)).not.toContain('claude-sonnet')
      expect(await api('newcomer', 'PATCH', acct('/settings'), { models: { synthesis: 'anthropic/claude-sonnet-5.5' } })).toMatchObject({ status: 400 })
      expect(await api('newcomer', 'PATCH', acct('/dockets/first/settings'), { enrichment: { enabled: true } })).toMatchObject({
        status: 403,
        body: {
          error_description:
            'Enrichment (and the consolidation that follows it) is off for free accounts: it runs AI in the background, more than the free allowance of $0.50 a month covers.',
        },
      })
      expect(await api('newcomer', 'PATCH', acct('/dockets/first/settings'), { cognee: { enabled: true } })).toMatchObject({
        status: 403,
        body: { error_description: expect.stringMatching(/^cognee is off for free accounts/) },
      })
      // The docket's Settings tab says so before anyone tries.
      expect((await api('newcomer', 'GET', acct('/dockets/first/settings/overview'))).body).toMatchObject({
        enrichment: { enabled: false, unavailable: expect.stringMatching(/^Enrichment \(and the consolidation that follows it\) is off for free accounts/) },
        cognee: { enabled: false, unavailable: expect.stringMatching(/^cognee is off for free accounts/) },
      })
    })

    it('keeps everything an account already past a limit has, and refuses only something new', async () => {
      // Acme Wizard, made before: two dockets, its owner and Pat, Sam and the stranger, and a $20 cap of its own.
      const orgId = (await db.admin.query('SELECT id FROM platform.orgs WHERE slug = $1', [slug])).rows[0].id as string
      configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '20', DOCKET_AI_MAX_MONTHLY_USD: '100' })
      await router.withPlatform((tx) => setCap(tx, orgId, 20, users.owner!.id))
      configureAiAllowance(FREE)
      const before = await router.withPlatform((tx) => listMembers(tx, orgId))
      expect(before.length).toBeGreaterThan(3)
      expect((await router.withTenant(orgId, listWorkspaces)).length).toBe(2)

      // Everything it has stays, and works.
      expect((await api('owner', 'GET', `/api/v1/accounts/${slug}/dockets/payments`)).status).toBe(200)
      expect((await router.withPlatform((tx) => listMembers(tx, orgId))).length).toBe(before.length)
      expect(await router.withPlatform((tx) => capOf(tx, orgId))).toBe(20)
      // Nothing new past a limit.
      expect(await api('owner', 'POST', `/api/v1/accounts/${slug}/dockets`, { space: 'general', name: 'Third', template: 'blank' })).toMatchObject({
        status: 403,
        body: { error_description: 'This account is at its limit of 1 docket. Delete one to make room for another.' },
      })
      expect(await api('owner', 'POST', `/api/v1/accounts/${slug}/invites`, { to: 'late@example.com', place: 'account', role: 'reader' })).toMatchObject({
        status: 403,
        body: { error_description: expect.stringMatching(/^This account is at its limit of 3 seats/) },
      })
      expect((await router.withTenant(orgId, listWorkspaces)).length).toBe(2)
    })

    it('lets each person own one account: a second is refused, in plain words, and signing up says so first', async () => {
      expect((await api('newcomer', 'GET', '/api/v1/signup')).body).toMatchObject({ owns_max: true, limits: { accounts_per_person: 1 } })
      expect(await api('newcomer', 'POST', '/api/v1/accounts', { name: 'Second Co', slug: `second-${slug.slice(5)}` })).toMatchObject({
        status: 403,
        body: { error_description: 'Each person may own 1 account here, and you already own one. Delete one first, or ask someone to invite you to theirs instead.' },
      })
      expect((await db.admin.query('SELECT 1 FROM platform.orgs WHERE slug = $1', [`second-${slug.slice(5)}`])).rowCount).toBe(0)
    })

    it('leaves someone who already owns more untouched, and gives the platform admins no such limit', async () => {
      // Sam owns two accounts, made while more were allowed.
      configureLimits({ ...FREE, DOCKET_ACCOUNTS_PER_PERSON: '5' })
      for (const made of ['sam-one', 'sam-two']) expect((await api('sam', 'POST', '/api/v1/accounts', { name: made, slug: `${made}-${slug.slice(5)}` })).status).toBe(201)
      configureLimits(FREE)
      for (const made of ['sam-one', 'sam-two']) expect((await api('sam', 'GET', `/api/v1/accounts/${made}-${slug.slice(5)}`)).status, made).toBe(200)
      expect((await api('sam', 'POST', '/api/v1/accounts', { name: 'Sam three', slug: `sam-three-${slug.slice(5)}` })).status).toBe(403)
      // A platform admin makes as many as they need.
      runtime.platformAdmins = new Set([users.newcomer!.login])
      try {
        expect((await api('newcomer', 'GET', '/api/v1/signup')).body).toMatchObject({ owns_max: false, limits: { accounts_per_person: null } })
        expect((await api('newcomer', 'POST', '/api/v1/accounts', { name: 'Admin Co', slug: `admin-${slug.slice(5)}` })).status).toBe(201)
      } finally {
        runtime.platformAdmins = new Set()
      }
    })

    it('holds the platform to 200 accounts, and says so plainly once it is full', async () => {
      const { rows } = await db.admin.query<{ count: string }>("SELECT count(*) FROM platform.orgs WHERE status <> 'deleted'")
      const filler = Array.from({ length: 200 - Number(rows[0]!.count) }, (_, index) => `filler-${index}-${slug.slice(5)}`)
      await db.admin.query(
        `INSERT INTO platform.orgs (id, slug, name, created_by, status)
         SELECT 'f' || md5(s), s, s, $2, 'active' FROM unnest($1::text[]) s`,
        [filler, users.owner!.id],
      )
      expect((await api('newcomer', 'GET', '/api/v1/signup')).body).toMatchObject({ full: true, limit: 200 })
      expect(await api('newcomer', 'POST', '/api/v1/accounts', { name: 'One too many', slug: `late-${slug.slice(5)}` })).toMatchObject({
        status: 403,
        body: { error_description: "Docket isn't taking new accounts right now: it is at its limit of 200 accounts. Please try again later." },
      })
      await db.admin.query('DELETE FROM platform.orgs WHERE slug = ANY($1::text[])', [filler])
    })
  })
})
