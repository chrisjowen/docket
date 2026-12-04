import {
  aggregate,
  bandOf,
  classify,
  confidenceModel,
  parseMemoryFile,
  scoreProposal,
  type CheckResult,
  type ConfidenceModel,
  type MemoryDocument,
  type Ontology,
  type ProposalChange,
  type Rescored,
  type Rewrite,
  type SnapshotProposal,
  type WorkspaceSnapshot
} from '../docket.js'
import type { StoreContext } from '../ports.js'

/**
 * How the store scores: one model per ontology, from the deployment's
 * confidence port when it has one (`StoreContext.confidence`), else from
 * docket's `confidenceModel` over the store's people directory. Every score
 * the store computes - supersede proposals, the ontology change check,
 * publish-time promotion - takes its model from here.
 */

const EMPTY_ONTOLOGY: Ontology = { version: 1, resourceTypes: {}, relationships: {} }

/** The confidence model the store scores a workspace's ontology with; an empty ontology's before the first publish. */
export async function modelFor(ctx: Pick<StoreContext, 'confidence' | 'people'>, workspaceId: string, ontology: Ontology | null): Promise<ConfidenceModel> {
  const scored = ontology ?? EMPTY_ONTOLOGY
  if (ctx.confidence) return ctx.confidence(scored, workspaceId)
  return confidenceModel(scored, ctx.people ? { people: ctx.people } : {})
}

/**
 * The change check's rescores and proposal changes, scored with the store's
 * models rather than docket's people-only ones, and the classification they
 * give. docket's `rescore` and `proposalChanges` build their models from the
 * people directory alone, so a deployment with a confidence port has the
 * check's scoring done here, the same way, over the same documents: the
 * snapshot's, with the migration's rewrites in place of the ones they
 * rewrite. Without a published head nothing is rescored, as in docket.
 */
export async function scoredCheck(
  ctx: Pick<StoreContext, 'confidence' | 'people'>,
  workspaceId: string,
  snapshot: WorkspaceSnapshot,
  draft: Ontology,
  rewrites: readonly Rewrite[],
  check: CheckResult
): Promise<CheckResult> {
  const head = snapshot.head?.ontology ?? null
  if (!head) return check
  const migrated = new Map<string, MemoryDocument>()
  for (const rewrite of rewrites) {
    const parsed = parseMemoryFile(rewrite.raw, rewrite.path).document
    if (parsed) migrated.set(rewrite.path, parsed)
  }
  const after = snapshot.documents.map((document) => migrated.get(document.path) ?? document)
  const was = await modelFor(ctx, workspaceId, head)
  const now = await modelFor(ctx, workspaceId, draft)
  const rescored = rescoreWith(snapshot.documents, after, was, now)
  const proposals = proposalChangesWith(snapshot.proposals ?? [], after, was, now)
  return { ...check, rescored, proposals, classification: classify(check.introduced, rescored, proposals) }
}

/** docket's `rescore`, with the two models given: the resources and links whose confidence differs between them. */
export function rescoreWith(before: readonly MemoryDocument[], after: readonly MemoryDocument[], was: ConfidenceModel, now: ConfidenceModel): Rescored[] {
  const previous = new Map(aggregate(before, was).entities.map((entity) => [entity.id, entity]))
  const out: Rescored[] = []
  const note = (resourceId: string, from: number, to: number, link?: Rescored['link']) => {
    if (from === to) return
    out.push({ resourceId, ...(link ? { link } : {}), before: from, after: to, bandBefore: bandOf(was, from), bandAfter: bandOf(now, to) })
  }
  for (const entity of aggregate(after, now).entities) {
    const then = previous.get(entity.id)
    if (!then) continue
    note(entity.id, then.confidence, entity.confidence)
    for (const link of entity.links) {
      const old = then.links.find((candidate) => candidate.rel === link.rel && candidate.target === link.target)
      if (old) note(entity.id, old.confidence, link.confidence, { rel: link.rel, target: link.target })
    }
  }
  return out.sort((a, b) => (a.resourceId < b.resourceId ? -1 : a.resourceId > b.resourceId ? 1 : 0))
}

/** docket's `proposalChanges`, with the two models given: the supersede proposals they decide differently. */
export function proposalChangesWith(
  proposals: readonly SnapshotProposal[],
  documents: readonly MemoryDocument[],
  was: ConfidenceModel,
  now: ConfidenceModel
): ProposalChange[] {
  if (proposals.length === 0) return []
  const types = new Map(documents.map((document) => [document.id, document.type]))
  const out: ProposalChange[] = []
  for (const proposal of proposals) {
    const type = types.get(proposal.resource)
    const then = scoreProposal(was, type, proposal.evidence)
    const next = scoreProposal(now, type, proposal.evidence)
    const change =
      proposal.status === 'pending' && !then.clears && next.clears
        ? 'would-accept'
        : proposal.status === 'accepted' && then.clears && !next.clears
          ? 'would-no-longer-pass'
          : null
    if (change) out.push({ proposal: proposal.id, resource: proposal.resource, status: proposal.status, before: then.score, after: next.score, threshold: next.threshold, change })
  }
  return out.sort((a, b) => (a.resource < b.resource ? -1 : a.resource > b.resource ? 1 : 0))
}
