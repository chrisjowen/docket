// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto'

import { aiCaps } from '@docket/platform-ai'
import { argsDigest } from '@docket/platform-audit'
import { insertSpace, insertWorkspace } from '@docket/platform-canonical-store'
import { TEST_PG_URL } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Runtime } from '../runtime'
import { uiFixture, type UiFixture } from './ui-harness'

let runtime: Runtime
vi.mock('../runtime', () => ({ getRuntime: () => runtime, initRuntime: () => undefined, RuntimeUnavailable: class extends Error {} }))
// Loading the app's hooks and the API, and making the account, takes longer than a test's default when suites run together.
vi.setConfig({ hookTimeout: 120_000 })
const env: Record<string, string | undefined> = {}
vi.mock('$env/dynamic/private', () => ({ env }))

/**
 * The account's and a space's Settings (tenancy v2 §5) as the web UI reads and
 * saves them over `/api/v1`, against real Postgres - as the space settings
 * page's own test did (it drove the page's server, which is gone): only
 * Change settings on the space reaches a space's, only an owner sets the
 * account's cap, everything chosen stays within the account's limits, and a
 * space's own key is never shown or recorded again.
 */
describe.skipIf(!TEST_PG_URL)("the web UI's settings pages over /api/v1", () => {
  let f: UiFixture
  let engineering: string
  const space = (path = '') => f.acct(`/spaces/engineering${path}`)

  async function onSpace(name: string, role: string, add: string[] = []) {
    await f.member(name, null)
    await f.org.db.admin.query(
      'INSERT INTO platform.grants (id, org_id, principal_id, place_kind, place_id, role_id, add_caps) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [`g_${randomUUID()}`, f.org.orgId, f.ids[name], 'space', name === 'elsewhere' ? 'general' : engineering, role, add],
    )
  }

  beforeAll(async () => {
    f = await uiFixture(async () => ({ handle: (await import('../../../hooks.server')).handle as never, handleApiV1: (await import('./v1')).handleApiV1 }))
    runtime = f.runtime
    runtime.caps = aiCaps({ platform: (fn) => f.org.router.withPlatform(fn), notifyOwners: async () => undefined })
    engineering = (await f.org.withOrg(({ tx }) => insertSpace(tx, { name: 'Engineering', slug: 'engineering', createdBy: f.org.userId }))).id
    await f.org.withOrg(({ tx }) => insertWorkspace(tx, { name: 'Payments', slug: 'payments', createdBy: f.org.userId, spaceId: engineering }))
    await onSpace('lead', 'admin')
    await onSpace('spaceWriter', 'writer')
    // Writer, plus the one capability, given on Engineering alone.
    await onSpace('tuner', 'writer', ['settings'])
    await onSpace('elsewhere', 'admin')
  })
  beforeEach(() => f.reset())
  afterAll(() => f?.org.drop())

  it("takes Change settings on the space, from whatever grant gives it", async () => {
    for (const name of ['spaceWriter', 'elsewhere']) {
      expect((await f.api(f.as(name), 'GET', space('/settings/overview'))).status, name).toBe(403)
    }
    expect((await f.api(f.as('spaceWriter'), 'PATCH', space('/settings'), { models: { cypher: null } })).status).toBe(403)
    expect((await f.api(f.as('spaceWriter'), 'PATCH', space(), { graph: 'own' })).status).toBe(403)
    for (const name of ['lead', 'tuner', 'owner']) {
      const page = await f.api(f.as(name), 'GET', space('/settings/overview'))
      expect(page.status, name).toBe(200)
      f.conforms('spaces.settings.overview', page.body)
    }
  })

  it("saves the space's models and slice within the account's limits", async () => {
    // The owner lets spaces choose between two answer models.
    const owner = await f.api(f.as('owner'), 'PATCH', f.acct('/settings'), {
      monthly_cap_usd: 10,
      models: { cypher: 'anthropic/claude-haiku-5.5', synthesis: 'openai/gpt-4.1' },
      allowed: { cypher: [], synthesis: ['openai/gpt-4.1', 'anthropic/claude-sonnet-5.5'] },
    })
    expect(owner.status).toBe(200)

    expect((await f.api(f.as('tuner'), 'PATCH', space('/settings'), { models: { cypher: null, synthesis: 'google/gemini-3.8-flash' } })).status).toBe(400)
    const tooMuch = await f.api(f.as('tuner'), 'PATCH', space('/settings'), { models: { cypher: null, synthesis: null }, slice_usd: 12 })
    expect(tooMuch).toMatchObject({ status: 400, body: { error_description: expect.stringMatching(/at most the account's monthly cap, \$10.00/) } })
    const saved = await f.api(f.as('tuner'), 'PATCH', space('/settings'), { models: { cypher: null, synthesis: 'anthropic/claude-sonnet-5.5' }, allowed: { cypher: [], synthesis: [] }, slice_usd: 4 })
    expect(saved.status).toBe(200)

    const page = (await f.api(f.as('lead'), 'GET', space('/settings/overview'))).body
    expect(page.models.find((slot: { use: string }) => slot.use === 'synthesis')).toMatchObject({
      model: 'anthropic/claude-sonnet-5.5',
      from: 'space',
      choices: ['anthropic/claude-sonnet-5.5', 'openai/gpt-4.1'],
    })
    expect(page.models.find((slot: { use: string }) => slot.use === 'cypher')).toMatchObject({ model: 'anthropic/claude-haiku-5.5', from: 'account' })
    expect(page.budget).toMatchObject({ sliceUsd: 4, accountCapUsd: 10 })

    // The account's page lists the space that chose for itself.
    const account = await f.api(f.as('owner'), 'GET', f.acct('/settings/overview'))
    f.conforms('accounts.settings.overview', account.body)
    expect(account.body.overrides).toEqual([expect.objectContaining({ kind: 'space', slug: 'engineering', sliceUsd: 4 })])
    expect(account.body).toMatchObject({ owner: true, ai: { capUsd: 10 } })
  })

  it("lets an account admin who is not an owner change the account's models but not its monthly cap", async () => {
    const capBefore = (await runtime.caps.status(f.org.orgId)).capUsd
    const page = await f.api(f.as('admin'), 'GET', f.acct('/settings/overview'))
    expect(page.status).toBe(200)
    expect(page.body.owner).toBe(false)
    // Whoever may not change the account's settings is refused (the web UI sends them to its Roles).
    expect((await f.api(f.as('writer'), 'GET', f.acct('/settings/overview'))).status).toBe(403)

    const capChange = await f.api(f.as('admin'), 'PATCH', f.acct('/settings'), { monthly_cap_usd: 50, models: { cypher: 'anthropic/claude-haiku-5.5', synthesis: 'openai/gpt-4.1' } })
    expect(capChange).toMatchObject({ status: 403, body: { error_description: 'Only an owner of the account sets its monthly AI cap.' } })

    const saved = await f.api(f.as('admin'), 'PATCH', f.acct('/settings'), {
      models: { cypher: 'anthropic/claude-haiku-5.5', synthesis: 'anthropic/claude-sonnet-5.5' },
      allowed: { cypher: [], synthesis: ['openai/gpt-4.1', 'anthropic/claude-sonnet-5.5'] },
    })
    expect(saved.status).toBe(200)
    expect((await runtime.caps.status(f.org.orgId)).capUsd).toBe(capBefore)
    const after = (await f.api(f.as('owner'), 'GET', f.acct('/settings/overview'))).body
    expect(after.models.find((slot: { use: string }) => slot.use === 'synthesis')).toMatchObject({ model: 'anthropic/claude-sonnet-5.5' })
  })

  it("keeps the space's own key sealed: the page and the audit log carry only its provider and last four characters", async () => {
    expect((await f.api(f.as('lead'), 'PATCH', space(), { ai_key: { provider: 'anthropic', key: 'sk-ant-api03-very-secret-WXYZ' } })).status).toBe(200)
    const page = await f.api(f.as('lead'), 'GET', space('/settings/overview'))
    expect(JSON.stringify(page.body)).not.toContain('very-secret')
    expect(page.body.key).toMatchObject({ provider: 'anthropic', hint: 'WXYZ', createdBy: f.logins.lead })
    // The audit log keeps a digest of what was recorded: the space's name and the key's provider and last four characters, nothing more.
    const audit = await f.org.withOrg(({ tx }) =>
      tx.query<{ args_digest: string }>("SELECT args_digest FROM audit_event WHERE action = 'api.spaces.update' AND outcome = 'ok'"),
    )
    expect(audit.rows.map((row) => row.args_digest)).toEqual([argsDigest({ name: 'Engineering', key: { provider: 'anthropic', hint: 'WXYZ' } })])

    // A key for a provider that serves nothing the account allows is refused, and nothing is kept.
    const owner = await f.api(f.as('owner'), 'PATCH', f.acct('/settings'), {
      monthly_cap_usd: 10,
      models: { cypher: 'google/gemini-3.5-flash-lite', synthesis: 'openai/gpt-4.1' },
      allowed: { cypher: ['google/gemini-3.5-flash-lite'], synthesis: [] },
    })
    expect(owner.status).toBe(200)
    const refused = await f.api(f.as('lead'), 'PATCH', space(), { ai_key: { provider: 'openai', key: 'sk-openai-0000-1111' } })
    expect(refused).toMatchObject({ status: 400, body: { error_description: expect.stringMatching(/served by OpenAI/) } })
    expect((await f.api(f.as('lead'), 'GET', space('/settings/overview'))).body.key.provider).toBe('anthropic')

    expect((await f.api(f.as('lead'), 'PATCH', space(), { ai_key: null })).status).toBe(200)
    expect((await f.api(f.as('lead'), 'GET', space('/settings/overview'))).body.key).toBeNull()
  })

  it("asks for the space's own Neo4j while the box has room, and gives it back", async () => {
    env.DOCKET_NEO4J_POD_CAPACITY = '2'
    try {
      // The account's own pod takes one of the two.
      await f.org.db.admin.query("INSERT INTO platform.stores (id, org_id, kind, status) VALUES ('st00000000000000aa', $1, 'neo4j', 'ready')", [f.org.orgId])
      const before = (await f.api(f.as('lead'), 'GET', space('/settings/overview'))).body
      expect(before.storage.pods).toEqual({ used: 1, capacity: 2, left: 1 })
      expect(before.storage.graph).toBeNull()

      expect((await f.api(f.as('lead'), 'PATCH', space(), { graph: 'own' })).status).toBe(200)
      const after = (await f.api(f.as('lead'), 'GET', space('/settings/overview'))).body
      expect(after.storage.graph.status).toBe('requested')
      expect(after.storage.pods.left).toBe(0)
      // Asking again changes nothing.
      expect((await f.api(f.as('lead'), 'PATCH', space(), { graph: 'own' })).status).toBe(200)

      expect((await f.api(f.as('lead'), 'PATCH', space(), { graph: 'account' })).status).toBe(200)
      expect((await f.api(f.as('lead'), 'GET', space('/settings/overview'))).body.storage.graph.status).toBe('retiring')

      // With the box full, a space cannot take another pod.
      await f.org.db.admin.query("INSERT INTO platform.stores (id, org_id, kind, space_id, status) VALUES ('st00000000000000bb', $1, 'neo4j', 'general', 'ready')", [f.org.orgId])
      expect((await f.api(f.as('lead'), 'PATCH', space(), { graph: 'own' })).status).toBe(409)
    } finally {
      delete env.DOCKET_NEO4J_POD_CAPACITY
    }
  })
})
