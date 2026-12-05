import { readFileSync } from 'node:fs'

import { ONTOLOGY_TEMPLATES, type ToolResult } from '@chrisjowen/docket'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { STORE_KINDS, TEST_PG_URL, createTestStore, seedWorkspace, type TestStore } from '../../test/postgres.js'
import { confidenceModel, type Ontology, type PeopleDirectory } from '../docket.js'
import type { AuditOutcome, ConfidencePort, StoreContext } from '../ports.js'
import { openProposals, supersedeResource, writeResource } from '../postgres/index.js'
import type { Writer } from '../write/inputs.js'
import type { ToolContext, ToolOptions } from './context.js'
import { addEvidenceTool, getTool } from './tools/index.js'

const NOW = new Date('2026-11-20T09:30:00.000Z')
const VIEWER = 'https://docket.test/o/acme/w/platform/graph'

/*
 * The tool options a deployment shapes docket_get and docket_add_evidence
 * with (G5, G8), and the store's confidence port docket_get scores with
 * (G12), over Postgres: each absent answers as before.
 */
describe.skipIf(!TEST_PG_URL).each(STORE_KINDS)('tool options over $name', (kind) => {
  let org: TestStore
  let workspaceId: string
  const people: PeopleDirectory = { people: { dana: { attributes: { role: 'lead' } }, tom: { attributes: {} } } }
  let port: ConfidencePort | undefined
  const as = <T>(fn: (ctx: StoreContext) => Promise<T>) => org.as((ctx) => fn({ ...ctx, people, ...(port ? { confidence: port } : {}) }))
  const writer = (principal: string): Writer => ({ workspaceId, actor: `token:${principal}`, label: `${principal}-agent`, channel: 'mcp', requestId: `req-${principal}`, principal })
  const audits: { outcome: AuditOutcome; target: string[] }[] = []
  let proposal: string

  const context = (options: ToolOptions = {}): ToolContext => ({
    ...options,
    workspaceId,
    viewer: VIEWER,
    ontologyHistory: `${VIEWER}/history`,
    store: { run: (fn) => as(fn) },
    query: { search: vi.fn(), ask: vi.fn() },
    beforeModelCall: vi.fn(async () => undefined),
    actor: 'token:tom',
    userId: 'u-tom',
    writer: async () => writer('tom'),
    role: vi.fn(async () => 'editor' as const),
    audited: async <T>(fn: (ctx: StoreContext) => Promise<{ value: T; outcome: AuditOutcome; target: string[] }>) => {
      const done = await as(fn)
      audits.push({ outcome: done.outcome, target: done.target })
      return done.value
    }
  })
  const get = async (id: string, options?: ToolOptions) => {
    const result: ToolResult = await getTool(context(options)).tool.call({ id }, { source: vi.fn(), viewer: null })
    return result.structuredContent as Record<string, unknown>
  }
  const addEvidence = (supersession: string, options?: ToolOptions) =>
    addEvidenceTool(context(options)).tool.call({ supersession, evidence: [{ note: 'Seen on the team page.' }] }, { source: vi.fn(), viewer: null })

  beforeAll(async () => {
    org = await createTestStore(kind)
    workspaceId = await org.as((ctx) => seedWorkspace(ctx, { slug: 'platform', ontology: readFileSync(ONTOLOGY_TEMPLATES.sdlc as string, 'utf8') }))
    for (const id of ['team.old', 'team.new', 'team.newer', 'team.solo', 'team.next']) {
      await as((ctx) => writeResource(ctx, writer('tom'), { id, type: 'team', title: id, evidence: [{ source: 'code', path: 'CODEOWNERS' }] }, { now: () => NOW }))
    }
    // team.old: replaced by team.new on a lead's word, and a newer proposal (Tom's word alone) that it is team.newer.
    await as((ctx) => supersedeResource(ctx, writer('dana'), { id: 'team.old', by: 'team.new', reason: 'Renamed.', evidence: [{ note: 'Renamed in October.' }] }, { now: () => NOW }))
    const pending = await as((ctx) => supersedeResource(ctx, writer('tom'), { id: 'team.old', by: 'team.newer', reason: 'Renamed again.', evidence: [{ note: 'I heard so.' }] }, { now: () => NOW }))
    // team.solo: Tom's proposal that team.next replaces it, still open.
    const solo = await as((ctx) => supersedeResource(ctx, writer('tom'), { id: 'team.solo', by: 'team.next', reason: 'Merged.', evidence: [{ note: 'I heard so.' }] }, { now: () => NOW }))
    proposal = solo.proposal?.id as string
    expect(pending.proposal).toMatchObject({ status: 'pending' })
    expect((await as((ctx) => openProposals(ctx, workspaceId))).map((each) => [each.id, each.by])).toEqual(
      expect.arrayContaining([
        ['team.old', 'team.newer'],
        ['team.solo', 'team.next']
      ])
    )
  })
  afterAll(() => org?.drop())

  it('docket_get links the resource where the deployment says, and docket’s viewer by default', async () => {
    expect((await get('team.solo')).viewer).toBe(`${VIEWER}#team.solo`)
    expect((await get('team.solo', { resourceViewer: (id) => `https://docket.test/r/${encodeURIComponent(id)}` })).viewer).toBe('https://docket.test/r/team.solo#team.solo')
  })

  it('docket_get shows a newer proposal on a record already out of date only when asked to', async () => {
    const plain = await get('team.old')
    expect(plain.superseded).toMatchObject({ by: 'team.new' })
    expect(plain.pendingReplacement).toBeUndefined()
    const shown = await get('team.old', { pendingWhenSuperseded: true })
    expect(shown.superseded).toMatchObject({ by: 'team.new' })
    expect(shown.pendingReplacement).toEqual({ proposal: expect.any(String), by: 'team.newer', reason: 'Renamed again.', score: expect.any(Number), threshold: expect.any(Number) })
    // A record still current shows its proposal either way.
    expect((await get('team.solo')).pendingReplacement).toMatchObject({ proposal, by: 'team.next' })
  })

  it('docket_get reads a pending proposal in brief - proposal, by, reason, score, threshold and stale - with id on what it replaces', async () => {
    const summary = await get('team.next', { pendingView: 'summary' })
    expect(summary.pendingReplaces).toEqual([{ id: 'team.solo', proposal, by: 'team.next', reason: 'Merged.', score: expect.any(Number), threshold: expect.any(Number) }])
    expect((await get('team.solo', { pendingView: 'summary' })).pendingReplacement).toEqual((await get('team.solo')).pendingReplacement)
    expect(summary).toEqual(await get('team.next'))
  })

  it('docket_add_evidence audits the proposal’s record, or with both, the record and its replacement, and an unknown id itself', async () => {
    await addEvidence(proposal)
    expect(audits.at(-1)).toEqual({ outcome: 'ok', target: ['team.solo'] })
    await addEvidence(proposal, { auditProposalTargets: 'both' })
    expect(audits.at(-1)).toEqual({ outcome: 'ok', target: ['team.solo', 'team.next'] })
    await addEvidence('nothing-like-it')
    expect(audits.at(-1)).toEqual({ outcome: 'invalid', target: [] })
    await addEvidence('nothing-like-it', { auditProposalTargets: 'both' })
    expect(audits.at(-1)).toEqual({ outcome: 'invalid', target: ['nothing-like-it'] })
  })

  it('docket_get scores the record with the store’s confidence port, and with docket’s people-only model without one', async () => {
    const plain = await get('team.solo')
    const confidence = (answer: Record<string, unknown>) => (answer.resource as { confidence: number }).confidence
    // A port that is docket's own model answers exactly as no port does.
    port = (ontology: Ontology) => confidenceModel(ontology, { people })
    try {
      expect(await get('team.solo')).toEqual(plain)
      // A port that rates code evidence lower - as a deployment's registry may rate a source - scores team.solo's lower.
      const asked: string[] = []
      port = (ontology: Ontology, id: string) => {
        asked.push(id)
        const model = confidenceModel(ontology, { people })
        return { ...model, policies: [...model.policies, { name: 'This repository is unprotected', when: { source: 'code' }, adjust: -0.2 }] }
      }
      const rated = await get('team.solo')
      expect(asked).toContain(workspaceId)
      expect(confidence(rated)).toBeLessThan(confidence(plain))
      // Only the confidence changes: the rest of the answer is as without the port.
      const { resource, ...rest } = rated
      const { resource: was, ...plainRest } = plain
      expect(rest).toEqual(plainRest)
      expect({ ...(resource as object), confidence: 0, basis: null, evidence: null }).toEqual({ ...(was as object), confidence: 0, basis: null, evidence: null })
    } finally {
      port = undefined
    }
    expect(await get('team.solo')).toEqual(plain)
  })
})
