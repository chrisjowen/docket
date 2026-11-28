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

  describe('the proposals', () => {
    it('proposals.list: the queue by status, with one in full, for whoever reads the docket', async () => {
      expect(proposals.every(Boolean)).toBe(true)
      for (const who of [f.as('guest'), f.as('writer'), f.bearer('writer'), f.bearer('writerOAuth'), f.bearer('adminReadOnly')]) {
        const { status, body } = await f.api(who, 'GET', docket('/proposals'))
        expect(status).toBe(200)
        f.conforms('proposals.list', body)
        expect(body).toMatchObject({ status: 'pending', counts: { pending: 3, all: 3 } })
        expect(body.proposals).toHaveLength(3)
        expect(body.proposals[0]).toMatchObject({ resource: expect.stringMatching(/^service\.old-/), resource_title: expect.stringMatching(/^Old /), status: 'pending' })
        expect(body.detail).toMatchObject({ id: body.proposals[0].id, resource: body.proposals[0].resource })
      }
      // One asked for by id is shown in full; the queue is then every status's.
      const one = await f.api(f.as('writer'), 'GET', docket(`/proposals?id=${proposals[1]}`))
      expect(one.body).toMatchObject({ status: 'all', detail: { id: proposals[1], by: 'service.new-2' } })
      // A writer is told what their confirmation would be worth; a reader is not.
      expect(typeof one.body.detail.confirmed).toBe('number')
      expect((await f.api(f.as('guest'), 'GET', docket(`/proposals?id=${proposals[1]}`))).body.detail.confirmed).toBeNull()
      expect((await f.api(f.as('writer'), 'GET', docket('/proposals?status=rejected'))).body).toMatchObject({ proposals: [], detail: null })
      expect(await f.api(f.as('writer'), 'GET', docket('/proposals?id=nope-nope'))).toMatchObject({ status: 404 })
      await refusesReads('/proposals')
    })

    it('proposals.decide: writers confirm or reject, only Decide accepts regardless, and a read-only token decides nothing', async () => {
      const decide = (who: ReturnType<UiFixture['as']>, id: string, body: Body, options = {}) => f.api(who, 'POST', docket(`/proposals/${id}/decision`), body, options)
      // Refused: a reader, a read-only token, a writer accepting regardless, no reason, no CSRF token.
      expect(await decide(f.as('guest'), proposals[0] as string, { decision: 'confirm' })).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      expect(await decide(f.bearer('adminReadOnly'), proposals[0] as string, { decision: 'confirm' })).toMatchObject({ status: 403, body: { error: 'read_only' } })
      expect(await decide(f.as('writer'), proposals[0] as string, { decision: 'accept', reason: 'trust me' })).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      expect(await decide(f.as('writer'), proposals[0] as string, { decision: 'reject', reason: '  ' })).toMatchObject({ status: 400, body: { error_description: 'Say why it is rejected.' } })
      expect(await decide(f.as('writer'), proposals[0] as string, { decision: 'confirm' }, { csrf: false })).toMatchObject({ status: 403, body: { error: 'csrf' } })
      expect(await decide(f.as('writer'), 'no-such-proposal', { decision: 'confirm' })).toMatchObject({ status: 404 })
      expect(await decide(f.as('outsider'), proposals[0] as string, { decision: 'confirm' })).toMatchObject({ status: 404 })
      expect((await f.api(f.as('writer'), 'GET', docket('/proposals'))).body.counts).toMatchObject({ pending: 3 })

      // A writer confirms one by session (scored like any other evidence), and rejects another by token.
      const confirmed = await decide(f.as('writer'), proposals[0] as string, { decision: 'confirm', note: 'I saw it' })
      expect(confirmed.status).toBe(200)
      f.conforms('proposals.decide', confirmed.body)
      expect(confirmed.body).toMatchObject({ decision: 'confirm', changed: true, proposal: { score: expect.any(Number), threshold: expect.any(Number) } })
      const rejected = await decide(f.bearer('writer'), proposals[1] as string, { decision: 'reject', reason: 'wrong successor' })
      expect(rejected).toMatchObject({ status: 200, body: { decision: 'reject', proposal: { status: 'rejected' } } })
      // An admin accepts the last regardless.
      const accepted = await decide(f.as('admin'), proposals[2] as string, { decision: 'accept', reason: 'known good' })
      expect(accepted).toMatchObject({ status: 200, body: { decision: 'accept', proposal: { status: 'accepted' } } })
      const after = (await f.api(f.as('writer'), 'GET', docket('/proposals?status=all'))).body
      expect(after.counts.rejected).toBe(1)
      expect(after.counts.accepted).toBeGreaterThanOrEqual(1)

      // Each decision is in the audit log as the API call, by whoever made it and through what.
      const events = (await f.api(f.as('owner'), 'GET', f.acct('/audit?docket=main&action=api.proposals.decide'))).body.events as Body[]
      expect(events.filter((event) => event.outcome === 'ok').map((event) => event.actor)).toEqual(
        expect.arrayContaining([`user:${f.ids.writer}`, `user:${f.ids.admin}`, expect.stringMatching(/^token:/)]),
      )
      expect(events.some((event) => event.outcome === 'denied')).toBe(true)
    })
  })

  describe('the documents', () => {
    const doc = (id: string, title: string) => `---\nid: service.${id}\ntype: service\ntitle: ${title}\n---\n\nWhat ${title} does.\n`

    it('documents.import: writes docket Markdown at its canonical path, a new revision when it is already there', async () => {
      const imported = await f.api(f.as('writer'), 'POST', docket('/documents'), { files: [{ name: 'billing.md', text: doc('billing', 'Billing') }, { name: 'bad.md', text: 'no frontmatter' }] })
      expect(imported.status).toBe(200)
      f.conforms('documents.import', imported.body)
      expect(imported.body).toMatchObject({ written: ['service.billing'], unchanged: 0, problems: [expect.stringMatching(/^bad\.md: /)] })
      // The same text again changes nothing; new text is revision 2, here by token.
      expect((await f.api(f.bearer('writer'), 'POST', docket('/documents'), { files: [{ name: 'billing.md', text: doc('billing', 'Billing') }] })).body).toMatchObject({ written: [], unchanged: 1 })
      expect((await f.api(f.bearer('writerMain'), 'POST', docket('/documents'), { files: [{ name: 'billing.md', text: doc('billing', 'Billing v2') }] })).body).toMatchObject({ written: ['service.billing'] })
      // Refused: a reader, a read-only token, a token that does not reach the docket, no CSRF token, an empty import.
      const one = { files: [{ name: 'x.md', text: doc('x', 'X') }] }
      expect(await f.api(f.as('guest'), 'POST', docket('/documents'), one)).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      expect(await f.api(f.bearer('adminReadOnly'), 'POST', docket('/documents'), one)).toMatchObject({ status: 403, body: { error: 'read_only' } })
      expect(await f.api(f.bearer('writerMain'), 'POST', docket('/documents', 'other'), one)).toMatchObject({ status: 403 })
      expect(await f.api(f.as('writer'), 'POST', docket('/documents'), one, { csrf: false })).toMatchObject({ status: 403, body: { error: 'csrf' } })
      expect(await f.api(f.as('writer'), 'POST', docket('/documents'), { files: [] })).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
      expect(await f.api(f.as('outsider'), 'POST', docket('/documents'), one)).toMatchObject({ status: 404 })
    })

    it('documents.list and documents.get: the documents with their findings, and one with every revision', async () => {
      const listed = await f.api(f.as('guest'), 'GET', docket('/documents'))
      expect(listed.status).toBe(200)
      f.conforms('documents.list', listed.body)
      const billing = listed.body.documents.find((each: Body) => each.resource_id === 'service.billing')
      expect(billing).toMatchObject({ path: '.docket/resources/service/billing.md', title: 'Billing v2', origin: 'cloud', revision: 2, created_by: `@${f.logins.writer}` })
      const path = encodeURIComponent(billing.path)
      for (const who of [f.as('guest'), f.bearer('writerOAuth'), f.bearer('adminReadOnly')]) {
        const one = await f.api(who, 'GET', docket(`/document?path=${path}`))
        expect(one.status).toBe(200)
        f.conforms('documents.get', one.body)
        expect(one.body).toMatchObject({ document: { resource_id: 'service.billing', revision: 2 }, shown: { revision: 2, current: true, body: '\nWhat Billing v2 does.\n' } })
        expect(one.body.revisions.map((revision: Body) => revision.revision)).toEqual([2, 1])
      }
      const first = await f.api(f.as('guest'), 'GET', docket(`/document?path=${path}&rev=1`))
      expect(first.body.shown).toMatchObject({ revision: 1, current: false, frontmatter: expect.stringContaining('title: Billing') })
      expect(await f.api(f.as('guest'), 'GET', docket(`/document?path=${path}&rev=9`))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('guest'), 'GET', docket('/document?path=.docket/resources/service/none.md'))).toMatchObject({ status: 404 })
      await refusesReads('/documents')
      await refusesReads(`/document?path=${path}`)
    })

    it('documents.retire: retires a document for whoever writes on the docket, audited as the API call', async () => {
      const path = encodeURIComponent('.docket/resources/service/billing.md')
      expect(await f.api(f.as('guest'), 'DELETE', docket(`/document?path=${path}`))).toMatchObject({ status: 403 })
      expect(await f.api(f.bearer('adminReadOnly'), 'DELETE', docket(`/document?path=${path}`))).toMatchObject({ status: 403, body: { error: 'read_only' } })
      const retired = await f.api(f.as('writer'), 'DELETE', docket(`/document?path=${path}`))
      expect(retired).toMatchObject({ status: 200, body: { resource_id: 'service.billing' } })
      f.conforms('documents.retire', retired.body)
      expect(await f.api(f.as('writer'), 'DELETE', docket(`/document?path=${path}`))).toMatchObject({ status: 404 })
      expect((await f.api(f.as('writer'), 'GET', docket('/documents'))).body.documents.map((each: Body) => each.resource_id)).not.toContain('service.billing')
      const events = (await f.api(f.as('owner'), 'GET', f.acct('/audit?docket=main&action=api.documents.retire'))).body.events as Body[]
      expect(events.find((event) => event.outcome === 'ok')).toMatchObject({ actor: `user:${f.ids.writer}`, target: ['service.billing'] })
    })
  })

  describe('the record', () => {
    it('records.vocabulary, records.history and records.explain: what the graph tab reads besides the graph', async () => {
      const vocabulary = await f.api(f.as('guest'), 'GET', docket('/records/vocabulary'))
      expect(vocabulary.status).toBe(200)
      f.conforms('records.vocabulary', vocabulary.body)
      expect(vocabulary.body.types.map((type: Body) => type.name)).toEqual(['service'])
      expect(vocabulary.body.sources).toEqual([expect.objectContaining({ name: 'person', requires: [], requires_any: [] })])
      const history = await f.api(f.bearer('writerOAuth'), 'GET', docket('/records/history'))
      expect(history.status).toBe(200)
      f.conforms('records.history', history.body)
      expect(history.body.activity.some((entry: Body) => entry.resourceId === 'service.ledger')).toBe(true)
      const explained = await f.api(f.bearer('adminReadOnly'), 'GET', docket('/records/explain?id=service.ledger'))
      expect(explained).toMatchObject({ status: 200, body: { explained: { confidence: 0.5 } } })
      f.conforms('records.explain', explained.body)
      expect(await f.api(f.as('guest'), 'GET', docket('/records/explain?id=service.none'))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('guest'), 'GET', docket('/records/explain?id=service.ledger&rel=uses&target=x'))).toMatchObject({ status: 404 })
      for (const path of ['/records/vocabulary', '/records/history', '/records/explain?id=service.ledger']) await refusesReads(path)
    })

    it('records.write, records.link and records.evidence: captures by whoever writes, refused with the validator’s codes', async () => {
      const evidence = [{ source: 'person', note: 'saw it' }]
      const written = await f.api(f.as('writer'), 'POST', docket('/records'), { id: 'service.queue', type: 'service', title: 'Queue', evidence })
      expect(written).toMatchObject({ status: 200, body: { id: 'service.queue', created: true, changed: true } })
      f.conforms('records.write', written.body)
      // The same again from the same writer adds nothing.
      expect((await f.api(f.as('writer'), 'POST', docket('/records'), { id: 'service.queue', type: 'service', title: 'Queue', evidence })).body).toMatchObject({
        created: false,
        changed: false,
      })
      const more = await f.api(f.bearer('writerMain'), 'POST', docket('/records/evidence'), { id: 'service.queue', evidence: [{ source: 'person', note: 'again' }] })
      expect(more).toMatchObject({ status: 200, body: { changed: true } })
      // An unknown type is refused, with the validator's code; nothing is written.
      const refusedWrite = await f.api(f.as('writer'), 'POST', docket('/records'), { id: 'robot.x', type: 'robot', title: 'X', evidence })
      expect(refusedWrite).toMatchObject({ status: 400, body: { error: 'invalid_request', issues: [expect.objectContaining({ code: expect.any(String) })] } })
      expect((await f.api(f.as('writer'), 'GET', docket('/graph'))).body.entities.map((entity: Body) => entity.id)).not.toContain('robot.x')
      expect(await f.api(f.as('writer'), 'POST', docket('/records/links'), { id: 'service.none', rel: 'uses', target: 'service.queue' })).toMatchObject({
        status: 400,
        body: { error_description: 'There is no resource service.none in this docket.' },
      })
      // Refused: a reader, a read-only token, a docket the token does not reach, no CSRF token, an outsider.
      const one = { id: 'service.y', type: 'service', title: 'Y', evidence }
      expect(await f.api(f.as('guest'), 'POST', docket('/records'), one)).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      expect(await f.api(f.bearer('adminReadOnly'), 'POST', docket('/records'), one)).toMatchObject({ status: 403, body: { error: 'read_only' } })
      expect(await f.api(f.bearer('writerMain'), 'POST', docket('/records', 'other'), one)).toMatchObject({ status: 403 })
      expect(await f.api(f.as('writer'), 'POST', docket('/records'), one, { csrf: false })).toMatchObject({ status: 403, body: { error: 'csrf' } })
      expect(await f.api(f.as('outsider'), 'POST', docket('/records'), one)).toMatchObject({ status: 404 })
      // Who wrote it: a session through the web, a token as itself.
      const activity = (await f.api(f.as('writer'), 'GET', docket('/activity'))).body.events as Body[]
      const queue = activity.filter((event) => event.resource_id === 'service.queue')
      expect(queue.map((event) => event.channel).sort()).toEqual(['cli', 'ui'])
    })

    it('dockets.rebuild: queues a rebuild for whoever publishes the ontology', async () => {
      expect(await f.api(f.as('writer'), 'POST', docket('/rebuild'))).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      expect(await f.api(f.bearer('adminReadOnly'), 'POST', docket('/rebuild'))).toMatchObject({ status: 403, body: { error: 'read_only' } })
      expect((await f.api(f.as('admin'), 'POST', docket('/rebuild'))).status).toBe(204)
      const events = (await f.api(f.as('owner'), 'GET', f.acct('/audit?docket=main&action=api.dockets.rebuild'))).body.events as Body[]
      // The writer's refusal is in the account's log; a read-only token is refused before the call names an account.
      expect(events.map((event) => event.outcome).sort()).toEqual(['denied', 'ok'])
    })
  })

})
