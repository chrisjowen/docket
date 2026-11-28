// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto'

import { createSession, tokenResolver } from '@docket/platform-auth'
import { hashContent } from '@docket/platform-canonical-store'
import { joinWaitlistWithGitHub, upsertGitHubUser } from '@docket/platform-tenancy'
import { TEST_PG_URL } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryMailer } from '../mail'
import type { Runtime } from '../runtime'
import { uiFixture, type Body, type UiFixture } from './ui-harness'

let runtime: Runtime
vi.mock('../runtime', () => ({ getRuntime: () => runtime, initRuntime: () => undefined, RuntimeUnavailable: class extends Error {} }))
// Loading the app's hooks and the API, and making the account, takes longer than a test's default when suites run together.
vi.setConfig({ hookTimeout: 120_000 })

/**
 * The `/api/v1` operations the web UI calls to draw the account's own pages -
 * Users, its spaces, roles, system accounts, tokens, templates, settings and
 * audit log - with a browser session and with tokens, each answer checked
 * against its published schema and every refusal the server's page made made
 * the same way.
 */
describe.skipIf(!TEST_PG_URL)("the web UI's account pages over /api/v1", () => {
  let f: UiFixture

  beforeAll(async () => {
    f = await uiFixture(async () => ({ handle: (await import('../../../hooks.server')).handle as never, handleApiV1: (await import('./v1')).handleApiV1 }))
    runtime = f.runtime
    // Admin of main alone: manages access there, and nowhere else; and a member with an email.
    await f.member('lead', null, { onMain: 'admin' })
    await f.member('carol', null, { email: 'carol@example.com' })
  })
  beforeEach(() => f.reset())
  afterAll(() => f?.org.drop())

  describe('Users', () => {
    // As the Users page's own test did (it drove the page's server, which is gone).
    it("shows a docket-only manager only the invites for places they manage, and no other member's email", async () => {
      expect((await f.api(f.as('owner'), 'POST', f.acct('/invites'), { to: 'wide-target', role: 'writer', place: 'account' })).status).toBe(201)
      expect((await f.api(f.as('lead'), 'POST', f.acct('/invites'), { to: 'main-target', role: 'writer', place: 'docket:main' })).status).toBe(201)
      // A docket's admin invites to that docket only.
      expect(await f.api(f.as('lead'), 'POST', f.acct('/invites'), { to: 'nope-target', role: 'writer', place: 'account' })).toMatchObject({ status: 403 })

      const asLead = await f.api(f.as('lead'), 'GET', f.acct('/members/overview'))
      expect(asLead.status).toBe(200)
      f.conforms('members.overview', asLead.body)
      expect(asLead.body.invites.map((invite: Body) => invite.githubLogin)).toEqual(['main-target'])
      expect(asLead.body.people.find((person: Body) => person.login === f.logins.carol)?.email).toBeNull()
      expect(asLead.body).toMatchObject({ manage: true, manageAccount: false, invitePlaces: [{ key: 'docket:main' }] })

      const asOwner = await f.api(f.as('owner'), 'GET', f.acct('/members/overview'))
      expect(asOwner.body.invites.map((invite: Body) => invite.githubLogin).sort()).toEqual(['main-target', 'wide-target'])
      expect(asOwner.body.people.find((person: Body) => person.login === f.logins.carol)?.email).toBe('carol@example.com')
      // Places are named as the API names them, so the page's forms post what grants.create takes.
      expect(asOwner.body.invitePlaces.map((place: Body) => place.key)).toEqual(expect.arrayContaining(['account', 'space:general', 'docket:main', 'docket:other']))
      expect(asOwner.body.people.find((person: Body) => person.login === f.logins.lead)?.grants).toEqual([expect.objectContaining({ place: expect.objectContaining({ key: 'docket:main' }) })])
    })

    it('members.remove: the Users page removes someone, and the next request of theirs answers as if the account did not exist', async () => {
      await f.member('leaving', 'reader')
      expect((await f.api(f.as('leaving'), 'GET', f.acct('/navigation'))).status).toBe(200)
      expect(await f.api(f.as('writer'), 'DELETE', f.acct(`/members/${f.ids.leaving}`))).toMatchObject({ status: 403 })
      expect((await f.api(f.as('owner'), 'DELETE', f.acct(`/members/${f.ids.leaving}`))).status).toBe(204)
      expect(await f.api(f.as('leaving'), 'GET', f.acct('/navigation'))).toMatchObject({ status: 404 })
      const events = (await f.api(f.as('owner'), 'GET', f.acct('/audit?action=api.members.remove'))).body.events as Body[]
      expect(events.find((event) => event.outcome === 'ok')).toMatchObject({ actor: `user:${f.ids.owner}`, target: [`user:${f.ids.leaving}`] })
    })

    it('is for members who are not guests: a guest, an outsider and the signed-out are refused', async () => {
      expect(await f.api(f.as('guest'), 'GET', f.acct('/members/overview'))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('outsider'), 'GET', f.acct('/members/overview'))).toMatchObject({ status: 404 })
      expect(await f.api(null, 'GET', f.acct('/members/overview'))).toMatchObject({ status: 401 })
      const writer = await f.api(f.as('writer'), 'GET', f.acct('/members/overview'))
      expect(writer).toMatchObject({ status: 200, body: { manage: false, invites: [], invitePlaces: [] } })
      // The Users page is the browser's: never a token or connection, one limited to some dockets least of all.
      for (const token of ['writer', 'writerMain', 'writerOAuth', 'admin']) {
        expect(await f.api(f.bearer(token), 'GET', f.acct('/members/overview')), token).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      }
    })

    it("never shows the address on file of someone invited by GitHub login, and shows an invite's own address", async () => {
      runtime.mailer = memoryMailer()
      const login = `onfile${f.org.orgId.slice(0, 6)}`
      const secret = `${login}@private.example`
      await f.org.router.withPlatform((tx) => upsertGitHubUser(tx, { id: 6_000_101, login, name: null, avatarUrl: null, emails: [secret] }))
      const byLogin = await f.api(f.as('lead'), 'POST', f.acct('/invites'), { to: login, role: 'reader', place: 'docket:main' })
      expect(byLogin).toMatchObject({ status: 201, body: { emailed: true, emailed_to: null } })
      expect(await f.api(f.as('lead'), 'POST', f.acct('/invites'), { to: 'shown@example.com', role: 'reader', place: 'docket:main' })).toMatchObject({ status: 201 })

      for (const name of ['lead', 'owner']) {
        const page = await f.api(f.as(name), 'GET', f.acct('/members/overview'))
        expect(JSON.stringify(page.body), name).not.toContain(secret)
        expect(page.body.invites.find((invite: Body) => invite.githubLogin === login), name).toMatchObject({ emailed: true, emailedTo: null })
        expect(page.body.invites.find((invite: Body) => invite.email === 'shown@example.com'), name).toMatchObject({ emailed: true, emailedTo: 'shown@example.com' })
      }
    })
  })

  // As Settings › System accounts' own test did (it drove the pages' server, which is gone).
  describe('Settings › System accounts', () => {
    const resolver = () => tokenResolver({ platform: (fn) => f.org.router.withPlatform(fn) })
    const resource = (workspaceId: string, docket: string) => ({ orgId: f.org.orgId, workspaceId, url: `https://docket.example/mcp/${f.slug()}/${docket}` })
    const create = (who: string, name: string, place: string, role = 'writer') =>
      f.api(f.as(who), 'POST', f.acct('/system-accounts'), { name, description: 'Actions', grants: [{ place, role }] })

    it('is for those who manage system accounts or access somewhere: a writer is refused', async () => {
      expect(await f.api(f.as('writer'), 'GET', f.acct('/system-accounts/overview'))).toMatchObject({ status: 403 })
    })

    it('makes a system account with no person acting for it, issues it a narrowed token, and tells the owners before it expires', async () => {
      const made = await create('admin', 'github-sync', 'account')
      expect(made.status).toBe(201)
      const id = made.body.id as string
      const { rows } = await f.org.db.admin.query('SELECT kind, accountable_user_id, created_by FROM platform.users WHERE id = $1', [id])
      expect(rows).toEqual([{ kind: 'service', accountable_user_id: null, created_by: f.ids.admin }])

      const shown = await f.api(f.as('admin'), 'GET', f.acct(`/system-accounts/${id}/overview?created=1`))
      expect(shown.status).toBe(200)
      f.conforms('system-accounts.detail', shown.body)
      expect(shown.body).toMatchObject({ created: true, mayChange: true, account: { name: 'github-sync', access: expect.stringMatching(/^Writer on .+ \(the whole account\)$/) } })
      expect(shown.body.reachable.map((docket: Body) => docket.slug).sort()).toEqual(['main', 'other'])

      const minted = await f.api(f.as('admin'), 'POST', f.acct(`/system-accounts/${id}/tokens`), { name: 'actions', days: 10, read_only: true, dockets: ['main'] })
      expect(minted.body.token).toMatch(/^dkt_sys_/)
      expect(await resolver().resolveBearer(minted.body.token, resource(f.main, 'main'))).toMatchObject({ userId: id, readOnly: true, credentialName: 'actions' })
      expect(await resolver().resolveBearer(minted.body.token, resource(f.other, 'other'))).toBeNull()
      // A year at most.
      expect(await f.api(f.as('admin'), 'POST', f.acct(`/system-accounts/${id}/tokens`), { name: 'long', days: 366 })).toMatchObject({ status: 400 })

      // Owners get the notice, in the sidebar and on the page; an admin who is not an owner does not get the sidebar's.
      expect((await f.api(f.as('owner'), 'GET', f.acct('/navigation'))).body.token_notices).toEqual({ expiring: 1, expired: 0 })
      expect((await f.api(f.as('admin'), 'GET', f.acct('/navigation'))).body.token_notices.expiring).toBe(0)
      const listed = await f.api(f.as('owner'), 'GET', f.acct('/system-accounts/overview'))
      f.conforms('system-accounts.overview', listed.body)
      expect(listed.body.notices).toEqual([expect.objectContaining({ account: 'github-sync', name: 'actions' })])

      // Renamed and described; revoking ends it; removing the account ends the rest.
      const tokenId = (await f.api(f.as('admin'), 'GET', f.acct(`/system-accounts/${id}/overview`))).body.tokens[0].id as string
      expect((await f.api(f.as('admin'), 'PATCH', f.acct(`/system-accounts/${id}/tokens/${tokenId}`), { name: 'ci' })).status).toBe(204)
      expect((await f.api(f.as('admin'), 'PATCH', f.acct(`/system-accounts/${id}`), { description: 'GitHub Actions' })).status).toBe(204)
      expect((await f.api(f.as('admin'), 'GET', f.acct(`/system-accounts/${id}/overview`))).body).toMatchObject({ account: { description: 'GitHub Actions' }, tokens: [{ name: 'ci' }] })
      expect((await f.api(f.as('admin'), 'DELETE', f.acct(`/system-accounts/${id}/tokens/${tokenId}`))).status).toBe(204)
      expect(await resolver().resolveBearer(minted.body.token, resource(f.main, 'main'))).toBeNull()
      expect((await f.api(f.as('admin'), 'DELETE', f.acct(`/system-accounts/${id}`))).status).toBe(204)
      expect((await f.org.db.admin.query('SELECT 1 FROM platform.users WHERE id = $1', [id])).rows).toEqual([])
    })

    it("lets a docket's admin make one that reaches that docket only, and never more than they hold", async () => {
      const offered = await f.api(f.as('lead'), 'GET', f.acct('/system-accounts/overview'))
      expect(offered.body.places.map((place: Body) => place.key)).toEqual(['docket:main'])
      expect(await create('lead', 'too-wide', 'account', 'reader')).toMatchObject({ status: 403 })
      const made = await create('lead', 'main-sync', 'docket:main')
      expect(made.status).toBe(201)
      const shown = await f.api(f.as('lead'), 'GET', f.acct(`/system-accounts/${made.body.id}/overview`))
      expect(shown.body.reachable.map((docket: Body) => docket.slug)).toEqual(['main'])
      expect(shown.body.mayChange).toBe(true)
      // Giving it the other docket is refused: the lead manages nothing there.
      expect(await f.api(f.as('lead'), 'POST', f.acct('/grants'), { who: made.body.id, place: 'docket:other', role: 'reader' })).toMatchObject({ status: 403 })
    })

    it('hides a system account from a manager whose docket it does not reach, and answers 404 for its page', async () => {
      await f.member('faraway', null)
      await f.org.db.admin.query('INSERT INTO platform.grants (id, org_id, principal_id, place_kind, place_id, role_id) VALUES ($1, $2, $3, $4, $5, $6)', [
        `g_${randomUUID()}`,
        f.org.orgId,
        f.ids.faraway,
        'docket',
        f.other,
        'admin',
      ])
      const made = await create('lead', 'main-reach', 'docket:main')
      const id = made.body.id as string
      expect((await f.api(f.as('faraway'), 'GET', f.acct('/system-accounts/overview'))).body.accounts.map((account: Body) => account.id)).not.toContain(id)
      expect(await f.api(f.as('faraway'), 'GET', f.acct(`/system-accounts/${id}/overview`))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('faraway'), 'PATCH', f.acct(`/system-accounts/${id}`), { description: 'x' })).toMatchObject({ status: 404 })
      expect((await f.api(f.as('lead'), 'GET', f.acct('/system-accounts/overview'))).body.accounts.map((account: Body) => account.id)).toContain(id)
      expect(await f.api(f.as('lead'), 'GET', f.acct(`/system-accounts/${id}/overview`))).toMatchObject({ status: 200, body: { account: { id } } })
    })
  })

  describe('the casebook', () => {
    it('accounts.casebook: every docket the caller reads, with its filings by month', async () => {
      const writer = await f.api(f.as('writer'), 'GET', f.acct('/casebook'))
      expect(writer.status).toBe(200)
      f.conforms('accounts.casebook', writer.body)
      expect(writer.body.casebook.map((row: Body) => row.slug).sort()).toEqual(expect.arrayContaining(['main', 'other']))
      expect(writer.body.members).toBeGreaterThan(3)
      expect(writer.body.casebook[0].filings.length).toBe(12)
      // A guest's holds only the docket they read; someone who reads none gets an empty casebook.
      expect((await f.api(f.as('guest'), 'GET', f.acct('/casebook'))).body.casebook.map((row: Body) => row.slug)).toEqual(['main'])
      expect((await f.api(f.as('nobody'), 'GET', f.acct('/casebook'))).body.casebook).toEqual([])
      expect(await f.api(f.as('outsider'), 'GET', f.acct('/casebook'))).toMatchObject({ status: 404 })
    })
  })

  describe('Ask', () => {
    it('chats.overview: the dockets the caller may ask, their chats, and a Chat tab fixed to its docket', async () => {
      const writer = await f.api(f.as('writer'), 'GET', f.acct('/ask'))
      expect(writer.status).toBe(200)
      f.conforms('chats.overview', writer.body)
      expect(writer.body.workspaces.map((each: Body) => each.slug).sort()).toEqual(expect.arrayContaining(['main', 'other']))
      expect(writer.body).toMatchObject({ docket: null, mode: 'chat', chats: [], chat: null, moved: null })
      // The address's scope is the one to remember; a Chat tab asks its docket alone.
      expect((await f.api(f.as('writer'), 'GET', f.acct('/ask?ws=main'))).body).toMatchObject({ selected: ['main'], remember: expect.any(String) })
      expect((await f.api(f.as('writer'), 'GET', f.acct('/ask?docket=main'))).body).toMatchObject({ docket: { slug: 'main' }, selected: ['main'] })
      // A guest is offered only what they read; a docket they do not see, or a chat not theirs, is not found.
      expect((await f.api(f.as('guest'), 'GET', f.acct('/ask'))).body.workspaces.map((each: Body) => each.slug)).toEqual(['main'])
      expect(await f.api(f.as('guest'), 'GET', f.acct('/ask?docket=other'))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('writer'), 'GET', f.acct('/ask?chat=00000000-0000-0000-0000-000000000000'))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('nobody'), 'GET', f.acct('/ask'))).toMatchObject({ status: 403 })
      // A member's chats are theirs in their browser: never read by a token or connection, one limited to some dockets least of all.
      for (const token of ['writer', 'writerMain', 'writerOAuth']) {
        expect(await f.api(f.bearer(token), 'GET', f.acct('/ask')), token).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      }
    })

    it('chats.ask: a stream from your own session, saying why there is no answer', async () => {
      const asked = await f.api(f.as('writer'), 'POST', f.acct('/ask'), { question: '  ', ws: ['main'] })
      expect(asked.headers.get('content-type')).toMatch(/^application\/x-ndjson/)
      expect(asked).toMatchObject({ status: 200, body: { type: 'problem', status: 400, problem: 'Ask something: the question is empty.' } })
      expect((await f.api(f.as('writer'), 'POST', f.acct('/ask'), { question: 'Who?', ws: [] })).body).toMatchObject({ type: 'problem', problem: 'Choose at least one docket to ask.' })
      // Never a token; never without the session's CSRF token; never in another account.
      expect(await f.api(f.bearer('writer'), 'POST', f.acct('/ask'), { question: 'Who?', ws: ['main'] })).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      expect(await f.api(f.as('writer'), 'POST', f.acct('/ask'), { question: 'Who?', ws: ['main'] }, { csrf: false })).toMatchObject({ status: 403, body: { error: 'csrf' } })
      expect(await f.api(f.as('outsider'), 'POST', f.acct('/ask'), { question: 'Who?', ws: ['main'] })).toMatchObject({ status: 404 })
      expect(await f.api(f.as('writer'), 'DELETE', f.acct('/chats/00000000-0000-0000-0000-000000000000'))).toMatchObject({ status: 404 })
    })
  })

  describe('the home page', () => {
    // As the home page's own actions did (it was the server's): your invites, accepted into the account or declined.
    it('lists the invites waiting for you, and lets you accept or decline them, by your own session', async () => {
      // Someone not yet in the account, signed in.
      const login = `joiner${f.org.orgId.slice(0, 6)}`
      const joiner = await f.org.router.withPlatform((tx) => upsertGitHubUser(tx, { id: 6_000_001, login, name: null, avatarUrl: null, emails: [] }))
      f.sessions.joiner = (await f.org.router.withPlatform((tx) => createSession(tx, { userId: joiner.id, ip: null, userAgent: null }))).id
      const made = await f.api(f.as('owner'), 'POST', f.acct('/invites'), { to: login, role: 'writer', place: 'account' })
      expect(made.status).toBe(201)
      const listed = await f.api(f.as('joiner'), 'GET', '/api/v1/me/invites')
      f.conforms('me.invites.list', listed.body)
      expect(listed.body.invites).toEqual([expect.objectContaining({ id: made.body.id, account: { name: expect.any(String), slug: f.slug() }, role: 'Writer' })])
      // Never by a token, and never someone else's.
      expect((await f.api(f.bearer('admin'), 'GET', '/api/v1/me/invites')).status).toBe(403)
      expect(await f.api(f.as('writer'), 'POST', `/api/v1/me/invites/${made.body.id}/accept`)).toMatchObject({ status: 404, body: { error: 'not_found' } })
      const joined = await f.api(f.as('joiner'), 'POST', `/api/v1/me/invites/${made.body.id}/accept`)
      expect(joined).toMatchObject({ status: 200, body: { account: f.slug(), landing: `/a/${f.slug()}` } })
      expect((await f.api(f.as('joiner'), 'GET', '/api/v1/me/invites')).body.invites).toEqual([])
    })
  })

  describe("the operator console's waitlist", () => {
    // As the waitlist page's own test did (it drove the page's server, which is gone): its operators alone.
    it('lists the beta waitlist and lets an entry in, for a platform operator alone', async () => {
      runtime.maxOrgs = 8
      const login = `wait${f.org.orgId.slice(0, 6)}`
      const joined = await f.org.router.withPlatform((tx) => joinWaitlistWithGitHub(tx, { id: 7_000_001, login, name: null, avatarUrl: null, emails: [`${login}@example.com`] }))
      for (const name of ['owner', 'writer']) expect((await f.api(f.as(name), 'GET', '/api/v1/operator/waitlist')).status, name).toBe(403)
      // The operator's own token is refused too: their browser session only.
      expect((await f.api(f.bearer('admin'), 'GET', '/api/v1/operator/waitlist')).status).toBe(403)

      const listed = await f.api(f.as('admin'), 'GET', '/api/v1/operator/waitlist')
      expect(listed.status).toBe(200)
      f.conforms('operator.waitlist.list', listed.body)
      expect(listed.body.entries).toContainEqual(expect.objectContaining({ id: joined.id, github_login: login, status: 'waiting' }))

      expect((await f.api(f.as('owner'), 'POST', `/api/v1/operator/waitlist/${joined.id}/invite`)).status).toBe(403)
      const invited = await f.api(f.as('admin'), 'POST', `/api/v1/operator/waitlist/${joined.id}/invite`)
      expect(invited).toMatchObject({ status: 200, body: { github_login: login } })
      const after = await f.api(f.as('admin'), 'GET', '/api/v1/operator/waitlist?status=invited')
      expect(after.body.entries).toContainEqual(expect.objectContaining({ id: joined.id, status: 'invited', allowlisted: true }))
      // Letting it in twice is refused.
      expect((await f.api(f.as('admin'), 'POST', `/api/v1/operator/waitlist/${joined.id}/invite`)).status).toBe(409)
    })
  })

  describe('the audit log', () => {
    it("audit.overview: everyone's entries and the chain's verdict for whoever sees audit, their own for anyone else who reads", async () => {
      // Something of the writer's own in the log.
      await f.api(f.as('writer'), 'GET', f.acct('/dockets/main'))
      const owner = await f.api(f.as('owner'), 'GET', f.acct('/audit/overview'))
      expect(owner.status).toBe(200)
      f.conforms('audit.overview', owner.body)
      expect(owner.body).toMatchObject({ full: true, verdict: { ok: true }, request: null })
      expect(new Set((owner.body.events as Body[]).map((event) => event.actor)).size).toBeGreaterThan(1)
      const writer = await f.api(f.as('writer'), 'GET', f.acct('/audit/overview'))
      expect(writer.body).toMatchObject({ full: false, verdict: null })
      expect((writer.body.events as Body[]).every((event) => event.actor === `@${f.logins.writer}`)).toBe(true)
      expect((writer.body.events as Body[]).length).toBeGreaterThan(0)
      // One request's entries, as an activity entry links to them.
      const one = owner.body.events[0] as Body
      const requestId = (await f.api(f.as('owner'), 'GET', f.acct('/audit?limit=1'))).body.events[0].request_id as string
      expect((await f.api(f.as('owner'), 'GET', f.acct(`/audit/overview?request=${requestId}`))).body).toMatchObject({ request: requestId })
      expect(one.id).toEqual(expect.any(String))
      // Whoever reads nothing in the account is refused; an outsider is not told it exists.
      expect(await f.api(f.as('nobody'), 'GET', f.acct('/audit/overview'))).toMatchObject({ status: 403 })
      expect(await f.api(f.as('outsider'), 'GET', f.acct('/audit/overview'))).toMatchObject({ status: 404 })
      // The audit log page is the browser's: never a token or connection.
      for (const token of ['writer', 'writerMain', 'writerOAuth', 'admin']) {
        expect(await f.api(f.bearer(token), 'GET', f.acct('/audit/overview')), token).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      }
    })
  })

  describe('templates', () => {
    it('templates.*: whoever changes the account’s settings saves a docket’s published ontology, edits, updates and deletes it', async () => {
      const yaml = 'version: 1\nresourceTypes:\n  service:\n    description: A service.\nrelationships: {}\n'
      await f.org.router.withTenant(f.org.orgId, (tx) =>
        tx.query(
          `INSERT INTO ontology_versions (workspace_id, number, status, yaml, yaml_hash, source, author, published_at, published_by)
           VALUES ($1, 1, 'published', $2, $3, 'import', $4, now(), $4)`,
          [f.main, yaml, hashContent(yaml), f.org.userId],
        ),
      )
      expect(await f.api(f.as('writer'), 'GET', f.acct('/templates'))).toMatchObject({ status: 403 })
      expect(await f.api(f.as('writer'), 'POST', f.acct('/templates'), { name: 'Services', docket: 'main' })).toMatchObject({ status: 403 })
      expect(await f.api(f.bearer('adminReadOnly'), 'POST', f.acct('/templates'), { name: 'Services', docket: 'main' })).toMatchObject({ status: 403, body: { error: 'read_only' } })
      const listed = await f.api(f.as('admin'), 'GET', f.acct('/templates'))
      expect(listed.status).toBe(200)
      f.conforms('templates.overview', listed.body)
      expect(listed.body.dockets.map((docket: Body) => docket.slug)).toEqual(['main'])
      expect(listed.body.builtIn.length).toBeGreaterThan(0)
      const saved = await f.api(f.as('admin'), 'POST', f.acct('/templates'), { name: 'Services', description: 'What we run', tags: 'ops', docket: 'main' })
      expect(saved).toMatchObject({ status: 201, body: { name: 'Services' } })
      expect(await f.api(f.as('admin'), 'POST', f.acct('/templates'), { name: 'Nothing', docket: 'other' })).toMatchObject({ status: 400 })
      expect((await f.api(f.as('admin'), 'PATCH', f.acct(`/templates/${saved.body.id}`), { name: 'Our services' })).body).toMatchObject({ name: 'Our services' })
      expect((await f.api(f.as('admin'), 'PATCH', f.acct(`/templates/${saved.body.id}`), { docket: 'main' })).status).toBe(200)
      expect((await f.api(f.as('admin'), 'GET', f.acct('/templates'))).body.templates).toEqual([expect.objectContaining({ name: 'Our services', from: 'Main' })])
      expect((await f.api(f.as('admin'), 'DELETE', f.acct(`/templates/${saved.body.id}`))).status).toBe(204)
      expect(await f.api(f.as('admin'), 'DELETE', f.acct(`/templates/${saved.body.id}`))).toMatchObject({ status: 404 })
    })
  })

  // As the space pages' own test did for these two tabs (it drove their server, which is gone).
  describe("a space's pages", () => {
    // As the space pages' own test did for New docket (it drove the page's server, which is gone).
    it('New docket (dockets.new, dockets.create): Create dockets on the space, the docket put there, its initial access as the creator', async () => {
      expect((await f.api(f.as('admin'), 'POST', f.acct('/spaces'), { name: 'Legal', slug: 'legal' })).status).toBe(201)
      const legal = (await f.api(f.as('admin'), 'GET', f.acct('/spaces/legal'))).body.id as string
      await f.member('legallead', null)
      await f.org.db.admin.query('INSERT INTO platform.grants (id, org_id, principal_id, place_kind, place_id, role_id) VALUES ($1, $2, $3, $4, $5, $6)', [
        `g_${randomUUID()}`,
        f.org.orgId,
        f.ids.legallead,
        'space',
        legal,
        'admin',
      ])
      const offered = await f.api(f.as('legallead'), 'GET', f.acct('/spaces/legal/new-docket'))
      expect(offered.status).toBe(200)
      f.conforms('dockets.new', offered.body)
      expect(offered.body.initialAccess.gives).toBe(true)
      expect(offered.body.initialAccess.people.map((person: Body) => person.id)).toContain('everyone')
      expect(offered.body.initialAccess.roles.map((role: Body) => role.id)).toEqual(['reader', 'writer', 'admin'])
      expect(offered.body.catalogue.length).toBeGreaterThan(0)
      expect(await f.api(f.as('legallead'), 'GET', f.acct('/spaces/general/new-docket'))).toMatchObject({ status: 403 })
      expect(await f.api(f.as('writer'), 'GET', f.acct('/spaces/legal/new-docket'))).toMatchObject({ status: 403 })
      expect(await f.api(f.as('legallead'), 'GET', f.acct('/spaces/nowhere/new-docket'))).toMatchObject({ status: 404 })

      const made = await f.api(f.as('legallead'), 'POST', f.acct('/dockets'), { space: 'legal', name: 'Contracts', slug: 'contracts', template: 'sdlc', grants: [{ who: f.ids.carol, role: 'reader' }] })
      expect(made).toMatchObject({ status: 201, body: { slug: 'contracts', space: { slug: 'legal' } } })
      expect((await f.api(f.as('carol'), 'GET', f.acct('/dockets/contracts'))).body.caps).toEqual(['read'])
      // Nobody gives initial access to someone not in the account; nothing is made then.
      expect((await f.api(f.as('legallead'), 'POST', f.acct('/dockets'), { space: 'legal', name: 'Leases', slug: 'leases', template: 'sdlc', grants: [{ who: 'not-a-member', role: 'reader' }] })).status).toBeGreaterThanOrEqual(400)
      expect(await f.api(f.as('legallead'), 'GET', f.acct('/dockets/leases'))).toMatchObject({ status: 404 })
      // A description needs words before any AI is asked.
      expect(await f.api(f.as('legallead'), 'POST', f.acct('/spaces/legal/docket-drafts'), { name: 'Vets', slug: 'vets', description: ' ' })).toMatchObject({
        status: 400,
        body: { error_description: 'Describe what the docket should keep track of.' },
      })
      expect(await f.api(f.as('writer'), 'POST', f.acct('/spaces/legal/docket-drafts'), { name: 'Vets', slug: 'vets', description: 'Pets' })).toMatchObject({ status: 403 })
    })

    it('spaces.create (New space): admins on the account make spaces; nobody else does', async () => {
      expect(await f.api(f.as('writer'), 'POST', f.acct('/spaces'), { name: 'Sneaky', slug: 'sneaky' })).toMatchObject({ status: 403 })
      expect(await f.api(f.as('lead'), 'POST', f.acct('/spaces'), { name: 'Sneaky', slug: 'sneaky' })).toMatchObject({ status: 403 })
      // The sidebar says who may: New space opens for them alone.
      expect((await f.api(f.as('admin'), 'GET', f.acct('/navigation'))).body.creates_spaces).toBe(true)
      expect((await f.api(f.as('writer'), 'GET', f.acct('/navigation'))).body.creates_spaces).toBe(false)
    })

    it("spaces.overview and the access operations: a space's dockets, who reaches it, roles given on it, and invites straight into it", async () => {
      expect((await f.api(f.as('admin'), 'POST', f.acct('/spaces'), { name: 'Engineering', slug: 'engineering', description: 'Platform and payments' })).status).toBe(201)
      // A taken address is a problem to fix.
      expect(await f.api(f.as('admin'), 'POST', f.acct('/spaces'), { name: 'Again', slug: 'engineering' })).toMatchObject({ status: 409, body: { error_description: 'A space already has that address.' } })
      const engineering = (await f.api(f.as('admin'), 'GET', f.acct('/spaces/engineering'))).body.id as string
      await f.member('spacelead', null)
      await f.org.db.admin.query('INSERT INTO platform.grants (id, org_id, principal_id, place_kind, place_id, role_id) VALUES ($1, $2, $3, $4, $5, $6)', [
        `g_${randomUUID()}`,
        f.org.orgId,
        f.ids.spacelead,
        'space',
        engineering,
        'admin',
      ])
      expect((await f.api(f.as('spacelead'), 'POST', f.acct('/dockets'), { space: 'engineering', name: 'Payments', slug: 'payments', template: 'sdlc' })).status).toBe(201)

      const overview = await f.api(f.as('spacelead'), 'GET', f.acct('/spaces/engineering/overview'))
      expect(overview.status).toBe(200)
      f.conforms('spaces.overview', overview.body)
      expect(overview.body).toMatchObject({ inSpace: [{ slug: 'payments', open: true }], you: 'Admin' })
      // A space the caller does not see is not found; nor is one that is not there.
      expect(await f.api(f.as('guest'), 'GET', f.acct('/spaces/engineering/overview'))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('spacelead'), 'GET', f.acct('/spaces/nowhere/overview'))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('outsider'), 'GET', f.acct('/spaces/engineering/overview'))).toMatchObject({ status: 404 })

      const who = (await f.api(f.as('spacelead'), 'GET', f.acct('/access/who?place=space:engineering'))).body
      expect(who.reach.find((row: Body) => row.login === f.logins.spacelead)?.because).toEqual(['Admin on this space'])
      expect(who.reach.find((row: Body) => row.login === f.logins.admin)?.because).toEqual([expect.stringMatching(/^Admin on .+ \(the whole account\)$/)])

      // A role on the space covers its dockets.
      expect((await f.api(f.as('spacelead'), 'POST', f.acct('/grants'), { who: f.ids.carol, place: 'space:engineering', role: 'writer' })).status).toBe(201)
      expect((await f.api(f.as('carol'), 'GET', f.acct('/dockets/payments'))).body.caps).toEqual(['read', 'write', 'propose'])
      // A guest holding only main does not reach it.
      expect(await f.api(f.as('guest'), 'GET', f.acct('/dockets/payments'))).toMatchObject({ status: 404 })
      const invited = await f.api(f.as('spacelead'), 'POST', f.acct('/invites'), { to: 'newcomer', role: 'reader', place: 'space:engineering' })
      expect(invited).toMatchObject({ status: 201, body: { to: 'newcomer', role: { name: 'Reader' }, place: { ref: 'space:engineering' } } })

      // A Writer on General neither manages access nor invites there.
      expect((await f.api(f.as('writer'), 'GET', f.acct('/access?place=space:general'))).body.caps).not.toContain('access')
      expect(await f.api(f.as('writer'), 'POST', f.acct('/invites'), { to: 'x', role: 'reader', place: 'space:general' })).toMatchObject({ status: 403 })
    })
  })
})
