import { readFileSync } from 'node:fs'

import { ONTOLOGY_TEMPLATES } from '@chrisjowen/docket'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseDocument } from 'yaml'

import { STORE_KINDS, TEST_PG_URL, createTestStore, seedWorkspace, type TestStore } from '../../test/postgres.js'
import { confidenceModel, type ConfidenceModel, type Ontology, type PeopleDirectory } from '../docket.js'
import type { ConfidencePort, StoreContext } from '../ports.js'
import type { Writer } from '../write/inputs.js'
import {
  checkDraft,
  createDraft,
  evaluate,
  liveSupersessions,
  openProposals,
  pendingProposals,
  postgresStore,
  promoteProposals,
  publish,
  supersedeResource,
  writeResource
} from './index.js'
import { parseDraft } from '../ontology/check.js'

const NOW = new Date('2026-11-20T09:30:00.000Z')
const SDLC = readFileSync(ONTOLOGY_TEMPLATES.sdlc as string, 'utf8')
const owner = { actor: 'user:owner', login: 'owner' }

/** docket's default ontology with one more policy: a staff engineer's word, at 0.9. */
const WITH_STAFF = SDLC.replace(
  '    - name: A lead said so\n',
  '    - name: A staff engineer said so\n      when: { source: person, role: staff }\n      score: 0.9\n    - name: A lead said so\n'
)

/**
 * A port as Docket Cloud's trust registry is one: docket's model over the
 * people directory, with what the deployment attests about people on top -
 * here, that each person in `roles` holds that role, which the people
 * directory does not say. It records the workspaces it was asked about.
 */
function attesting(people: PeopleDirectory, roles: Record<string, string>, asked: string[] = []): ConfidencePort {
  return (ontology: Ontology, workspaceId: string): ConfidenceModel => {
    asked.push(workspaceId)
    const model = confidenceModel(ontology, { people })
    return {
      ...model,
      registry: {
        attributes: (source, instance) => (source === 'person' && roles[instance] ? { role: roles[instance] } : model.registry.attributes(source, instance)),
        ...(model.registry.instance ? { instance: model.registry.instance } : {})
      }
    }
  }
}

/**
 * The store's confidence port: with one, every score the store computes is
 * the port's - supersede proposals, the change check, publish-time promotion.
 * docket's default ontology prices Tom, whom the people directory gives no
 * role, at 0.70 against a 0.75 bar; the port attests a role that prices him
 * higher.
 */
describe.skipIf(!TEST_PG_URL).each(STORE_KINDS)('the confidence port over $name', (kind) => {
  let org: TestStore
  const people: PeopleDirectory = { people: { dana: { attributes: { role: 'lead' } }, tom: { attributes: {} } } }
  const writer = (workspaceId: string, principal = 'tom'): Writer => ({
    workspaceId,
    actor: `token:${principal}`,
    label: `${principal}-agent`,
    channel: 'mcp',
    requestId: `req-${principal}`,
    principal
  })
  const asPeople = <T>(fn: (ctx: StoreContext) => Promise<T>) => org.as((ctx) => fn({ ...ctx, people }))
  const asPort = <T>(port: ConfidencePort, fn: (ctx: StoreContext) => Promise<T>) => org.as((ctx) => fn({ ...ctx, people, confidence: port }))
  const propose = (ctx: StoreContext, workspaceId: string, id: string, by: string) =>
    supersedeResource(ctx, writer(workspaceId), { id, by, reason: `${by} replaced ${id}.`, evidence: [{ note: 'I heard so.' }] }, { now: () => NOW })
  const seed = async (slug: string, ids: string[]) => {
    const workspaceId = await org.as((ctx) => seedWorkspace(ctx, { slug, ontology: SDLC }))
    for (const id of ids) {
      await asPeople((ctx) => writeResource(ctx, writer(workspaceId), { id, type: 'team', title: id, evidence: [{ source: 'code', path: 'CODEOWNERS' }] }, { now: () => NOW }))
    }
    return workspaceId
  }

  beforeAll(async () => {
    org = await createTestStore(kind)
  })
  afterAll(() => org?.drop())

  it('scores a supersede proposal with the port when it is written, read and promoted', async () => {
    const workspaceId = await seed('supersede', ['team.a', 'team.b', 'team.c', 'team.d'])
    const asked: string[] = []
    const lead = attesting(people, { tom: 'lead' }, asked)

    // The people directory alone leaves Tom's word short of the bar.
    const alone = await asPeople((ctx) => propose(ctx, workspaceId, 'team.a', 'team.b'))
    expect(alone.proposal).toMatchObject({ status: 'pending', score: 0.7, threshold: 0.75 })

    // The port attests Tom a lead: his word carries the next one when it is written.
    const carried = await asPort(lead, (ctx) => propose(ctx, workspaceId, 'team.c', 'team.d'))
    expect(carried.proposal).toMatchObject({ status: 'accepted', score: 0.85, threshold: 0.75 })
    expect(asked.length).toBeGreaterThan(0)
    expect(new Set(asked)).toEqual(new Set([workspaceId]))

    // The pending one, read through the port, already clears: live, and no longer open.
    expect(await asPeople((ctx) => openProposals(ctx, workspaceId, NOW))).toEqual([expect.objectContaining({ id: 'team.a', score: 0.7 })])
    expect(await asPort(lead, (ctx) => openProposals(ctx, workspaceId, NOW))).toEqual([])
    expect((await asPort(lead, (ctx) => pendingProposals(ctx, workspaceId, NOW))).map((each) => [each.supersession.resourceId, each.score.score, each.score.clears])).toEqual([
      ['team.a', 0.85, true]
    ])
    expect((await asPeople((ctx) => liveSupersessions(ctx, workspaceId, NOW))).map((each) => each.resourceId)).toEqual(['team.c'])
    expect((await asPort(lead, (ctx) => liveSupersessions(ctx, workspaceId, NOW))).map((each) => each.resourceId)).toEqual(['team.a', 'team.c'])

    // Promoting without the port leaves it pending; with it, records it accepted.
    expect(await asPeople((ctx) => promoteProposals(ctx, workspaceId, NOW))).toEqual([])
    expect(await asPort(lead, (ctx) => promoteProposals(ctx, workspaceId, NOW))).toEqual([
      expect.objectContaining({ resourceId: 'team.a', status: 'accepted', score: 0.85, decidedBy: 'score' })
    ])
  })

  it('takes the port from postgresStore', async () => {
    const workspaceId = await seed('runner', ['team.e', 'team.f'])
    const store = postgresStore({ pool: org.pool, schema: org.schema, codec: org.codec, people, confidence: attesting(people, { tom: 'lead' }) })
    const carried = await store.run((ctx) => propose(ctx, workspaceId, 'team.e', 'team.f'))
    expect(carried.proposal).toMatchObject({ status: 'accepted', score: 0.85 })
  })

  it("scores the ontology check's rescores and proposal changes, and publish-time promotion, with the port", async () => {
    const workspaceId = await seed('check', ['team.g', 'team.h'])
    // A resource only Tom vouches for, and a proposal only Tom's word backs: 0.70 by every model under v1.
    await asPeople((ctx) => writeResource(ctx, writer(workspaceId), { id: 'team.said', type: 'team', title: 'Said', evidence: [{ note: 'Tom says so.' }] }, { now: () => NOW }))
    const staff = attesting(people, { tom: 'staff' })
    const proposed = await asPort(staff, (ctx) => propose(ctx, workspaceId, 'team.g', 'team.h'))
    expect(proposed.proposal).toMatchObject({ status: 'pending', score: 0.7 })

    // The people directory gives Tom no role, so the staff policy changes nothing for it.
    const plain = await asPeople((ctx) => checkDraft(ctx, workspaceId, WITH_STAFF))
    expect(plain.proposals).toEqual([])
    expect(plain.rescored.some((each) => each.resourceId === 'team.said')).toBe(false)

    // The port attests Tom staff: the draft would carry his proposal and rescore what he vouches for.
    const scored = await asPort(staff, (ctx) => checkDraft(ctx, workspaceId, WITH_STAFF))
    expect(scored.classification).toBe('rescore')
    expect(scored.proposals).toEqual([
      expect.objectContaining({ proposal: proposed.proposal?.id, resource: 'team.g', status: 'pending', before: 0.7, after: 0.9, threshold: 0.75, change: 'would-accept' })
    ])
    expect(scored.rescored).toContainEqual(expect.objectContaining({ resourceId: 'team.said', before: 0.7, after: 0.9 }))
    // The rest of the check is docket's, as without the port.
    expect({ ...scored, proposals: [], rescored: [], classification: plain.classification }).toEqual({ ...plain, rescored: [] })
    const evaluated = await asPort(staff, (ctx) => evaluate(ctx, workspaceId, parseDraft(WITH_STAFF).ontology))
    expect(evaluated.check.proposals).toEqual(scored.proposals)

    // Publishing the draft through the port records the proposal accepted.
    const published = await asPort(staff, async (ctx) => {
      const draft = await createDraft(ctx.tx, workspaceId, { yaml: WITH_STAFF, source: 'editor', author: owner.actor })
      return publish(ctx, workspaceId, draft.id, { expectedHead: 1, publisher: owner })
    })
    expect(published.number).toBe(2)
    expect(published.checkResult?.proposals).toEqual(scored.proposals)
    expect((await asPeople((ctx) => liveSupersessions(ctx, workspaceId, NOW))).map((each) => [each.resourceId, each.status, each.score])).toEqual([['team.g', 'accepted', 0.9]])
  })

  it("gives docket's own check, migration and all, through a port that scores as the people directory does", async () => {
    const workspaceId = await seed('parity', ['team.k', 'team.l'])
    await asPeople((ctx) => writeResource(ctx, writer(workspaceId), { id: 'team.vouched', type: 'team', title: 'Vouched', evidence: [{ note: 'Tom says so.' }] }, { now: () => NOW }))
    await asPeople((ctx) => propose(ctx, workspaceId, 'team.k', 'team.l'))
    // Teams become squads, and Tom's word is worth more: the migration rewrites every cloud team, with the publisher's evidence.
    const doc = parseDocument(WITH_STAFF.replace('      when: { source: person }\n      score: 0.7', '      when: { source: person }\n      score: 0.8'))
    doc.setIn(['resourceTypes', 'squad'], doc.getIn(['resourceTypes', 'team']))
    doc.deleteIn(['resourceTypes', 'team'])
    const draft = doc.toString()
    const migration = [{ op: 'renameType' as const, from: 'team', to: 'squad' }]
    const same = attesting(people, {})

    const plain = await asPeople((ctx) => checkDraft(ctx, workspaceId, draft, { migration }))
    expect(plain.migrated.length).toBeGreaterThan(0)
    expect(plain.rescored).toContainEqual(expect.objectContaining({ resourceId: 'team.vouched', before: 0.7 }))
    expect(plain.proposals).toEqual([expect.objectContaining({ resource: 'team.k', change: 'would-accept' })])
    expect(await asPort(same, (ctx) => checkDraft(ctx, workspaceId, draft, { migration }))).toEqual(plain)
    const ontology = parseDraft(draft).ontology
    expect(await asPort(same, (ctx) => evaluate(ctx, workspaceId, ontology, { migration }))).toEqual(await asPeople((ctx) => evaluate(ctx, workspaceId, ontology, { migration })))
  })

  it('leaves a publish without the port to the people directory', async () => {
    const workspaceId = await seed('unported', ['team.i', 'team.j'])
    await asPort(attesting(people, { tom: 'staff' }), (ctx) => propose(ctx, workspaceId, 'team.i', 'team.j'))
    await asPeople(async (ctx) => {
      const draft = await createDraft(ctx.tx, workspaceId, { yaml: WITH_STAFF, source: 'editor', author: owner.actor })
      return publish(ctx, workspaceId, draft.id, { expectedHead: 1, publisher: owner })
    })
    expect(await asPeople((ctx) => liveSupersessions(ctx, workspaceId, NOW))).toEqual([])
    expect(await asPeople((ctx) => openProposals(ctx, workspaceId, NOW))).toEqual([expect.objectContaining({ id: 'team.i', score: 0.7 })])
  })
})
