import { readFileSync } from 'node:fs'

import { ONTOLOGY_TEMPLATES } from '@chrisjowen/docket'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { STORE_KINDS, TEST_PG_URL, createTestStore, seedWorkspace, type TestStore } from '../../test/postgres.js'
import type { PeopleDirectory } from '../docket.js'
import type { StoreContext } from '../ports.js'
import type { Writer } from '../write/inputs.js'
import {
  addProposalEvidence,
  confirmProposal,
  listIngests,
  liveSupersessions,
  lockResource,
  openProposals,
  openText,
  overrideProposal,
  promoteProposals,
  rejectProposal,
  supersedeResource,
  writeResource
} from './index.js'

const NOW = new Date('2026-11-20T09:30:00.000Z')
const LATER = new Date('2026-11-21T14:00:00.000Z')

/**
 * Supersede proposals over Postgres, with docket's default ontology - a
 * person source, "A person said so" at 0.70 and "A lead said so" at 0.85 - and
 * the 0.75 bar: Tom's word alone leaves a proposal pending, Dana's carries it.
 */
describe.skipIf(!TEST_PG_URL).each(STORE_KINDS)('supersede proposals over $name', (kind) => {
  let org: TestStore
  let workspaceId: string
  let people: PeopleDirectory = { people: { dana: { attributes: { role: 'lead' } }, tom: { attributes: {} } } }
  const as = <T>(fn: (ctx: StoreContext) => Promise<T>) => org.as((ctx) => fn({ ...ctx, people }))
  const writer = (principal: string): Writer => ({ workspaceId, actor: `token:${principal}`, label: `${principal}-agent`, channel: 'mcp', requestId: `req-${principal}`, principal })
  const propose = (id: string, by: string, principal = 'tom') =>
    as((ctx) => supersedeResource(ctx, writer(principal), { id, by, reason: `${by} replaced ${id}.`, evidence: [{ note: 'I heard so.' }] }, { now: () => NOW }))

  beforeAll(async () => {
    org = await createTestStore(kind)
    workspaceId = await org.as((ctx) => seedWorkspace(ctx, { slug: 'platform', ontology: readFileSync(ONTOLOGY_TEMPLATES.sdlc as string, 'utf8') }))
    for (const id of ['team.payments', 'team.money', 'team.ledger', 'team.books', 'team.ops', 'team.platform', 'team.alpha', 'team.beta', 'team.gamma', 'team.delta', 'team.eta', 'team.theta', 'team.iota', 'team.kappa', 'team.lambda', 'team.mu', 'team.nu', 'team.xi', 'team.omicron']) {
      await as((ctx) => writeResource(ctx, writer('tom'), { id, type: 'team', title: id, evidence: [{ source: 'code', path: 'CODEOWNERS' }] }, { now: () => NOW }))
    }
  })
  afterAll(() => org?.drop())

  it('keeps a proposal its evidence does not carry pending, the record current, until a lead\'s word carries it', async () => {
    const proposed = await propose('team.payments', 'team.money')
    expect(proposed.diagnostics).toEqual([])
    expect(proposed.proposal).toMatchObject({ status: 'pending', score: 0.7, threshold: 0.75 })
    expect(proposed.proposal?.carry.map((each) => each.policy)).toContain('A lead said so')
    expect(await as((ctx) => liveSupersessions(ctx, workspaceId))).toEqual([])
    expect(await as((ctx) => openProposals(ctx, workspaceId))).toEqual([
      expect.objectContaining({ proposal: proposed.proposal?.id, id: 'team.payments', by: 'team.money', score: 0.7, threshold: 0.75, stale: false })
    ])

    const confirmed = await as((ctx) => addProposalEvidence(ctx, writer('dana'), { supersession: proposed.proposal?.id as string, evidence: [{ note: 'Renamed in October.' }] }, { now: () => NOW }))
    expect(confirmed).toMatchObject({ changed: true, evidenceAdded: 1, proposal: { status: 'accepted', resource: 'team.payments', supersededBy: 'team.money' } })
    expect(await as((ctx) => liveSupersessions(ctx, workspaceId))).toEqual([
      expect.objectContaining({ resourceId: 'team.payments', supersededBy: 'team.money', status: 'accepted', decidedBy: 'score', grandfathered: false })
    ])
    expect(await as((ctx) => openProposals(ctx, workspaceId))).toEqual([])
  })

  it('takes a repeated proposal\'s evidence into the pending one, and a different one in its place', async () => {
    const first = await propose('team.ledger', 'team.books')
    const again = await propose('team.ledger', 'team.books', 'tom')
    expect(again).toMatchObject({ changed: false, proposal: { id: first.proposal?.id, status: 'pending' } })
    const other = await propose('team.ledger', 'team.ops')
    expect(other.diagnostics).toEqual([expect.objectContaining({ code: 'repointed' })])
    expect((await as((ctx) => openProposals(ctx, workspaceId))).filter((each) => each.id === 'team.ledger')).toEqual([
      expect.objectContaining({ by: 'team.ops' })
    ])
  })

  it('rejects a pending proposal with a reason, and takes no more evidence for it', async () => {
    const proposed = await propose('team.ops', 'team.platform')
    const id = proposed.proposal?.id as string
    const rejected = await as((ctx) => rejectProposal(ctx, writer('dana'), { supersession: id.slice(0, 8), reason: 'Two teams, not one.' }, { now: () => NOW }))
    expect(rejected).toMatchObject({ changed: true, proposal: { id, status: 'rejected' }, ingestId: expect.any(String) })
    // The rejection is in the activity log, as a supersede write, saying what was turned down and why.
    const logged = (await as((ctx) => listIngests(ctx, { workspaceId, actor: 'token:dana' }))).find((each) => each.id === rejected.ingestId)
    expect(logged).toMatchObject({
      action: 'supersede',
      outcome: 'ok',
      channel: 'mcp',
      actorLabel: 'dana-agent',
      requestId: 'req-dana',
      detail: { resourceId: 'team.ops', supersededBy: 'team.platform', reason: 'Rejected the proposal that team.platform replaces it: Two teams, not one.' }
    })
    const more = await as((ctx) => addProposalEvidence(ctx, writer('dana'), { supersession: id, evidence: [{ note: 'x' }] }))
    expect(more.diagnostics).toEqual([expect.objectContaining({ code: 'rejected-proposal' })])
    expect((await as((ctx) => openProposals(ctx, workspaceId))).some((each) => each.proposal === id)).toBe(false)
  })

  it('lets a lead confirm a pending proposal into fact, scored as their own first-hand evidence', async () => {
    const proposed = await propose('team.eta', 'team.theta')
    expect(proposed.supersession).toMatchObject({ status: 'pending', updatedAt: NOW, liftedAt: null })
    expect(proposed.supersession?.override).toBeUndefined()
    // Tom's confirmation is his own word again: it adds nothing the score counts twice.
    const tom = await as((ctx) => confirmProposal(ctx, writer('tom'), { supersession: proposed.proposal?.id as string }, { now: () => LATER }))
    expect(tom.proposal).toMatchObject({ status: 'pending' })
    const dana = await as((ctx) => confirmProposal(ctx, writer('dana'), { supersession: proposed.proposal?.id as string, note: '  Renamed in October.  ' }, { now: () => LATER }))
    expect(dana).toMatchObject({ changed: true, evidenceAdded: 1, proposal: { status: 'accepted', resource: 'team.eta', supersededBy: 'team.theta' } })
    const live = (await as((ctx) => liveSupersessions(ctx, workspaceId))).find((each) => each.resourceId === 'team.eta')
    expect(live).toMatchObject({ status: 'accepted', decidedBy: 'score', decidedAt: LATER, updatedAt: LATER, liftedAt: null })
    expect(live?.evidence.map((each) => each.note)).toContain('Renamed in October.')
  })

  it('lets an owner accept a pending proposal regardless of its score, recording who and why', async () => {
    const proposed = await propose('team.iota', 'team.kappa')
    const id = proposed.proposal?.id as string
    const blank = await as((ctx) => overrideProposal(ctx, writer('admin'), { supersession: id, reason: '  ' }, { now: () => LATER }))
    expect(blank).toMatchObject({ changed: false, diagnostics: [expect.objectContaining({ code: 'missing-reason' })] })

    const accepted = await as((ctx) => overrideProposal(ctx, writer('admin'), { supersession: ` ${id} `, reason: 'The org chart says so.' }, { now: () => LATER }))
    // Tom's word alone scores 0.70, under the bar: the override carries it anyway.
    expect(accepted).toMatchObject({ changed: true, diagnostics: [], ingestId: expect.any(String), proposal: { id, status: 'accepted', score: 0.7, threshold: 0.75, resource: 'team.iota' } })
    const live = (await as((ctx) => liveSupersessions(ctx, workspaceId))).find((each) => each.resourceId === 'team.iota')
    expect(live).toMatchObject({ id, status: 'accepted', decidedBy: 'override:admin', decidedAt: LATER, updatedAt: LATER, override: 'The org chart says so.', liftedAt: null })
    const logged = (await as((ctx) => listIngests(ctx, { workspaceId, actor: 'token:admin' }))).find((each) => each.id === accepted.ingestId)
    expect(logged).toMatchObject({ action: 'supersede', outcome: 'ok', detail: { resourceId: 'team.iota', supersededBy: 'team.kappa', reason: 'Accepted regardless of its score: The org chart says so.' } })

    // Accepted stays accepted: neither an override nor a reject decides it again, and more evidence keeps the override on record.
    const again = await as((ctx) => overrideProposal(ctx, writer('admin'), { supersession: id, reason: 'Again.' }))
    expect(again.diagnostics).toEqual([expect.objectContaining({ code: 'decided-proposal' })])
    const reject = await as((ctx) => rejectProposal(ctx, writer('dana'), { supersession: id, reason: 'No.' }))
    expect(reject.diagnostics).toEqual([expect.objectContaining({ code: 'decided-proposal' })])
    await as((ctx) => addProposalEvidence(ctx, writer('dana'), { supersession: id, evidence: [{ note: 'Seen on the org chart.' }] }, { now: () => LATER }))
    expect((await as((ctx) => liveSupersessions(ctx, workspaceId))).find((each) => each.resourceId === 'team.iota')).toMatchObject({ override: 'The org chart says so.', decidedBy: 'override:admin' })
  })

  it('refuses to accept regardless a proposal whose replacement is itself out of date', async () => {
    const proposed = await propose('team.lambda', 'team.mu')
    await as((ctx) => supersedeResource(ctx, writer('dana'), { id: 'team.mu', by: 'team.nu', reason: 'Merged.', evidence: [{ note: 'Merged.' }] }, { now: () => NOW }))
    const refused = await as((ctx) => overrideProposal(ctx, writer('admin'), { supersession: proposed.proposal?.id as string, reason: 'Do it.' }))
    expect(refused).toMatchObject({ changed: false, diagnostics: [expect.objectContaining({ code: 'replacement-superseded' })] })
    expect((await as((ctx) => openProposals(ctx, workspaceId))).some((each) => each.proposal === proposed.proposal?.id)).toBe(true)
  })

  it('finds a proposal by its id or a trimmed hex prefix, and never by a pattern', async () => {
    const [open] = await as((ctx) => openProposals(ctx, workspaceId))
    const id = open?.proposal as string
    const add = (supersession: string) => as((ctx) => addProposalEvidence(ctx, writer('tom'), { supersession, evidence: [{ note: 'I heard so.' }] }, { now: () => NOW }))
    // The whole id and a prefix are found with spaces around them; tom's word again adds nothing.
    expect((await add(`  ${id}\n`)).diagnostics).toEqual([])
    expect((await add(` ${id.slice(0, 13).toUpperCase()} `)).diagnostics).toEqual([])
    // LIKE's wildcards, and anything not hex and dashes, name no proposal, even where they would match every one.
    for (const given of ['%%%%%%%%', '________', `${id.slice(0, 7)}%`, `${id.slice(0, 7)}_`, `${id.slice(0, 8)}xyz`, id.slice(0, 7)]) {
      expect((await add(given)).diagnostics, given).toEqual([expect.objectContaining({ code: 'unknown-proposal' })])
    }
  })

  it('refuses a reject that races an acceptance under the same resource lock, leaving the acceptance to stand', async () => {
    const proposed = await propose('team.alpha', 'team.beta')
    const id = proposed.proposal?.id as string

    let release = () => undefined as void
    const held = new Promise<void>((resolve) => { release = resolve })
    let lockedAt = () => undefined as void
    const acquired = new Promise<void>((resolve) => { lockedAt = resolve })

    const racingAccept = as(async (ctx) => {
      await lockResource(ctx, workspaceId, 'team.alpha')
      lockedAt()
      await ctx.tx.query("UPDATE supersessions SET status = 'accepted' WHERE id = $1", [id])
      await held
    })

    await acquired
    const rejectPromise = as((ctx) => rejectProposal(ctx, writer('dana'), { supersession: id, reason: 'Too late, already decided.' }, { now: () => NOW }))
    await new Promise((resolve) => setTimeout(resolve, 100))
    release()
    await racingAccept

    const rejected = await rejectPromise
    expect(rejected).toMatchObject({ changed: false })
    expect(rejected.diagnostics).toEqual([expect.objectContaining({ code: 'decided-proposal' })])
    expect((await as((ctx) => openProposals(ctx, workspaceId))).some((each) => each.proposal === id)).toBe(false)
  })

  it('refuses an override that waited on a reject holding the resource lock, leaving the rejection and its reason to stand', async () => {
    const proposed = await propose('team.xi', 'team.omicron')
    const id = proposed.proposal?.id as string

    let release = () => undefined as void
    const held = new Promise<void>((resolve) => { release = resolve })
    let lockedAt = () => undefined as void
    const acquired = new Promise<void>((resolve) => { lockedAt = resolve })

    const racingReject = as(async (ctx) => {
      const rejected = await rejectProposal(ctx, writer('dana'), { supersession: id, reason: 'Two teams, not one.' }, { now: () => NOW })
      lockedAt()
      await held
      return rejected
    })

    await acquired
    const overridePromise = as((ctx) => overrideProposal(ctx, writer('admin'), { supersession: id, reason: 'The org chart says so.' }, { now: () => LATER }))
    await new Promise((resolve) => setTimeout(resolve, 100))
    release()
    expect(await racingReject).toMatchObject({ changed: true, proposal: { status: 'rejected' } })

    const overridden = await overridePromise
    expect(overridden).toMatchObject({ changed: false })
    expect(overridden.ingestId).toBeUndefined()
    expect(overridden.diagnostics).toEqual([expect.objectContaining({ code: 'decided-proposal' })])
    expect((await as((ctx) => listIngests(ctx, { workspaceId, actor: 'token:admin' }))).some((each) => each.detail?.resourceId === 'team.xi')).toBe(false)

    const detail = await as(async (ctx) => {
      const { rows } = await ctx.tx.query<{ status: string; decided_by: string; detail_ciphertext: Buffer; detail_nonce: Buffer; dek_version: number }>(
        'SELECT status, decided_by, detail_ciphertext, detail_nonce, dek_version FROM supersessions WHERE id = $1',
        [id]
      )
      const row = rows[0] as (typeof rows)[number]
      const text = await openText(ctx.codec, { ciphertext: row.detail_ciphertext, nonce: row.detail_nonce, keyVersion: row.dek_version }, { workspaceId, documentId: `supersession:${id}`, revision: 0 })
      return { status: row.status, decidedBy: row.decided_by, sealed: JSON.parse(text) as Record<string, unknown> }
    })
    expect(detail).toMatchObject({ status: 'rejected', decidedBy: 'dana', sealed: { rejection: 'Two teams, not one.' } })
    expect(detail.sealed.override).toBeUndefined()
  })

  it('does not let a promotion reinstate a proposal rejected while the promotion was still reading it', async () => {
    const proposed = await propose('team.gamma', 'team.delta')
    const id = proposed.proposal?.id as string
    people = { people: { ...people.people, tom: { attributes: { role: 'lead' } } } }

    let release = () => undefined as void
    const held = new Promise<void>((resolve) => { release = resolve })
    let lockedAt = () => undefined as void
    const acquired = new Promise<void>((resolve) => { lockedAt = resolve })

    const racingReject = as(async (ctx) => {
      await lockResource(ctx, workspaceId, 'team.gamma')
      lockedAt()
      await ctx.tx.query("UPDATE supersessions SET status = 'rejected' WHERE id = $1 AND status = 'pending' AND lifted_at IS NULL", [id])
      await held
    })

    await acquired
    const promotePromise = as((ctx) => promoteProposals(ctx, workspaceId, NOW))
    await new Promise((resolve) => setTimeout(resolve, 100))
    release()
    await racingReject

    const promoted = await promotePromise
    expect(promoted.map((each) => each.id)).not.toContain(id)
    const row = await as((ctx) => ctx.tx.query<{ status: string }>('SELECT status FROM supersessions WHERE id = $1', [id]).then((result) => result.rows[0]))
    expect(row?.status).toBe('rejected')
    expect((await as((ctx) => liveSupersessions(ctx, workspaceId))).some((each) => each.resourceId === 'team.gamma')).toBe(false)

    people = { people: { ...people.people, tom: { attributes: {} } } }
  })

  it('accepts a pending proposal a person\'s new role carries, when read and when promoted, and keeps it accepted', async () => {
    const proposed = await propose('team.books', 'team.platform')
    expect(proposed.proposal?.status).toBe('pending')
    // Tom is made a lead: his word now clears the bar - live on read, recorded by a promotion.
    people = { people: { ...people.people, tom: { attributes: { role: 'lead' } } } }
    expect((await as((ctx) => liveSupersessions(ctx, workspaceId))).map((each) => each.resourceId)).toContain('team.books')
    // Tom's earlier pending proposal (team.ledger) is carried too.
    expect((await as((ctx) => promoteProposals(ctx, workspaceId, LATER))).map((each) => each.id)).toContain(proposed.proposal?.id)
    people = { people: { ...people.people, tom: { attributes: {} } } }
    // Nothing was written to it but its acceptance: that is when it last changed.
    expect((await as((ctx) => liveSupersessions(ctx, workspaceId))).find((each) => each.resourceId === 'team.books')).toMatchObject({
      status: 'accepted',
      decidedBy: 'score',
      decidedAt: LATER,
      updatedAt: LATER
    })
  })
})
