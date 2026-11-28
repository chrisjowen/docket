// SPDX-License-Identifier: AGPL-3.0-only
import { CHANNELS, ingestActors, listIngests, workspaceGraph, type Channel, type IngestEvent } from '@docket/platform-canonical-store'

import { decideProposal, DECISIONS, proposalsQueue, type Decision, type StatusFilter } from '../proposals'
import { activityActors, actorNames } from '../workspace'
import { ApiFailure } from './caller'
import { inDocket, writerOf, type Handler } from './context'

/**
 * What the operations inside a docket do (`@docket/api`'s dockets.ts): the
 * reads and changes behind its pages, each with the check that page or button
 * makes, on that docket (`inDocket`).
 */

/** One change in a docket's activity, as the API shows it. */
export function activityEvent(entry: IngestEvent, display: (actor: string, label: string) => string) {
  return {
    id: entry.id,
    at: entry.createdAt.toISOString(),
    channel: entry.channel,
    action: entry.action,
    actor: entry.actor,
    actor_label: display(entry.actor, entry.actorLabel),
    outcome: entry.outcome,
    documents: entry.documents.map((document) => ({
      document_id: document.documentId ?? null,
      path: document.path,
      resource_id: document.resourceId ?? null,
      revision: document.revision ?? null,
      change: document.change,
    })),
    evidence_count: entry.evidenceCount,
    resource_id: entry.detail?.resourceId ?? null,
    evidence: entry.detail?.evidence ?? [],
    diagnostics: entry.detail?.diagnostics ?? [],
    reason: entry.detail?.reason ?? null,
    ontology: entry.detail?.ontology ?? null,
    detail_error: entry.detailError ?? null,
    request_id: entry.requestId,
  }
}

export const DOCKET_HANDLERS: Record<string, Handler> = {
  'dockets.graph': async (call) => ({
    body: await inDocket(call, ({ acct, workspace, ctx }) => workspaceGraph(ctx, workspace, { root: `/o/${acct.org.slug}/w/${workspace.slug}` })),
  }),

  'activity.list': async (call) => {
    const channel = typeof call.query.channel === 'string' ? (call.query.channel as Channel) : null
    const actor = typeof call.query.actor === 'string' && call.query.actor ? call.query.actor : null
    const limit = typeof call.query.limit === 'number' ? call.query.limit : 200
    const read = await inDocket(call, async ({ acct, workspace, ctx }) => ({
      acct,
      events: await listIngests(ctx, { workspaceId: workspace.id, limit, ...(channel ? { channel } : {}), ...(actor ? { actor } : {}) }),
      actors: await ingestActors(ctx, workspace.id),
    }))
    const display = activityActors(await actorNames(read.acct))
    return {
      body: {
        channels: [...CHANNELS],
        actors: read.actors.map((entry) => ({ actor: entry.actor, label: display(entry.actor, entry.label) })),
        events: read.events.map((entry) => activityEvent(entry, display)),
      },
    }
  },

  'proposals.list': async (call) => {
    const id = typeof call.query.id === 'string' ? call.query.id : null
    const queue = await inDocket(call, async (scope) =>
      proposalsQueue(scope, { status: (call.query.status as StatusFilter | undefined) ?? null, id, viewer: await writerOf(call, scope.workspace.id) }),
    )
    return {
      body: {
        status: queue.status,
        counts: queue.counts,
        proposals: queue.queue.map((row) => ({
          id: row.id,
          status: row.status,
          resource: row.resource,
          resource_title: row.resourceTitle,
          by: row.by,
          by_title: row.byTitle,
          score: row.score,
          threshold: row.threshold,
          stale: row.stale,
          recorded_at: row.recordedAt,
        })),
        detail: queue.detail,
      },
    }
  },

  'proposals.decide': async (call) => {
    const decision = call.body.decision as Decision
    const id = call.params.id ?? ''
    call.audit.target = [id.slice(0, 100)]
    const done = await inDocket(
      call,
      async ({ workspace, ctx }) => {
        const result = await decideProposal(ctx, await writerOf(call, workspace.id), { decision, id, words: String((decision === 'confirm' ? call.body.note : call.body.reason) ?? '') })
        const errors = result.diagnostics.filter((each) => each.severity === 'error')
        // Refused: nothing was written, and the call is recorded as refused.
        if (errors.length) throw new ApiFailure(errors.some((each) => each.code === 'unknown-proposal') ? 'not_found' : 'invalid_request', errors.map((each) => each.message).join(' '))
        if (result.proposal) call.audit.target = [result.proposal.resource, result.proposal.supersededBy]
        call.audit.args = { proposal: id.slice(0, 100), decision }
        return result
      },
      { cap: DECISIONS[decision], change: true, denied: decision === 'accept' ? 'Only an owner or admin can accept a proposal regardless.' : 'You cannot decide on proposals here.' },
    )
    return { body: { decision, changed: done.changed, proposal: done.proposal ?? null } }
  },
}
