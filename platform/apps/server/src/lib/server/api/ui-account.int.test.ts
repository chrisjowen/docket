// SPDX-License-Identifier: AGPL-3.0-only
import { TEST_PG_URL } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Runtime } from '../runtime'
import { uiFixture, type Body, type UiFixture } from './ui-harness'

let runtime: Runtime
vi.mock('../runtime', () => ({ getRuntime: () => runtime, initRuntime: () => undefined, RuntimeUnavailable: class extends Error {} }))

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

    it('is for members who are not guests: a guest, an outsider and the signed-out are refused', async () => {
      expect(await f.api(f.as('guest'), 'GET', f.acct('/members/overview'))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('outsider'), 'GET', f.acct('/members/overview'))).toMatchObject({ status: 404 })
      expect(await f.api(null, 'GET', f.acct('/members/overview'))).toMatchObject({ status: 401 })
      const writer = await f.api(f.bearer('writer'), 'GET', f.acct('/members/overview'))
      expect(writer).toMatchObject({ status: 200, body: { manage: false, invites: [], invitePlaces: [] } })
    })
  })
})
