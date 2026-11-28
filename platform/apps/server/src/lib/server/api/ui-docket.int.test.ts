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
// Loading the app's hooks and the API, and making the account, takes longer than a test's default when suites run together.
vi.setConfig({ hookTimeout: 120_000 })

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
      // The refusal is kept, as the page kept it: in the activity log, and as invalid in the audit log.
      expect(((await f.api(f.as('writer'), 'GET', docket('/activity'))).body.events as Body[]).find((event) => event.resource_id === 'robot.x')).toMatchObject({ outcome: 'refused' })
      expect(((await f.api(f.as('owner'), 'GET', f.acct('/audit?docket=main&action=api.records.write'))).body.events as Body[]).map((event) => event.outcome)).toContain('invalid')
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

  describe('the schema', () => {
    const next = ONTOLOGY.replace('    description: A service.', '    description: A service we run.')

    it('ontology.get, ontology.versions and ontology.export: the head for readers, drafts for whoever proposes', async () => {
      const reader = await f.api(f.as('guest'), 'GET', docket('/ontology'))
      expect(reader.status).toBe(200)
      f.conforms('ontology.get', reader.body)
      expect(reader.body).toMatchObject({ head: { number: 1 }, drafts: [], draft: null, usage: { types: { service: expect.any(Number) } }, trust: { manage: false } })
      expect((await f.api(f.as('owner'), 'GET', docket('/ontology'))).body.trust.manage).toBe(true)
      const versions = await f.api(f.bearer('writerOAuth'), 'GET', docket('/ontology/versions'))
      expect(versions).toMatchObject({ status: 200, body: { versions: [{ number: 1 }] } })
      f.conforms('ontology.versions', versions.body)
      const exported = await f.api(f.bearer('adminReadOnly'), 'GET', docket('/ontology/export'))
      expect(exported).toMatchObject({ status: 200, body: { number: 1, filename: 'entities.yaml', yaml: expect.stringContaining('resourceTypes') } })
      expect(await f.api(f.as('guest'), 'GET', docket('/ontology/export?v=9'))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('writer'), 'GET', docket('/ontology/export', 'other'))).toMatchObject({ status: 404 })
      for (const path of ['/ontology', '/ontology/versions', '/ontology/export']) await refusesReads(path)
    })

    it('drafts: an admin starts, checks, saves and publishes one; a reader may not propose, nor a read-only token, and a writer may not publish', async () => {
      expect(await f.api(f.as('guest'), 'POST', docket('/ontology/drafts'), {})).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      expect(await f.api(f.bearer('adminReadOnly'), 'POST', docket('/ontology/drafts'), {})).toMatchObject({ status: 403, body: { error: 'read_only' } })
      expect(await f.api(f.as('guest'), 'POST', docket('/ontology/check'), { yaml: next })).toMatchObject({ status: 403 })
      const started = await f.api(f.as('admin'), 'POST', docket('/ontology/drafts'), { from: 'head' })
      expect(started.status).toBe(201)
      const id = started.body.id as string
      expect((await f.api(f.as('admin'), 'GET', docket(`/ontology?draft=${id}`))).body).toMatchObject({ draft: { id, parent_number: 1 }, drafts: [{ id }] })
      // A guest sees no drafts.
      expect((await f.api(f.as('guest'), 'GET', docket(`/ontology?draft=${id}`))).body).toMatchObject({ draft: null, drafts: [] })
      const check = await f.api(f.as('admin'), 'POST', docket('/ontology/check'), { yaml: next })
      expect(check).toMatchObject({ status: 200, body: { ok: true, check: expect.any(Object) } })
      f.conforms('ontology.check', check.body)
      expect((await f.api(f.as('admin'), 'POST', docket('/ontology/check'), { yaml: 'version: nope' })).body).toMatchObject({ ok: false })
      expect((await f.api(f.as('admin'), 'POST', docket('/ontology/convert'), { yaml: next })).body).toMatchObject({ ok: true })
      expect((await f.api(f.as('admin'), 'POST', docket('/ontology/score'), { yaml: next, source: 'person' })).body).toMatchObject({ ok: true })
      expect(await f.api(f.as('admin'), 'PUT', docket(`/ontology/drafts/${id}`), { yaml: 'not: [an ontology' })).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
      expect((await f.api(f.as('admin'), 'PUT', docket(`/ontology/drafts/${id}`), { yaml: next, message: 'Says what it is' })).status).toBe(200)
      // Published against a stale head: refused; against the head: v2.
      expect(await f.api(f.as('admin'), 'POST', docket(`/ontology/drafts/${id}/publish`), { expected_head: 0 })).toMatchObject({ status: 409, body: { error: 'conflict' } })
      expect(await f.api(f.as('writer'), 'POST', docket(`/ontology/drafts/${id}/publish`), { expected_head: 1 })).toMatchObject({ status: 403 })
      const published = await f.api(f.as('admin'), 'POST', docket(`/ontology/drafts/${id}/publish`), { expected_head: 1 })
      expect(published).toMatchObject({ status: 200, body: { number: 2 } })
      expect((await f.api(f.as('guest'), 'GET', docket('/summary'))).body.schema).toMatchObject({ version: 2, message: 'Says what it is' })
      // An old version as a draft, then discarded; a rollback publishes v1's text as v3.
      const back = await f.api(f.as('admin'), 'POST', docket('/ontology/drafts'), { from: 'v1' })
      expect(back.status).toBe(201)
      expect((await f.api(f.as('admin'), 'DELETE', docket(`/ontology/drafts/${back.body.id}`))).status).toBe(204)
      expect(await f.api(f.as('admin'), 'POST', docket('/ontology/versions/1/rollback'), { expected_head: 1 })).toMatchObject({ status: 409 })
      expect((await f.api(f.as('admin'), 'POST', docket('/ontology/versions/1/rollback'), { expected_head: 2 })).body).toMatchObject({ number: 3 })
      const actions = ((await f.api(f.as('owner'), 'GET', f.acct('/audit?docket=main&limit=500'))).body.events as Body[]).filter((event) => event.outcome === 'ok').map((event) => event.action)
      expect(actions).toEqual(expect.arrayContaining(['api.ontology.drafts.create', 'api.ontology.drafts.update', 'api.ontology.publish', 'api.ontology.rollback', 'api.ontology.drafts.delete']))
    })

    it('trust.people.update and trust.sources.*: what the account attests, changed by whoever changes its settings', async () => {
      expect(await f.api(f.as('writer'), 'PUT', f.acct(`/people/${f.logins.writer}`), { attributes: { role: 'lead' } })).toMatchObject({ status: 403 })
      const person = await f.api(f.as('owner'), 'PUT', f.acct(`/people/${f.logins.writer}`), { attributes: { role: 'lead' } })
      expect(person).toMatchObject({ status: 200, body: { login: f.logins.writer, attributes: { role: 'lead' } } })
      f.conforms('trust.people.update', person.body)
      expect(await f.api(f.as('owner'), 'PUT', f.acct('/people/nobody-at-all'), { attributes: {} })).toMatchObject({ status: 404 })
      const source = await f.api(f.as('owner'), 'PUT', f.acct('/sources'), { source: 'person', instance: 'x', attributes: {} })
      expect([200, 400]).toContain(source.status)
      expect(await f.api(f.bearer('adminReadOnly'), 'PUT', f.acct('/sources'), { source: 'person', instance: 'x' })).toMatchObject({ status: 403, body: { error: 'read_only' } })
      expect(await f.api(f.as('outsider'), 'PUT', f.acct('/sources'), { source: 'person', instance: 'x' })).toMatchObject({ status: 404 })
      expect(await f.api(f.as('writer'), 'DELETE', f.acct('/sources?source=person&instance=x'))).toMatchObject({ status: 403 })
    })
  })

  // As the docket's MCP tab's own test did (it drove the page's server, which is gone).
  describe("tokens on a docket's MCP tab", () => {
    const tokenOf = async (prefix: string) =>
      (await f.org.db.admin.query<{ owner_id: string; read_only: boolean; dockets: string[] | null }>('SELECT owner_id, read_only, dockets FROM platform.api_tokens WHERE prefix = $1', [prefix])).rows[0]

    it('dockets.tokens.create: a personal token for this docket alone, whatever owner the request names', async () => {
      const made = await f.api(f.as('writer'), 'POST', docket('/tokens'), { name: 'test', days: 7, owner: f.ids.admin })
      expect(made.status).toBe(201)
      f.conforms('dockets.tokens.create', made.body)
      expect(made.body.token).toMatch(/^dkt_pat_/)
      expect(await tokenOf(made.body.prefix)).toEqual({ owner_id: f.ids.writer, read_only: false, dockets: [f.main] })
      // Only a person's own session makes one: never a token.
      expect(await f.api(f.bearer('writer'), 'POST', docket('/tokens'), { name: 'x' })).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      expect(await f.api(f.as('nobody'), 'POST', docket('/tokens'), { name: 'x' })).toMatchObject({ status: 403 })
      expect(await f.api(f.as('writer'), 'POST', docket('/tokens'), { name: 'x' }, { csrf: false })).toMatchObject({ status: 403, body: { error: 'csrf' } })
    })

    it("dockets.tokens.create: a reader's token is read-only, and so is one asked for read-only", async () => {
      const reader = await f.api(f.as('guest'), 'POST', docket('/tokens'), { name: 'test', days: 7 })
      expect(await tokenOf(reader.body.prefix)).toMatchObject({ owner_id: f.ids.guest, read_only: true })
      const narrowed = await f.api(f.as('writer'), 'POST', docket('/tokens'), { name: 'test', read_only: true })
      expect(await tokenOf(narrowed.body.prefix)).toMatchObject({ read_only: true })
    })

    it("dockets.credentials and dockets.tokens.revoke: everyone's tokens for whoever manages them, revocable when they reach this docket alone", async () => {
      const admin = await f.api(f.as('admin'), 'GET', docket('/credentials'))
      expect(admin.status).toBe(200)
      f.conforms('dockets.credentials', admin.body)
      expect(admin.body).toMatchObject({ manage: true, endpoint: `https://docket.example/mcp/${f.slug()}/main` })
      const others = (admin.body.tokens as Body[]).filter((token) => !token.mine)
      expect(others.length).toBeGreaterThan(0)
      const pinned = others.filter((token) => token.dockets?.length === 1)
      expect(pinned.every((token) => token.revocable)).toBe(true)
      expect(others.filter((token) => token.dockets === null).every((token) => !token.revocable)).toBe(true)
      // A reader sees only their own, and cannot revoke another's.
      const guest = await f.api(f.as('guest'), 'GET', docket('/credentials'))
      expect(guest.body).toMatchObject({ manage: false, read_only_here: true })
      expect((guest.body.tokens as Body[]).every((token) => token.mine)).toBe(true)
      const target = pinned[0] as Body
      expect(await f.api(f.as('guest'), 'DELETE', docket(`/tokens/${target.id}`))).toMatchObject({ status: 404 })
      expect((await f.api(f.as('admin'), 'DELETE', docket(`/tokens/${target.id}`))).status).toBe(204)
      expect((await f.api(f.as('admin'), 'GET', docket('/credentials'))).body.tokens.find((token: Body) => token.id === target.id)).toMatchObject({ status: 'revoked' })
      // A token covering every docket is its owner's to revoke, not this docket's admins'.
      const everywhere = others.find((token) => token.dockets === null) as Body
      expect(await f.api(f.as('admin'), 'DELETE', docket(`/tokens/${everywhere.id}`))).toMatchObject({ status: 404 })
      // Only a session reads the tab.
      expect(await f.api(f.bearer('admin'), 'GET', docket('/credentials'))).toMatchObject({ status: 403 })
      expect(await f.api(f.as('nobody'), 'GET', docket('/credentials'))).toMatchObject({ status: 403 })
      expect(await f.api(f.as('guest'), 'GET', docket('/credentials', 'other'))).toMatchObject({ status: 404 })
      expect(await f.api(f.as('outsider'), 'GET', docket('/credentials'))).toMatchObject({ status: 404 })
    })
  })
})
