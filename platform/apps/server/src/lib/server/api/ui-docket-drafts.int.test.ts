// SPDX-License-Identifier: AGPL-3.0-only
import { createDocketDraft } from '@docket/platform-ontology-service'
import { TEST_PG_URL } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Runtime } from '../runtime'
import { uiFixture, type UiFixture } from './ui-harness'

let runtime: Runtime
vi.mock('../runtime', () => ({ getRuntime: () => runtime, initRuntime: () => undefined, RuntimeUnavailable: class extends Error {} }))
// Loading the app's hooks and the API, and making the account, takes longer than a test's default when suites run together.
vi.setConfig({ hookTimeout: 120_000 })

const ONTOLOGY = `version: 1
resourceTypes:
  pet:
    description: An animal in our care.
  owner:
    description: Who a pet belongs to.
relationships:
  owned_by:
    from: [pet]
    to: [owner]
`

/**
 * A new docket's AI-drafted ontology, reviewed and made into the docket over
 * `/api/v1` as the web UI's review page does it - against real Postgres, the
 * draft seeded as New docket's "Describe your domain" leaves it: only its
 * author reaches it (404 for anyone else, as for a draft that is gone); it is
 * saved only as a docket ontology, checked against no documents, and
 * "Create docket" makes the docket with it as v1 and its initial access.
 */
describe.skipIf(!TEST_PG_URL)("the web UI's docket draft review over /api/v1", () => {
  let f: UiFixture
  const drafts: Record<string, string> = {}
  const draft = (name: string, path = '') => f.acct(`/docket-drafts/${drafts[name]}${path}`)

  beforeAll(async () => {
    f = await uiFixture(async () => ({ handle: (await import('../../../hooks.server')).handle as never, handleApiV1: (await import('./v1')).handleApiV1 }))
    runtime = f.runtime
    await f.org.withOrg(async ({ tx }) => {
      // The admin's, giving the writer Reader on the new docket; and another to discard.
      for (const [name, slug, access] of [
        ['vets', 'vets', [{ who: f.ids.writer as string, roleId: 'reader' }]],
        ['spare', 'spare', []],
      ] as const) {
        const made = await createDocketDraft(tx, { name, slug, yaml: ONTOLOGY, source: 'ai:template:blank', message: 'Drafted by AI from Blank', author: `user:${f.ids.admin}`, access })
        drafts[name] = made.id
      }
    })
  })
  beforeEach(() => f.reset())
  afterAll(() => f?.org.drop())

  it("reads the draft for its author alone: 404 for anyone else, as for one that is gone", async () => {
    const page = await f.api(f.as('admin'), 'GET', draft('vets'))
    expect(page.status).toBe(200)
    f.conforms('docket-drafts.get', page.body)
    expect(page.body.pending).toMatchObject({ name: 'vets', slug: 'vets', author: `@${f.logins.admin}`, space: { slug: 'general' }, access: 1 })
    expect((await f.api(f.as('owner'), 'GET', draft('vets'))).status).toBe(404)
    expect((await f.api(f.as('admin'), 'GET', f.acct('/docket-drafts/00000000-0000-0000-0000-000000000000'))).status).toBe(404)
    // Whoever may add dockets nowhere is refused outright.
    expect((await f.api(f.as('nobody'), 'GET', draft('vets'))).status).toBe(403)
  })

  it('checks and saves only a docket ontology, and checks it against no documents', async () => {
    const check = await f.api(f.as('admin'), 'POST', draft('vets', '/check'), { yaml: ONTOLOGY })
    expect(check.body).toMatchObject({ ok: true, check: expect.any(Object) })
    expect((await f.api(f.as('admin'), 'POST', draft('vets', '/check'), { yaml: 'nope: [' })).body).toMatchObject({ ok: false })
    expect((await f.api(f.as('admin'), 'POST', draft('vets', '/convert'), { yaml: ONTOLOGY })).body).toMatchObject({ ok: true })
    expect((await f.api(f.as('owner'), 'POST', draft('vets', '/check'), { yaml: ONTOLOGY })).status).toBe(404)

    const refused = await f.api(f.as('admin'), 'PUT', draft('vets'), { yaml: 'version: 1\nresourceTypes: 7\n' })
    expect(refused).toMatchObject({ status: 400, body: { error_description: 'That is not a valid docket ontology.' } })
    const edited = ONTOLOGY.replace('An animal in our care.', 'An animal we treat.')
    expect((await f.api(f.as('admin'), 'PUT', draft('vets'), { yaml: edited, message: 'Edited' })).status).toBe(200)
    expect((await f.api(f.as('admin'), 'GET', draft('vets'))).body.pending).toMatchObject({ yaml: expect.stringContaining('An animal we treat.'), message: 'Edited' })
  })

  it('makes the docket with the text as v1 and its initial access, and the draft goes; a discarded one is gone', async () => {
    expect((await f.api(f.as('owner'), 'POST', draft('vets', '/accept'), {})).status).toBe(404)
    const made = await f.api(f.as('admin'), 'POST', draft('vets', '/accept'), { message: 'From the review' })
    expect(made.status).toBe(201)
    f.conforms('docket-drafts.accept', made.body)
    expect(made.body).toEqual({ docket: 'vets', problem: null })
    const docket = await f.api(f.as('writer'), 'GET', f.acct('/dockets/vets/summary'))
    expect(docket.status).toBe(200)
    expect(docket.body.schema).toMatchObject({ version: 1 })
    expect((await f.api(f.as('admin'), 'GET', draft('vets'))).status).toBe(404)
    const audited = await f.org.withOrg(({ tx }) => tx.query<{ action: string }>("SELECT action FROM audit_event WHERE action IN ('api.docket-drafts.accept', 'access.grant') AND outcome = 'ok' ORDER BY seq"))
    expect(audited.rows.map((row) => row.action)).toEqual(['api.docket-drafts.accept', 'access.grant'])

    expect((await f.api(f.as('admin'), 'DELETE', draft('spare'))).status).toBe(204)
    expect((await f.api(f.as('admin'), 'GET', draft('spare'))).status).toBe(404)
  })
})
