import { randomUUID } from 'node:crypto'

import { loadConfig } from '../config/loader.js'
import { bandOf, confidenceModel, explain, type ConfidenceModel } from '../evidence/confidence.js'
import { describeResource, readSupersessions, readWorkspace, writeLock, type LocalSupersession, type LocalWorkspace } from '../mcp/local/files.js'
import { addProposalEvidence, overrideProposal, previewProposalEvidence, rejectProposal, type ProposalWriteResult } from '../mcp/local/write.js'
import { supersedeAnswer } from '../mcp/surface/answers.js'
import type { MemoryEvidence } from '../model/index.js'
import { isStale, proposalSubject, scoreProposal, wouldCarry } from '../workspace/proposals.js'
import type { Writer } from '../workspace/write/inputs.js'
import { OntologyApiError, type OntologyAccess, type OntologyAnswer, type OntologyRequest } from './ontology.js'

/*
 * The Proposals page's API over a project's files: Docket Cloud's
 * `proposals.list` and `proposals.decide`, at `/api/proposals`:
 *
 *   GET  /api/proposals[?status=pending|accepted|rejected|all][&id=<id>]
 *   POST /api/proposals/<id>/decide   { decision: confirm | reject | accept, note?, reason? }
 *
 * A proposal is a supersession in `<root>/supersessions.yaml`; confirming one
 * is evidence like any other, the writer's own, written through the same
 * layer `docket confirm` and `docket_add_evidence` use, under the write lock.
 */

const STATUSES = ['pending', 'accepted', 'rejected', 'all'] as const
type StatusFilter = (typeof STATUSES)[number]

const statusOf = (record: LocalSupersession): 'pending' | 'accepted' | 'rejected' => record.status ?? 'accepted'

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const modelOf = (workspace: LocalWorkspace): ConfidenceModel =>
  confidenceModel(workspace.ontology?.ontology ?? { version: 1, resourceTypes: {}, relationships: {} }, { people: workspace.people })

const asText = (value: unknown): string => (Array.isArray(value) ? value.join(', ') : value === undefined || value === null ? '' : String(value))

/** A policy that priced an observation, as the evidence view shows it. */
const pricedBy = (match: { policy: string; score?: number; adjust?: number }) =>
  match.adjust !== undefined ? { policy: match.policy, value: match.adjust, adjust: true } : { policy: match.policy, value: match.score ?? 0 }

/**
 * A score with its working, as the evidence view reads it: docket's `explain`,
 * each observation beside its own entry, grouped by the source instance that
 * counts once - strongest first - with what the source's attributes were and
 * where each came from.
 */
export function explainedOf(model: ConfidenceModel, type: string, evidence: readonly MemoryEvidence[]) {
  const explanation = explain(model, proposalSubject(type), evidence)
  type Group = {
    source: string
    instance: string | null
    attributes: { name: string; value: string; how: 'attested' | 'claimed' | 'ignored' }[]
    best: number
    observations: Record<string, unknown>[]
  }
  const groups = new Map<string, Group>()
  explanation.observations.forEach((observed, index) => {
    const entry = (evidence[index] ?? {}) as MemoryEvidence & Record<string, unknown>
    const source = observed.source
    const key = source.instance
    let group = groups.get(key)
    if (group === undefined) {
      const prefix = `${source.source}:`
      group = { source: source.source ?? '', instance: source.source && key.startsWith(prefix) ? key.slice(prefix.length) : null, attributes: [], best: 0, observations: [] }
      groups.set(key, group)
    }
    const shown = group.attributes
    const add = (names: readonly string[], how: 'attested' | 'claimed' | 'ignored', value: (name: string) => unknown) => {
      for (const name of names) if (!shown.some((each) => each.name === name && each.how === how)) shown.push({ name, value: asText(value(name)), how })
    }
    add(source.attested, 'attested', (name) => source.attributes[name])
    add(source.claimed, 'claimed', (name) => source.attributes[name])
    add(source.ignored, 'ignored', (name) => (isObject(entry.attributes) ? entry.attributes[name] : ''))
    group.best = Math.max(group.best, observed.score)
    const text = (field: string): Record<string, string> => (typeof entry[field] === 'string' && entry[field] !== '' ? { [field]: entry[field] as string } : {})
    group.observations.push({
      ...text('note'),
      locator: Object.fromEntries(Object.entries(source.locator).map(([field, value]) => [field, asText(value)])),
      ...text('observedBy'),
      ...text('principal'),
      ...text('observedAt'),
      ...text('reportedBy'),
      ...(source.secondHand ? { secondHand: source.secondHand } : {}),
      // Citing no source makes the person the writer acts for its source.
      self: model.sources[source.source]?.kind === 'identity' && !entry.sourceRef && !source.secondHand,
      score: observed.score,
      counts: observed.counts,
      ...(observed.base ? { base: pricedBy(observed.base) } : {}),
      beaten: observed.beaten.map(pricedBy),
      adjustments: observed.adjustments.map(pricedBy)
    })
  })
  return {
    confidence: explanation.confidence,
    band: bandOf(model, explanation.confidence),
    basis: explanation.basis,
    cap: model.cap,
    groups: [...groups.values()].sort((a, b) => b.best - a.best)
  }
}

/** Who decides, as a write records them. */
const writerOf = (resolved: { projectRoot: string }, access: OntologyAccess): Writer => ({
  workspaceId: resolved.projectRoot,
  actor: access.writer.actor,
  label: access.writer.label,
  channel: 'ui',
  requestId: `ui:${randomUUID()}`,
  ...(access.writer.principal !== undefined ? { principal: access.writer.principal } : {})
})

/** One proposal in full: the two records, its evidence explained, what would carry it, what a confirmation is worth, and what an agent was told. */
function detailOf(workspace: LocalWorkspace, record: LocalSupersession, writer: Writer | null, now: Date) {
  const model = modelOf(workspace)
  const old = describeResource(workspace, record.resource)
  const replacement = describeResource(workspace, record.supersededBy)
  const status = statusOf(record)
  const scored = status === 'pending' ? scoreProposal(model, old?.type, record.evidence) : null
  const score = scored?.score ?? record.score ?? null
  const threshold = scored?.threshold ?? record.threshold ?? null
  const carry = scored ? wouldCarry(model, old?.type, scored) : []
  const answer =
    status === 'rejected'
      ? null
      : supersedeAnswer({ id: record.resource, by: record.supersededBy }, null, {
          changed: true,
          supersession: { supersededBy: record.supersededBy, validUntil: record.validUntil },
          proposal: { id: record.id, status, score: score ?? 0, threshold: threshold ?? 0, carry },
          diagnostics: []
        })
  return {
    id: record.id,
    status,
    resource: record.resource,
    by: record.supersededBy,
    type: old?.type ?? null,
    score,
    threshold,
    stale: status === 'pending' && isStale(record.updatedAt ?? record.recordedAt, now),
    reason: record.reason,
    source: record.source,
    recordedBy: record.recordedBy,
    recordedAt: record.recordedAt,
    updatedAt: record.updatedAt ?? record.recordedAt,
    validUntil: record.validUntil,
    evidence: record.evidence,
    decidedAt: record.decidedAt ?? null,
    decidedBy: record.decidedBy ?? null,
    rejection: record.rejection ?? null,
    override: record.override ?? null,
    carry,
    confirmed: status === 'pending' && writer ? previewProposalEvidence(workspace, writer, record, [{ note: 'Confirmed.' }], { now: () => now }) : null,
    explained: explainedOf(model, old?.type ?? '', record.evidence),
    answer: answer ? { text: answer.content.map((part) => part.text).join('\n'), structured: answer.structuredContent ?? null } : null,
    old: old ? { title: old.title, type: old.type } : null,
    new: replacement ? { title: replacement.title, type: replacement.type } : null
  }
}

/** The words a decision was made in, as Docket Cloud's page says them. */
function flashOf(decision: 'confirm' | 'reject' | 'accept', outcome: ProposalWriteResult['proposal']): string {
  if (decision === 'reject') return 'Rejected. The older record stays current; both are kept.'
  if (decision === 'accept') return 'Accepted regardless, recorded as an override. Search now answers with the replacement.'
  return outcome?.status === 'accepted'
    ? `Confirmed, and that carried it: ${outcome.score.toFixed(2)} clears ${outcome.threshold.toFixed(2)}. Search now answers with the replacement.`
    : `Confirmed. It now scores ${outcome?.score.toFixed(2) ?? '?'} of the ${outcome?.threshold.toFixed(2) ?? '?'} it needs.`
}

/**
 * Answers one request to the Proposals page's API over the project at `cwd`,
 * or null when `rest` (the path below `/api/proposals`) names nothing here.
 * Confirming and rejecting need `write`; accepting regardless, `decide`.
 */
export async function proposalsApi(cwd: string, request: OntologyRequest, access: OntologyAccess, options: { now?: () => Date } = {}): Promise<OntologyAnswer | null> {
  const { method, rest } = request
  const now = (options.now ?? (() => new Date()))()
  const allow = (...methods: string[]): void => {
    if (!methods.includes(method)) throw new OntologyApiError(405, `/api/proposals${rest} answers ${methods.join(' and ')}, not ${method}.`, { allow: methods.join(', ') })
  }
  const resolved = await loadConfig(cwd)
  const canDecide = access.write ?? false
  const canOverride = access.decide ?? false

  if (rest === '' || rest === '/') {
    allow('GET', 'HEAD')
    const asked = request.query.get('status')
    const id = request.query.get('id')
    if (asked !== null && !(STATUSES as readonly string[]).includes(asked)) throw new OntologyApiError(400, `status is one of ${STATUSES.join(', ')}.`)
    const status: StatusFilter = (asked as StatusFilter | null) ?? (id ? 'all' : 'pending')
    const workspace = await readWorkspace(resolved)
    const model = modelOf(workspace)
    // Every proposal still on file: a supersession lifted by a later one of the same record is history.
    const all = (await readSupersessions(workspace)).filter((record) => record.liftedAt === undefined).reverse()
    const counts = { pending: 0, accepted: 0, rejected: 0, all: all.length }
    for (const record of all) counts[statusOf(record)] += 1
    const shown = status === 'all' ? all : all.filter((record) => statusOf(record) === status)
    const chosen = id ? all.find((record) => record.id === id) : shown[0]
    if (id && !chosen) throw new OntologyApiError(404, `No proposal ${id}.`)
    const title = (resource: string) => describeResource(workspace, resource)?.title ?? null
    return {
      status: 200,
      body: {
        status,
        counts,
        queue: shown.map((record) => {
          const pending = statusOf(record) === 'pending' ? scoreProposal(model, describeResource(workspace, record.resource)?.type, record.evidence) : null
          return {
            id: record.id,
            status: statusOf(record),
            resource: record.resource,
            by: record.supersededBy,
            score: pending?.score ?? record.score ?? null,
            threshold: pending?.threshold ?? record.threshold ?? null,
            stale: pending !== null && isStale(record.updatedAt ?? record.recordedAt, now),
            recordedAt: record.recordedAt,
            byTitle: title(record.supersededBy),
            resourceTitle: title(record.resource)
          }
        }),
        detail: chosen ? detailOf(workspace, chosen, canDecide ? writerOf(resolved, access) : null, now) : null,
        canDecide,
        canOverride
      }
    }
  }

  const decide = /^\/([^/]+)\/decide$/.exec(rest)
  if (decide) {
    allow('POST')
    const id = decodeURIComponent(decide[1] as string)
    const body = await request.body()
    if (!isObject(body)) throw new OntologyApiError(400, 'Send a JSON object: { "decision": "confirm" | "reject" | "accept" }.')
    const decision = body.decision
    if (decision !== 'confirm' && decision !== 'reject' && decision !== 'accept') throw new OntologyApiError(400, 'decision is confirm, reject or accept.')
    if (decision === 'accept' ? !canOverride : !canDecide) {
      throw new OntologyApiError(403, decision === 'accept' ? 'Accepting a proposal regardless needs an owner or admin.' : 'You cannot decide proposals here.')
    }
    const words = typeof body[decision === 'confirm' ? 'note' : 'reason'] === 'string' ? (body[decision === 'confirm' ? 'note' : 'reason'] as string).trim() : ''
    if (decision !== 'confirm' && !words) throw new OntologyApiError(400, decision === 'reject' ? 'Say why it is rejected.' : 'Say why it is accepted regardless.')
    const result = await writeLock(resolved, async () => {
      const workspace = await readWorkspace(resolved)
      const writer = writerOf(resolved, access)
      const input = { supersession: id }
      return decision === 'confirm'
        ? addProposalEvidence(workspace, writer, { ...input, evidence: [{ note: words || 'Confirmed.' }] }, { now: () => now })
        : decision === 'reject'
          ? rejectProposal(workspace, writer, { ...input, reason: words }, { now: () => now })
          : overrideProposal(workspace, writer, { ...input, reason: words }, { now: () => now })
    })
    const refused = result.diagnostics.find((diagnostic) => diagnostic.severity === 'error')
    if (refused) throw new OntologyApiError(refused.code === 'unknown-proposal' ? 404 : refused.code === 'decided-proposal' || refused.code === 'rejected-proposal' ? 409 : 400, refused.message, { code: refused.code })
    const outcome = result.proposal
    return {
      status: 200,
      body: {
        decision,
        changed: result.changed,
        proposal: outcome ? { status: outcome.status, score: outcome.score, threshold: outcome.threshold } : null,
        flash: flashOf(decision, outcome)
      }
    }
  }

  return null
}
