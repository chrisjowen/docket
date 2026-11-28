// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto'

import { hashContent, putDocument, supersedeResource, writeResource, type Writer } from '@docket/platform-canonical-store'
import { TEST_PG_URL } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Runtime } from '../runtime'
import { uiFixture, type Body, type UiFixture } from './ui-harness'

/** A person's word scores 0.5, under the 0.75 a replacement needs: proposals stay pending until confirmed. */
const ONTOLOGY = `version: 1
resourceTypes:
  service:
    description: A service.
relationships: {}
sources:
  person:
    kind: identity
    attributes:
      role: { type: string, setBy: directory }
trust:
  unevidenced: 0.5
  fallback: 0.4
  cap: 0.99
  accept: { default: 0.75 }
  policies:
    - name: A person said so
      when: { source: person }
      score: 0.5
`

let runtime: Runtime
vi.mock('../runtime', () => ({ getRuntime: () => runtime, initRuntime: () => undefined, RuntimeUnavailable: class extends Error {} }))

/**
 * The `/api/v1` operations the web UI calls to draw a docket's pages - its
 * overview, record, activity, documents, schema and proposals - with a
 * browser session and with API and OAuth tokens: each answer checked against
 * its published schema, and every refusal the docket's server-rendered pages
 * made (404 unseen, 403 unread or without the capability, read-only tokens,
 * docket-limited tokens, CSRF) made the same way.
 */
describe.skipIf(!TEST_PG_URL)("the web UI's docket pages over /api/v1", () => {
  let f: UiFixture
  const proposals: string[] = []
  const docket = (path = '', slug = 'main') => f.acct(`/dockets/${slug}${path}`)

  beforeAll(async () => {
    f = await uiFixture(async () => ({ handle: (await import('../../../hooks.server')).handle as never, handleApiV1: (await import('./v1')).handleApiV1 }))
    runtime = f.runtime
    // main holds an ontology that scores a person's word under the bar a replacement needs, a record written over
    // MCP, and three replacements awaiting proof.
    const keys = await f.org.keyring.forOrg(f.org.orgId)
    await f.org.router.withTenant(f.org.orgId, async (tx) => {
      const ctx = { tx, keys }
      await tx.query(
        `INSERT INTO ontology_versions (workspace_id, number, status, yaml, yaml_hash, source, author, published_at, published_by)
         VALUES ($1, 1, 'published', $2, $3, 'import', $4, now(), $4)`,
        [f.main, ONTOLOGY, hashContent(ONTOLOGY), f.org.userId],
      )
      const writer: Writer = { workspaceId: f.main, actor: `user:${f.ids.writer}`, label: 'test', channel: 'mcp', requestId: randomUUID(), principal: f.logins.writer }
      const written = async (input: Parameters<typeof writeResource>[2]) => {
        const done = await writeResource(ctx, writer, input)
        if (!done.changed) throw new Error(JSON.stringify(done.diagnostics))
      }
      await written({ id: 'service.ledger', type: 'service', title: 'Ledger', evidence: [{ note: 'seen' }] })
      for (const n of [1, 2, 3]) {
        await written({ id: `service.old-${n}`, type: 'service', title: `Old ${n}`, evidence: [{ note: 'seen' }] })
        await written({ id: `service.new-${n}`, type: 'service', title: `New ${n}`, evidence: [{ note: 'heard' }] })
        const proposed = await supersedeResource(ctx, writer, { id: `service.old-${n}`, by: `service.new-${n}`, reason: `new ${n} replaces it`, evidence: [{ note: 'heard' }] })
        if (!proposed.supersession) throw new Error(JSON.stringify(proposed.diagnostics))
        proposals.push(proposed.supersession.id)
      }
    })
  })
  beforeEach(() => f.reset())
  afterAll(() => f?.org.drop())

  /** The refusals every docket read makes, as the docket's pages made them. */
  async function refusesReads(path: string) {
    expect(await f.api(f.as('nobody'), 'GET', docket(path))).toMatchObject({ status: 403, body: { error: 'forbidden' } })
    expect(await f.api(f.as('guest'), 'GET', docket(path, 'other'))).toMatchObject({ status: 404, body: { error: 'not_found' } })
    expect(await f.api(f.bearer('writerMain'), 'GET', docket(path, 'other'))).toMatchObject({ status: 403 })
    expect(await f.api(f.as('outsider'), 'GET', docket(path))).toMatchObject({ status: 404 })
    expect(await f.api(null, 'GET', docket(path))).toMatchObject({ status: 401, body: { error: 'unauthenticated' } })
    expect(await f.api(f.as('writer'), 'GET', docket(path, 'nowhere'))).toMatchObject({ status: 404 })
  }

  describe('the overview and the record', () => {
    it("dockets.graph: the docket's records, their standing and the index, for whoever reads it", async () => {
      for (const who of [f.as('guest'), f.as('writer'), f.bearer('writer'), f.bearer('writerOAuth'), f.bearer('writerMain'), f.bearer('adminReadOnly')]) {
        const { status, body } = await f.api(who, 'GET', docket('/graph'))
        expect(status).toBe(200)
        f.conforms('dockets.graph', body)
        expect(body.entities.map((entity: Body) => entity.id)).toContain('service.ledger')
        expect(body.trust.bands).toEqual({ established: expect.any(Number), probable: expect.any(Number) })
      }
      const empty = await f.api(f.as('writer'), 'GET', docket('/graph', 'other'))
      expect(empty).toMatchObject({ status: 200, body: { entities: [], edges: [] } })
      await refusesReads('/graph')
    })

    it("activity.list: the docket's changes newest first, filtered by channel or actor, with who made them", async () => {
      const { status, body } = await f.api(f.as('guest'), 'GET', docket('/activity'))
      expect(status).toBe(200)
      f.conforms('activity.list', body)
      expect(body.channels).toEqual(expect.arrayContaining(['mcp', 'ui', 'repo']))
      const written = body.events.find((event: Body) => event.resource_id === 'service.ledger')
      expect(written).toMatchObject({ channel: 'mcp', actor: `user:${f.ids.writer}`, actor_label: `@${f.logins.writer}` })
      expect(body.actors).toEqual(expect.arrayContaining([{ actor: `user:${f.ids.writer}`, label: `@${f.logins.writer}` }]))
      const latest = await f.api(f.bearer('writer'), 'GET', docket('/activity?limit=1'))
      expect(latest.body.events).toHaveLength(1)
      expect((await f.api(f.as('writer'), 'GET', docket('/activity?channel=cli'))).body.events).toEqual([])
      expect((await f.api(f.as('writer'), 'GET', docket(`/activity?actor=${encodeURIComponent(`user:${f.ids.writer}`)}`))).body.events.length).toBeGreaterThan(0)
      expect(await f.api(f.as('writer'), 'GET', docket('/activity?channel=fax'))).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
      await refusesReads('/activity')
    })
  })

})
