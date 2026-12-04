import { readFileSync } from 'node:fs'

import { ONTOLOGY_TEMPLATES } from '@chrisjowen/docket'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { STORE_KINDS, TEST_PG_URL, createTestStore, seedWorkspace, type TestStore } from '../../test/postgres.js'
import type { LimitMessages } from '../ports.js'
import type { Writer } from '../write/inputs.js'
import { createWorkspace, insertWorkspace, pushDocuments, putDocument, writeResource } from './index.js'

const SDLC = readFileSync(ONTOLOGY_TEMPLATES.sdlc as string, 'utf8')
const owner = { actor: 'user:owner', login: 'owner' }
const team = (id: string) => `---\nid: ${id}\ntype: team\ntitle: ${id}\n---\n`

/** A deployment's own wording, as Docket Cloud names the plan that sets each limit. */
const messages: LimitMessages = {
  documents: (limit) => `The free plan holds up to ${limit} documents in a docket.`,
  workspaces: (limit) => `The free plan holds up to ${limit} dockets.`
}

/** The store's limits, refused in the deployment's words when it gives them, in the store's own otherwise. */
describe.skipIf(!TEST_PG_URL).each(STORE_KINDS)('limit messages over $name', (kind) => {
  let org: TestStore
  let workspaceId: string
  const writer = (): Writer => ({ workspaceId, actor: 'token:tom', label: 'tom-agent', channel: 'mcp', requestId: 'req-tom', principal: 'tom' })

  beforeAll(async () => {
    org = await createTestStore(kind)
    workspaceId = await org.as((ctx) => seedWorkspace(ctx, { slug: 'limits', ontology: SDLC }))
    for (const id of ['team.one', 'team.two']) {
      await org.as((ctx) => putDocument(ctx, { workspaceId, path: `.docket/resources/team/${id.slice(5)}.md`, raw: team(id), origin: 'cloud', actor: 'user:x' }))
    }
  })
  afterAll(() => org?.drop())

  it('words the document limit of a write as the deployment does', async () => {
    const put = (limits: Parameters<TestStore['limited']>[0]) =>
      org.limited(limits).run((ctx) => putDocument(ctx, { workspaceId, path: '.docket/resources/team/three.md', raw: team('team.three'), origin: 'cloud', actor: 'user:x' }))
    await expect(put({ documentsPerWorkspace: 2 })).rejects.toMatchObject({ code: 'limit', message: 'A workspace holds at most 2 documents.' })
    await expect(put({ documentsPerWorkspace: 2, messages })).rejects.toMatchObject({ code: 'limit', message: 'The free plan holds up to 2 documents in a docket.' })
    // A write tool's refusal carries it too.
    const written = await org
      .limited({ documentsPerWorkspace: 2, messages })
      .run((ctx) => writeResource(ctx, writer(), { id: 'team.four', type: 'team', title: 'Four', evidence: [{ source: 'code', path: 'CODEOWNERS' }] }))
    expect(written.diagnostics).toContainEqual(expect.objectContaining({ code: 'document-limit', message: 'The free plan holds up to 2 documents in a docket.' }))
  })

  it("words the document limit of a push as the deployment does", async () => {
    const push = (limits: Parameters<TestStore['limited']>[0]) =>
      org
        .limited(limits)
        .run((ctx) => pushDocuments(ctx, writer(), { checkout: 'docket-co-1', upsert: [{ path: '.docket/resources/team/five.md', raw: team('team.five') }], remove: [] }, { dryRun: true }))
    expect((await push({ documentsPerWorkspace: 2 })).diagnostics).toContainEqual(
      expect.objectContaining({ code: 'document-limit', message: 'A workspace holds at most 2 documents here.' })
    )
    const worded = await push({ documentsPerWorkspace: 2, messages })
    expect(worded.ok).toBe(false)
    expect(worded.diagnostics).toContainEqual(expect.objectContaining({ code: 'document-limit', message: 'The free plan holds up to 2 documents in a docket.' }))
  })

  it('words the workspace limit as the deployment does', async () => {
    const { rows } = await org.as(({ tx }) => tx.query<{ count: string }>('SELECT count(*) FROM workspaces'))
    const limit = Number(rows[0]?.count)
    const create = (slug: string, limits: Parameters<TestStore['limited']>[0]) =>
      org.limited(limits).run((ctx) => createWorkspace(ctx, { name: slug, slug, start: { template: 'sdlc' }, publisher: owner }))
    await expect(create('over', { workspaces: limit })).rejects.toMatchObject({ code: 'limit', message: `This store holds at most ${limit} workspaces.` })
    await expect(create('over', { workspaces: limit, messages })).rejects.toMatchObject({ code: 'limit', message: `The free plan holds up to ${limit} dockets.` })
    // A host's messages as a class: each hook runs on the host's object.
    class PlanMessages implements LimitMessages {
      constructor(private readonly plan: string) {}
      documents(limit: number) {
        return `The ${this.plan} plan holds up to ${limit} documents in a docket.`
      }
      workspaces(limit: number) {
        return `The ${this.plan} plan holds up to ${limit} dockets.`
      }
    }
    await expect(create('over', { workspaces: limit, messages: new PlanMessages('team') })).rejects.toMatchObject({ code: 'limit', message: `The team plan holds up to ${limit} dockets.` })
    await expect(
      org.limited({ documentsPerWorkspace: 2, messages: new PlanMessages('team') }).run((ctx) =>
        putDocument(ctx, { workspaceId, path: '.docket/resources/team/six.md', raw: team('team.six'), origin: 'cloud', actor: 'user:x' })
      )
    ).rejects.toMatchObject({ code: 'limit', message: 'The team plan holds up to 2 documents in a docket.' })
    await expect(org.as(({ tx }) => insertWorkspace(tx, { name: 'Over', slug: 'over', createdBy: 'user:owner', maxWorkspaces: limit, limitMessage: (n) => `Only ${n}.` }))).rejects.toMatchObject({
      code: 'limit',
      message: `Only ${limit}.`
    })
  })
})
