// SPDX-License-Identifier: AGPL-3.0-only
import { randomInt, randomUUID } from 'node:crypto'

import { aiCaps } from '@docket/platform-ai'
import { hashContent, insertWorkspace, recordQueryTrace } from '@docket/platform-canonical-store'
import { TEST_PG_URL } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Runtime } from '../runtime'
import { uiFixture, type UiFixture } from './ui-harness'

let runtime: Runtime
vi.mock('../runtime', () => ({ getRuntime: () => runtime, initRuntime: () => undefined, RuntimeUnavailable: class extends Error {} }))
// Loading the app's hooks and the API, and making the account, takes longer than a test's default when suites run together.
vi.setConfig({ hookTimeout: 120_000 })

/** Whether revoking a docket's credentials fails, as a platform outage would. */
let revokeFails = false
vi.mock('@docket/platform-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@docket/platform-auth')>()
  return {
    ...actual,
    revokeWorkspaceCredentials: async (...args: Parameters<typeof actual.revokeWorkspaceCredentials>) => {
      if (revokeFails) throw new Error('pool timeout')
      return actual.revokeWorkspaceCredentials(...args)
    },
  }
})

const ONTOLOGY = `version: 1
resourceTypes:
  service:
    description: A service.
relationships: {}
`

/**
 * A docket's Settings tab - General, Sync and Queries - as the web UI reads and
 * changes it over `/api/v1`, against real Postgres: as the tab's own tests did
 * (they drove its server, which is gone). Everyone who reads the docket reads
 * it; whoever may change settings here changes its models and cognee, an
 * account admin its enrichment, an owner alone runs enrichment or a re-check
 * now; Queries shows everyone's questions to whoever sees audit, their own to
 * everyone else; deleting a docket revokes its credentials first, or keeps it.
 */
describe.skipIf(!TEST_PG_URL)("the web UI's docket settings over /api/v1", () => {
  let f: UiFixture
  const docket = (path = '', slug = 'main') => f.acct(`/dockets/${slug}${path}`)

  beforeAll(async () => {
    f = await uiFixture(async () => ({ handle: (await import('../../../hooks.server')).handle as never, handleApiV1: (await import('./v1')).handleApiV1 }))
    runtime = f.runtime
    runtime.caps = aiCaps({ platform: (fn) => f.org.router.withPlatform(fn), notifyOwners: async () => undefined })
    const keys = await f.org.keyring.forOrg(f.org.orgId)
    await f.org.router.withTenant(f.org.orgId, async (tx) => {
      await tx.query(
        `INSERT INTO ontology_versions (workspace_id, number, status, yaml, yaml_hash, source, author, published_at, published_by)
         VALUES ($1, 1, 'published', $2, $3, 'import', $4, now(), $4)`,
        [f.main, ONTOLOGY, hashContent(ONTOLOGY), f.org.userId],
      )
      // A question each from the owner and the writer.
      for (const name of ['owner', 'writer']) {
        await recordQueryTrace(
          { tx, keys },
          { workspaceId: f.main, tool: 'search', actor: `user:${f.ids[name]}`, userId: f.ids[name] as string, outcome: 'answered', durationMs: 12, detail: { question: name, calls: [] } as never },
        )
      }
    })
  })
  beforeEach(() => {
    f.reset()
    runtime.cognee = true
    revokeFails = false
  })
  afterAll(() => f?.org.drop())

  it('reads the tab for everyone who reads the docket, 404 for whoever cannot see it', async () => {
    for (const name of ['owner', 'writer', 'guest']) {
      const page = await f.api(f.as(name), 'GET', docket('/settings/overview'))
      expect(page.status, name).toBe(200)
      f.conforms('dockets.settings.overview', page.body)
      expect(page.body.models.canChange, name).toBe(name === 'owner')
      expect(page.body.enrichment.canRunNow, name).toBe(name === 'owner')
    }
    expect((await f.api(f.as('outsider'), 'GET', docket('/settings/overview'))).status).toBe(404)
    expect((await f.api(f.as('guest'), 'GET', docket('/settings/overview', 'other'))).status).toBe(404)
  })

  it("turns enrichment on, first publishing what it writes with, and says so; an owner alone runs it now", async () => {
    // Enrichment spends the account's AI: Change settings on the account.
    expect((await f.api(f.as('writer'), 'PATCH', docket('/settings'), { enrichment: { enabled: true } })).status).toBe(403)
    const on = await f.api(f.as('admin'), 'PATCH', docket('/settings'), { enrichment: { enabled: true, schedule: 'weekly', monthly_limit_usd: 1.5 } })
    expect(on.status).toBe(200)
    f.conforms('dockets.settings.update', on.body)
    expect(on.body.published).toMatchObject({ number: 2, added: expect.arrayContaining(['the inferred evidence source']) })
    // Saving again publishes nothing more.
    expect((await f.api(f.as('admin'), 'PATCH', docket('/settings'), { enrichment: { enabled: true } })).body.published).toBeNull()

    expect((await f.api(f.as('admin'), 'POST', docket('/enrichment/runs'))).status).toBe(403)
    expect((await f.api(f.as('owner'), 'POST', docket('/enrichment/runs'))).status).toBe(204)
    expect((await f.api(f.as('owner'), 'GET', docket('/settings/overview'))).body.enrichment).toMatchObject({ enabled: true, schedule: 'weekly', requestedAt: expect.any(String) })
    expect((await f.api(f.as('owner'), 'POST', docket(`/enrichment/runs/${randomUUID()}/retire`))).status).toBe(404)
    expect((await f.api(f.as('writer'), 'POST', docket(`/enrichment/runs/${randomUUID()}/retire`))).status).toBe(403)
  })

  it('turns cognee on where it runs, off anywhere, and refuses a floor outside 0 to 1 or a role without Change settings', async () => {
    expect((await f.api(f.as('writer'), 'PATCH', docket('/settings'), { cognee: { enabled: true, floor: 0.58, monthly_limit_usd: 2 } })).status).toBe(403)
    expect((await f.api(f.as('owner'), 'PATCH', docket('/settings'), { cognee: { enabled: true, floor: 1.5, monthly_limit_usd: 2 } })).status).toBe(400)
    const on = await f.api(f.as('owner'), 'PATCH', docket('/settings'), { cognee: { enabled: true, floor: 0.58, monthly_limit_usd: 2 } })
    expect(on.body.agents.cognee).toMatchObject({ enabled: true, floor: 0.58, monthly_limit_usd: 2 })
    // Sync shows cognee after the fixed stores, marked optional, while it is on.
    const status = await f.api(f.as('guest'), 'GET', docket('/sync/status'))
    expect(status.body.stores.map((store: { id: string; optional: boolean }) => [store.id, store.optional])).toContainEqual(['cognee', true])

    runtime.cognee = false
    expect(await f.api(f.as('owner'), 'PATCH', docket('/settings'), { cognee: { enabled: true } })).toMatchObject({
      status: 400,
      body: { error_description: expect.stringContaining('does not run on this server') },
    })
    expect((await f.api(f.as('owner'), 'PATCH', docket('/settings'), { cognee: { enabled: false } })).body.agents.cognee.enabled).toBe(false)
    expect((await f.api(f.as('guest'), 'GET', docket('/sync/status'))).body.stores.map((store: { id: string }) => store.id)).not.toContain('cognee')
  })

  it("reads everyone's questions for whoever sees audit, only their own for everyone else", async () => {
    const everyone = await f.api(f.as('admin'), 'GET', docket('/queries/overview'))
    f.conforms('dockets.queries.overview', everyone.body)
    expect(everyone.body.everyone).toBe(true)
    expect(everyone.body.traces.map((trace: { actor: string }) => trace.actor).sort()).toEqual([`@${f.logins.owner}`, `@${f.logins.writer}`].sort())
    const own = await f.api(f.as('writer'), 'GET', docket('/queries/overview'))
    expect(own.body).toMatchObject({ everyone: false, traces: [{ actor: `@${f.logins.writer}` }] })
  })

  it('shows Sync to every reader, and queues a re-check for an owner alone', async () => {
    const page = await f.api(f.as('guest'), 'GET', docket('/sync/overview'))
    expect(page.status).toBe(200)
    f.conforms('dockets.sync.overview', page.body)
    expect(page.body.canRecheck).toBe(false)
    expect((await f.api(f.as('outsider'), 'GET', docket('/sync/status'))).status).toBe(404)
    expect((await f.api(null, 'GET', docket('/sync/status'))).status).toBe(401)
    // An earlier test may have left a re-check queued (turning cognee on asks for one), so settle the outbox first.
    await f.org.withOrg(({ tx }) => tx.query("UPDATE outbox SET processed_at = now() WHERE workspace_id = $1 AND kind = 'recheck' AND processed_at IS NULL", [f.main]))
    for (const name of ['admin', 'writer', 'guest']) {
      expect((await f.api(f.as(name), 'POST', docket('/sync/recheck'))).status, name).toBe(403)
      expect((await f.api(f.as('owner'), 'GET', docket('/sync/status'))).body.outbox.recheckPending, name).toBe(false)
    }
    expect((await f.api(f.as('owner'), 'POST', docket('/sync/recheck'))).status).toBe(204)
    expect((await f.api(f.as('owner'), 'GET', docket('/sync/status'))).body.outbox.recheckPending).toBe(true)
    const audited = await f.org.withOrg(({ tx }) => tx.query("SELECT outcome FROM audit_event WHERE action = 'api.dockets.sync.recheck' ORDER BY seq"))
    expect(audited.rows.map((row) => row.outcome)).toEqual(['denied', 'denied', 'denied', 'ok'])
  })

  it('keeps a docket whose credentials cannot be revoked, so no grant outlives it; deletes it with its grants and webhook routes once they can', async () => {
    const doomed = await f.org.withOrg(({ tx }) => insertWorkspace(tx, { name: 'Doomed', slug: 'doomed', createdBy: f.org.userId }))
    // An MCP client's grant on its address, and a repo it syncs with the webhook route GitHub's pushes take.
    const resource = `https://docket.example/mcp/${f.slug()}/doomed`
    const grantId = randomUUID()
    const connectionId = `c${randomUUID().replace(/-/g, '').slice(0, 20)}`
    const installationId = randomInt(1, 2 ** 31)
    await f.org.db.admin.query(
      `INSERT INTO platform.oauth_store (model, id_hash, payload, grant_id, account_id, client_id, resource, expires_at)
       VALUES ('Grant', $1, '{}', $2, $3, 'client', $4, now() + interval '1 day')`,
      [randomUUID(), grantId, f.org.userId, resource],
    )
    await f.org.db.admin.query(
      `INSERT INTO platform.github_installations (installation_id, org_id, account_login, account_type, linked_by) VALUES ($1, $2, 'acme', 'Organization', $3)`,
      [installationId, f.org.orgId, f.org.userId],
    )
    await f.org.withOrg(({ tx }) =>
      tx.query(
        `INSERT INTO repo_connections (id, workspace_id, installation_id, repo_id, repo_full_name, branch, path, created_by)
         VALUES ($1, $2, $3, 2, 'acme/doomed', 'main', '.docket/', $4)`,
        [connectionId, doomed.id, installationId, f.org.userId],
      ),
    )
    await f.org.db.admin.query(
      `INSERT INTO platform.repo_routes (connection_id, org_id, installation_id, repo_id, repo_full_name, branch) VALUES ($1, $2, $3, 2, 'acme/doomed', 'main')`,
      [connectionId, f.org.orgId, installationId],
    )
    const grants = async () => (await f.org.db.admin.query('SELECT 1 FROM platform.oauth_store WHERE grant_id = $1', [grantId])).rowCount
    const routes = async () => (await f.org.db.admin.query('SELECT 1 FROM platform.repo_routes WHERE connection_id = $1', [connectionId])).rowCount

    revokeFails = true
    expect((await f.api(f.as('owner'), 'DELETE', docket('', 'doomed'))).status).toBe(500)
    expect((await f.api(f.as('owner'), 'GET', docket('', 'doomed'))).status).toBe(200)
    expect(await grants()).toBe(1)
    expect(await routes()).toBe(1)
    revokeFails = false
    expect((await f.api(f.as('writer'), 'DELETE', docket('', 'doomed'))).status).toBe(403)
    expect((await f.api(f.as('owner'), 'DELETE', docket('', 'doomed'))).status).toBe(204)
    expect((await f.api(f.as('owner'), 'GET', docket('', 'doomed'))).status).toBe(404)
    expect(await grants()).toBe(0)
    expect(await routes()).toBe(0)
  })
})
