// SPDX-License-Identifier: AGPL-3.0-only
import { goto, invalidateAll } from '$app/navigation'
import type { ResponseBody } from '@docket/api'

import { href } from '$platform/href'
import type { ProposalsQueue, ProposalStatusFilter } from '$trust/queue'

import { call } from './api'
import { runAction, text, type PageAction } from './actions'

/**
 * A docket's Proposals tab, as the server's page drew it (`$platform`'s
 * `Proposals`): the queue from `proposals.list`, the decisions through
 * `proposals.decide`.
 */

type Listed = ResponseBody<'proposals.list'>

/** The queue as the Proposals component reads it; what the caller may decide comes from the docket's capabilities. */
export function queueOf(listed: Listed, here: { write: boolean; decide: boolean }): ProposalsQueue {
  return {
    status: listed.status,
    counts: listed.counts,
    queue: listed.proposals.map((row) => ({
      id: row.id,
      status: row.status,
      resource: row.resource,
      by: row.by,
      score: row.score,
      threshold: row.threshold,
      stale: row.stale,
      recordedAt: row.recorded_at,
      byTitle: row.by_title,
      resourceTitle: row.resource_title,
    })),
    detail: listed.detail as unknown as ProposalsQueue['detail'],
    canDecide: here.write,
    canOverride: here.decide,
  }
}

const statusOf = (url: URL) => {
  const status = url.searchParams.get('status')
  return status === 'pending' || status === 'accepted' || status === 'rejected' || status === 'all' ? status : undefined
}

/** One load of the tab: `id` is the proposal shown in full (the first listed when null). */
export async function loadQueue(fetcher: typeof fetch, params: { acct: string; docket: string }, url: URL, here: { write: boolean; decide: boolean }, id: string | null) {
  const listed = await call(fetcher, 'proposals.list', { params: { acct: params.acct, docket: params.docket }, query: { status: statusOf(url), id: id ?? undefined } })
  return queueOf(listed, here)
}

/** What a decision came to, in the words the server's page used. */
function flashOf(decision: 'confirm' | 'reject' | 'accept', outcome: ResponseBody<'proposals.decide'>['proposal']): string {
  if (decision === 'reject') return 'Rejected. The older record stays current; both are kept.'
  if (decision === 'accept') return 'Accepted regardless, recorded as an override. Search now answers with the replacement.'
  return outcome?.status === 'accepted'
    ? `Confirmed, and that carried it: ${outcome.score.toFixed(2)} clears ${outcome.threshold.toFixed(2)}. Search now answers with the replacement.`
    : `Confirmed. It now scores ${outcome?.score.toFixed(2) ?? '?'} of the ${outcome?.threshold.toFixed(2) ?? '?'} it needs.`
}

/** The Proposals component's forms (`?/confirm`, `?/reject`, `?/accept`), on the proposal shown in full. */
export function decisionActions(target: () => { acct: string; docket: string; id: string | null }): Record<string, PageAction> {
  const decide =
    (decision: 'confirm' | 'reject' | 'accept'): PageAction =>
    async (data) => {
      const { acct, docket, id } = target()
      if (!id) return { decision, problem: 'Choose a proposal first.' }
      const words = text(data, decision === 'confirm' ? 'note' : 'reason')
      const done = await call(fetch, 'proposals.decide', {
        params: { acct, docket, id },
        body: decision === 'confirm' ? { decision, note: words } : { decision, reason: words },
      })
      return { decision, flash: flashOf(decision, done.proposal) }
    }
  return { confirm: decide('confirm'), reject: decide('reject'), accept: decide('accept') }
}

/**
 * What the Proposals component asks of a Docket Cloud page: its links, as the
 * tab's addresses, and its decisions made by the page's own actions
 * (`?/confirm`, `?/reject`, `?/accept`), as its forms posted them.
 */
export function proposalsPage(ws: { acct: string; docket: string }, status: () => ProposalStatusFilter) {
  return {
    links: {
      filter: (filter: ProposalStatusFilter) => `${href('/a/[acct]/d/[docket]/proposals', ws)}?status=${filter}`,
      proposal: (id: string) => `${href('/a/[acct]/d/[docket]/proposals/[id]', { ...ws, id })}?status=${status()}`,
      record: (id: string) => `${href('/a/[acct]/d/[docket]/graph', ws)}?focus=${encodeURIComponent(id)}`,
    },
    async ondecide(decision: 'confirm' | 'reject' | 'accept', words: string): Promise<{ flash?: string; problem?: string }> {
      const data = new FormData()
      data.set(decision === 'confirm' ? 'note' : 'reason', words)
      const result = await runAction(new URL(`?/${decision}`, location.href), data)
      if (result.type === 'redirect') {
        await goto(result.location)
        return {}
      }
      const answer = ('data' in result ? (result.data ?? {}) : {}) as { flash?: unknown; problem?: unknown }
      if (result.type === 'success') {
        await invalidateAll()
        return typeof answer.flash === 'string' ? { flash: answer.flash } : {}
      }
      return { problem: typeof answer.problem === 'string' ? answer.problem : 'That could not be done. Try again.' }
    },
  }
}
