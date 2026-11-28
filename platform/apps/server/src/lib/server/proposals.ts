// SPDX-License-Identifier: AGPL-3.0-only
import { supersedeAnswer } from '@chrisjowen/docket/mcp/surface'
import {
  confirmProposal,
  listProposals,
  overrideProposal,
  proposalDetail,
  readWorkspace,
  rejectProposal,
  type ProposalDetail,
  type StoreContext,
  type Writer,
} from '@docket/platform-canonical-store'
import { error } from '@sveltejs/kit'

import { proposalView } from './trust'

/**
 * The Proposals queue (trust design §6.3): replacements awaiting proof. A
 * proposal is pending until its evidence clears the bar for the record it
 * would replace; a member confirms it (evidence like any other, scored), turns
 * it down, or - an owner or admin - accepts it regardless.
 */

export const STATUSES = ['pending', 'accepted', 'rejected', 'all'] as const
export type StatusFilter = (typeof STATUSES)[number]

/** A record as the queue names it. */
interface Named {
  title: string
  type: string
}

/** The detail pane: the proposal, its evidence explained, what a confirmation is worth, and what an agent was told. */
function detailOf(detail: ProposalDetail) {
  const view = proposalView(detail)
  const answer =
    detail.supersession.status === 'rejected'
      ? null
      : supersedeAnswer({ id: view.resource, by: view.by }, null, {
          changed: true,
          supersession: { supersededBy: view.by, validUntil: view.validUntil },
          proposal: { id: view.id, status: view.status, score: view.score ?? 0, threshold: view.threshold ?? 0, carry: view.carry },
          diagnostics: [],
        })
  return {
    ...view,
    type: detail.type,
    explained: detail.explained,
    confirmed: detail.confirmed,
    updatedAt: detail.supersession.updatedAt.toISOString(),
    // As docket_supersede answers it with the proposal as it stands now.
    answer: answer ? { text: answer.content.map((part) => part.text).join('\n'), structured: answer.structuredContent ?? null } : null,
  }
}

/** The docket a proposal view reads: the caller's access there, and its transaction. */
interface Scope {
  access: { can(cap: 'write' | 'decide'): boolean }
  workspace: { id: string }
  ctx: StoreContext
}

/**
 * The Proposals queue (`proposals.list`): one status's proposals (pending
 * unless one is asked for by id: then all), how many each status holds, and
 * one in full - the one asked for, or the first. `viewer`, for a caller who
 * may decide, prices what their confirmation would be worth.
 */
export async function proposalsQueue({ access, workspace, ctx }: Scope, options: { status: StatusFilter | null; id: string | null; viewer: Writer | null }) {
  const { id } = options
  const status = options.status ?? (id ? 'all' : 'pending')
  const all = await listProposals(ctx, workspace.id, { limit: 500 })
  const counts = { pending: 0, accepted: 0, rejected: 0, all: all.length }
  for (const each of all) counts[each.supersession.status] += 1
  const shown = status === 'all' ? all : all.filter((each) => each.supersession.status === status)
  const records = new Map<string, Named>((await readWorkspace(ctx, workspace.id)).entities.map((entity) => [entity.id, { title: entity.title, type: entity.type }]))
  const chosen = id ?? shown[0]?.supersession.id ?? null
  const canDecide = access.can('write')
  const detail = chosen ? await proposalDetail(ctx, workspace.id, chosen, canDecide && options.viewer ? { viewer: options.viewer } : {}) : null
  if (id && !detail) error(404, 'No such proposal.')
  const named = (record: string) => records.get(record) ?? null
  return {
    status,
    counts,
    queue: shown.map((each) => ({
      id: each.supersession.id,
      status: each.supersession.status,
      resource: each.supersession.resourceId,
      by: each.supersession.supersededBy,
      score: each.score,
      threshold: each.threshold,
      stale: each.stale,
      recordedAt: each.supersession.recordedAt.toISOString(),
      byTitle: named(each.supersession.supersededBy)?.title ?? null,
      resourceTitle: named(each.supersession.resourceId)?.title ?? null,
    })),
    detail: detail ? { ...detailOf(detail), old: named(detail.supersession.resourceId), new: named(detail.supersession.supersededBy) } : null,
    canDecide,
    canOverride: access.can('decide'),
  }
}

export type ProposalsQueue = Awaited<ReturnType<typeof proposalsQueue>>

/** The capability each decision needs on the docket. */
export const DECISIONS = { confirm: 'write', reject: 'write', accept: 'decide' } as const
export type Decision = keyof typeof DECISIONS

/**
 * A decision on a proposal (`proposals.decide`), as `writer`: the same writes
 * the MCP tools and the older JSON route make. Rejecting or accepting
 * regardless needs a reason.
 */
export async function decideProposal(ctx: StoreContext, writer: Writer, input: { decision: Decision; id: string; words: string }) {
  const words = input.words.trim()
  if (input.decision !== 'confirm' && !words) error(400, input.decision === 'reject' ? 'Say why it is rejected.' : 'Say why it is accepted regardless.')
  const proposal = { supersession: input.id }
  return input.decision === 'confirm'
    ? confirmProposal(ctx, writer, { ...proposal, note: words })
    : input.decision === 'reject'
      ? rejectProposal(ctx, writer, { ...proposal, reason: words })
      : overrideProposal(ctx, writer, { ...proposal, reason: words })
}
