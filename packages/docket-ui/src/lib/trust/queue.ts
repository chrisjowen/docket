// SPDX-License-Identifier: Apache-2.0
import type { Explained } from './explained'

/*
 * The Proposals queue as proposals.svelte reads it: Docket Cloud's
 * `proposals.list` (made into this by its page) and docket open's
 * `GET /api/proposals` (packages/docket/src/open/proposals.ts).
 */

export type ProposalStatus = 'pending' | 'accepted' | 'rejected'
export type ProposalStatusFilter = ProposalStatus | 'all'

export interface ProposalRow {
  id: string
  status: ProposalStatus
  resource: string
  by: string
  score: number | null
  threshold: number | null
  stale: boolean
  recordedAt: string
  byTitle: string | null
  resourceTitle: string | null
}

/** One proposal in full. */
export interface ProposalDetail {
  id: string
  status: ProposalStatus
  resource: string
  by: string
  type: string | null
  score: number | null
  threshold: number | null
  stale: boolean
  reason: string
  source: string
  recordedBy: string
  recordedAt: string
  updatedAt: string
  validUntil: string
  evidence: Record<string, unknown>[]
  decidedAt: string | null
  decidedBy: string | null
  rejection: string | null
  override: string | null
  carry: { policy: string; source: string; reaches: number }[]
  /** What a confirmation from the caller would make it; null when they may not confirm. */
  confirmed: number | null
  explained: Explained
  answer: { text: string; structured: unknown } | null
  old: { title: string; type: string } | null
  new: { title: string; type: string } | null
}

export interface ProposalsQueue {
  status: ProposalStatusFilter
  counts: Record<ProposalStatusFilter, number>
  queue: ProposalRow[]
  detail: ProposalDetail | null
  canDecide: boolean
  canOverride: boolean
}
