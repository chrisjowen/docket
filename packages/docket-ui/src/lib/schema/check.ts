// SPDX-License-Identifier: Apache-2.0
/*
 * The change check as the editor reads it: the answer of `ontology.check` (Docket
 * Cloud) or `POST /api/ontology/check` (docket open and docket serve), both made by
 * docket's own check (packages/docket/src/workspace/ontology/check.ts). Only the
 * shape crosses the wire, so the editor keeps its own copy of the types.
 */

export interface Diagnostic {
  severity: 'error' | 'warning'
  code: string
  message: string
  path?: string
  id?: string
}

export type Classification = 'safe' | 'rescore' | 'narrowing' | 'breaking'

export type Band = 'established' | 'probable' | 'unverified'

export interface Rescored {
  resourceId: string
  link?: { rel: string; target: string }
  before: number
  after: number
  bandBefore: Band
  bandAfter: Band
}

export interface ProposalChange {
  proposal: string
  resource: string
  status: 'pending' | 'accepted'
  before: number
  after: number
  threshold: number
  change: 'would-accept' | 'would-no-longer-pass'
}

export interface Change {
  op: '+' | '-' | '~'
  text: string
}

export type Disposition = 'update-in-repo' | 'accept-data-loss'

export interface Unresolved {
  resourceId: string
  origin: string
  changes: string[]
  updatable: boolean
}

export interface DraftCheck {
  classification: Classification
  introduced: Diagnostic[]
  resolved: Diagnostic[]
  affected: { resourceId: string; origin: string }[]
  rescored: Rescored[]
  proposals: ProposalChange[]
  head: number
  documents: number
  ontology: Diagnostic[]
  changes: Change[]
  migrated: string[]
  unresolved: Unresolved[]
}

/** A step that resolves what a breaking change breaks; `dropAttribute` names the type in `type`. */
export type Migration = {
  op: 'renameType' | 'renameRelationship' | 'mapType' | 'dropAttribute'
  from: string
  to?: string
  type?: string
}
