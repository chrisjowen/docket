// SPDX-License-Identifier: Apache-2.0
import type { Band } from '../schema/bands'

/*
 * How a confidence was reached, as the evidence view (why.svelte) draws it:
 * docket's `explain`, each observation beside its own entry, grouped by the
 * source instance that counts once. Docket Cloud's server and docket open's
 * (packages/docket/src/open/proposals.ts) both build it.
 */

/** One attribute of a source as the scoring saw it: attested, claimed by the writer, or a claim that did not count. */
export interface ShownAttribute {
  name: string
  value: string
  how: 'attested' | 'claimed' | 'ignored'
}

/** A policy that priced an observation, and what it said: a score, or an adjustment. */
export interface PricedBy {
  policy: string
  value: number
  adjust?: boolean
}

export interface ExplainedEvidence {
  note?: string
  locator: Record<string, string>
  observedBy?: string
  principal?: string
  observedAt?: string
  reportedBy?: string
  secondHand?: string
  self: boolean
  score: number
  counts: boolean
  base?: PricedBy
  beaten: PricedBy[]
  adjustments: PricedBy[]
}

/** The observations of one source instance: it counts once, at its strongest. */
export interface SourceGroup {
  source: string
  instance: string | null
  attributes: ShownAttribute[]
  best: number
  observations: ExplainedEvidence[]
}

export interface Explained {
  confidence: number
  band: Band
  basis: 'evidence' | 'stated' | 'unevidenced'
  cap: number
  groups: SourceGroup[]
}
