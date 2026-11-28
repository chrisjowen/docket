// SPDX-License-Identifier: AGPL-3.0-only
import { randomInt, randomUUID } from 'node:crypto'

import { insertSpace, insertWorkspace, listWorkspaces } from '@docket/platform-canonical-store'
import { createTestOrg, type TestOrg } from '@docket/platform-canonical-store/testing'
import { accessOf, capsAt, docketPlace, listGrants, openInvitesOf, spacePlace, upsertGitHubUser } from '@docket/platform-tenancy'
import { TEST_PG_URL } from '@docket/platform-tenancy/testing'
import { isHttpError, isRedirect, type RequestEvent } from '@sveltejs/kit'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { memoryMailer } from '$lib/server/mail'
import type { Runtime } from '$lib/server/runtime'

let runtime: Runtime
vi.mock('$lib/server/runtime', () => ({ getRuntime: () => runtime }))
const oldNewDocket = await import('../../dockets/new/+server')
const orgLayout = await import('../../+layout.server')

// Spaces (tenancy v2 phase 3) against real Postgres: who makes spaces and adds dockets to them, and what a role on one reaches.
describe.skipIf(!TEST_PG_URL)('spaces', () => {
  let org: TestOrg
  let slug: string
  const users: Record<string, { id: string; login: string }> = {}

  async function member(name: string) {
    const user = await org.router.withPlatform((tx) =>
      upsertGitHubUser(tx, { id: randomInt(1, 2 ** 31), login: `${name}-${org.orgId.slice(0, 4)}`, name: null, avatarUrl: null, emails: [] }),
    )
    await org.db.app.query('INSERT INTO platform.memberships (org_id, user_id) VALUES ($1, $2)', [org.orgId, user.id])
    users[name] = { id: user.id, login: user.login }
  }
  const grant = (name: string, kind: 'account' | 'space' | 'docket', place: string | null, role: string) =>
    org.db.app.query('INSERT INTO platform.grants (id, org_id, principal_id, place_kind, place_id, role_id) VALUES ($1, $2, $3, $4, $5, $6)', [
      `g_${randomUUID()}`,
      org.orgId,
      users[name]!.id,
      kind,
      place,
      role,
    ])

  function event(name: string, path: string, params: Record<string, string> = {}, form?: Record<string, string | string[]>): RequestEvent {
    const url = new URL(`https://docket.example/a/${slug}${path}`)
    let body: FormData | undefined
    if (form) {
      body = new FormData()
      for (const [key, value] of Object.entries(form)) for (const each of Array.isArray(value) ? value : [value]) body.append(key, each)
    }
    return {
      params: { acct: slug, ...params },
      locals: { user: { ...users[name]!, name: null, avatarUrl: null, emails: [], allowlisted: false }, startedAt: performance.now(), requestId: randomUUID() },
      url,
      request: body ? new Request(url, { method: 'POST', body }) : new Request(url),
      getClientAddress: () => '192.0.2.1',
    } as unknown as RequestEvent
  }

  /** How a call ends: 200, an error's status, or a redirect's status and location. */
  async function outcome(call: () => unknown): Promise<{ status: number; location?: string; data?: unknown }> {
    try {
      return { status: 200, data: await call() }
    } catch (thrown) {
      if (isHttpError(thrown)) return { status: thrown.status }
      if (isRedirect(thrown)) return { status: thrown.status, location: thrown.location }
      throw thrown
    }
  }

  const caps = async (name: string, docketSlug: string) => {
    const ws = (await org.withOrg(({ tx }) => listWorkspaces(tx))).find((each) => each.slug === docketSlug)!
    return [...capsAt(await org.router.withPlatform((tx) => accessOf(tx, org.orgId, users[name]!.id)), docketPlace(ws.id))].sort()
  }

  beforeAll(async () => {
    org = await createTestOrg()
    slug = `o-${org.orgId}`
    users.owner = { id: org.userId, login: org.login }
    runtime = {
      router: org.router,
      keyring: org.keyring,
      origin: 'https://docket.example',
      caps: { status: async () => ({ spentUsd: 0, capUsd: 10, fraction: 0, warnedAt: null }) },
      mailer: memoryMailer(),
    } as unknown as Runtime
    await org.withOrg(({ tx }) => insertWorkspace(tx, { name: 'Handbook', slug: 'handbook', createdBy: org.userId }))
    for (const name of ['admin', 'lead', 'writer', 'carol', 'dana']) await member(name)
    await grant('admin', 'account', null, 'admin')
    await grant('writer', 'space', 'general', 'writer')
  })
  afterAll(() => org?.drop())

  // Making spaces (New space), New docket and a space's Dockets and Users & system accounts tabs are the web
  // UI's now: ui-account.int.test.ts drives them through the API.

  it('lists spaces for the sidebar, and keeps the old New docket address', async () => {
    // Lead is Admin on Engineering alone.
    const eng = await org.withOrg(({ tx }) => insertSpace(tx, { name: 'Engineering', slug: 'engineering', description: null, createdBy: `user:${users.admin!.id}` }))
    await grant('lead', 'space', eng.id, 'admin')

    const layout = (await outcome(() => orgLayout.load(event('lead', '') as never))).data as {
      spaces: { slug: string; create: boolean }[]
      dockets: { slug: string; spaceId: string; open: boolean }[]
      createsSpaces: boolean
      createsDockets: boolean
    }
    expect(layout.spaces.map((space) => [space.slug, space.create])).toEqual([
      ['general', false],
      ['engineering', true],
    ])
    expect(layout.createsSpaces).toBe(false)
    expect(layout.createsDockets).toBe(true)
    // The old address opens New docket where the member may add one: General first, else the first such space.
    expect(await outcome(() => oldNewDocket.GET(event('owner', '/workspaces/new') as never))).toEqual({ status: 303, location: `/a/${slug}/s/general/new` })
    expect(await outcome(() => oldNewDocket.GET(event('lead', '/workspaces/new') as never))).toEqual({ status: 303, location: `/a/${slug}/s/engineering/new` })
    expect(await outcome(() => oldNewDocket.GET(event('writer', '/workspaces/new') as never))).toEqual({ status: 403 })
  })
})
