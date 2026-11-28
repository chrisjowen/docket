// SPDX-License-Identifier: AGPL-3.0-only
import { linkInstallation } from '@docket/platform-github'
import { TEST_PG_URL } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Runtime } from '../runtime'
import { uiFixture, type UiFixture } from './ui-harness'

let runtime: Runtime
vi.mock('../runtime', () => ({ getRuntime: () => runtime, initRuntime: () => undefined, RuntimeUnavailable: class extends Error {} }))
// Loading the app's hooks and the API, and making the account, takes longer than a test's default when suites run together.
vi.setConfig({ hookTimeout: 120_000 })

const REPO = { id: 4242, fullName: 'acme/handbook', defaultBranch: 'main', private: true }

/**
 * A docket's Repos tab as the web UI reads and changes it over `/api/v1`,
 * against real Postgres and a stand-in GitHub App: every reader sees the
 * connections, whoever may change settings on the docket connects a repo the
 * account's installation can read, syncs it, turns export PRs on and asks for
 * one, and disconnects it - each refused elsewhere as the tab refused it.
 */
describe.skipIf(!TEST_PG_URL)("the web UI's Repos tab over /api/v1", () => {
  let f: UiFixture
  let connection = ''
  const repos = (path = '', slug = 'main') => f.acct(`/dockets/${slug}/repos${path}`)

  beforeAll(async () => {
    f = await uiFixture(async () => ({ handle: (await import('../../../hooks.server')).handle as never, handleApiV1: (await import('./v1')).handleApiV1 }))
    runtime = f.runtime
    Object.assign(runtime, { githubApp: { repositories: async () => [REPO] }, webhookSecret: 'secret' })
    await f.org.router.withPlatform((tx) => linkInstallation(tx, { installationId: 77, orgId: f.org.orgId, accountLogin: 'acme', accountType: 'Organization', linkedBy: f.org.userId }))
  })
  beforeEach(() => f.reset())
  afterAll(() => f?.org.drop())

  it('shows the tab to every reader; what can be connected only to whoever may change it', async () => {
    const owner = await f.api(f.as('owner'), 'GET', repos('/overview'))
    expect(owner.status).toBe(200)
    f.conforms('repos.overview', owner.body)
    expect(owner.body).toMatchObject({ manage: true, configured: true, installations: [{ id: 77, account: 'acme', state: 'active' }], available: [{ installationId: 77, repos: [REPO] }] })
    const guest = await f.api(f.as('guest'), 'GET', repos('/overview'))
    expect(guest.body).toMatchObject({ manage: false, available: [] })
    expect((await f.api(f.as('outsider'), 'GET', repos('/overview'))).status).toBe(404)
  })

  it('connects a repo the installation reads, and refuses one it does not, or a role without Change settings', async () => {
    expect((await f.api(f.as('writer'), 'POST', repos(), { installation: 77, repo: REPO.id })).status).toBe(403)
    expect(await f.api(f.as('owner'), 'POST', repos(), { installation: 78, repo: REPO.id })).toMatchObject({ status: 400, body: { error_description: 'Choose a repo from the list.' } })
    expect(await f.api(f.as('owner'), 'POST', repos(), { installation: 77, repo: 1 })).toMatchObject({ status: 400, body: { error_description: expect.stringMatching(/cannot read that repo/) } })
    const made = await f.api(f.as('owner'), 'POST', repos(), { installation: 77, repo: REPO.id })
    expect(made.status).toBe(201)
    f.conforms('repos.connect', made.body)
    expect(made.body).toMatchObject({ repo: 'acme/handbook', branch: 'main', path: '.docket', export_enabled: false })
    connection = made.body.id
    const listed = (await f.api(f.as('guest'), 'GET', repos('/overview'))).body
    expect(listed.connections).toEqual([expect.objectContaining({ id: connection, repo: 'acme/handbook', syncing: false })])
  })

  it('syncs it again, opens an export PR once export PRs are on, and disconnects it - for whoever may change settings', async () => {
    for (const [method, path, body] of [
      ['POST', `/${connection}/sync`, undefined],
      ['PATCH', `/${connection}`, { export_enabled: true }],
      ['POST', `/${connection}/export`, undefined],
      ['DELETE', `/${connection}`, undefined],
    ] as const) {
      expect((await f.api(f.as('writer'), method, repos(path), body)).status, `${method} ${path}`).toBe(403)
    }
    expect((await f.api(f.as('owner'), 'POST', repos(`/${connection}/sync`))).status).toBe(204)
    expect((await f.api(f.as('owner'), 'POST', repos(`/${connection}/export`))).status).toBe(409)
    const on = await f.api(f.as('owner'), 'PATCH', repos(`/${connection}`), { export_enabled: true })
    expect(on.body).toMatchObject({ repo: 'acme/handbook', export_enabled: true })
    expect((await f.api(f.as('owner'), 'POST', repos(`/${connection}/export`))).status).toBe(204)
    const queued = (await f.api(f.as('owner'), 'GET', repos('/overview'))).body.connections[0]
    expect(queued).toMatchObject({ exportEnabled: true, syncing: false, exporting: false })

    // Another docket's path never reaches this connection.
    expect((await f.api(f.as('owner'), 'POST', repos(`/${connection}/sync`, 'other'))).status).toBe(404)
    expect((await f.api(f.as('owner'), 'DELETE', repos(`/${connection}`))).status).toBe(204)
    expect((await f.api(f.as('owner'), 'POST', repos(`/${connection}/sync`))).status).toBe(404)
    const audited = await f.org.withOrg(({ tx }) => tx.query<{ action: string }>("SELECT action FROM audit_event WHERE action LIKE 'api.repos.%' AND action <> 'api.repos.overview' AND outcome = 'ok' ORDER BY seq"))
    expect(audited.rows.map((row) => row.action)).toEqual(['api.repos.connect', 'api.repos.sync', 'api.repos.update', 'api.repos.export', 'api.repos.disconnect'])
  })
})
