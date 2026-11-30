// SPDX-License-Identifier: Apache-2.0
import type { DraftCheck, Migration } from './check'

/*
 * What the schema editor asks of the page around it: Docket Cloud's (through
 * `@docket/api`'s `ontology.*` operations) or docket open's and docket serve's
 * (through `/api/ontology`). The editor itself fetches nothing.
 */

/** A change the page made, or why it could not. */
export type Outcome = { ok: true; message?: string } | { ok: false; problem: string; diagnostics?: string[] }

/** The dry run's answer: the check, or why the text is not an ontology or the migration does not apply. */
export type CheckAnswer = { ok: true; check: DraftCheck } | { ok: false; invalid?: { message: string }[]; migration?: string[] }

export interface PublishRequest {
  yaml: string
  message: string | null
  expectedHead: number
  migration: Migration[]
  acceptNarrowing: boolean
  dispositions: Record<string, string>
}

export interface SchemaClient {
  /** Every document validated against the text, with the migration applied. Writes nothing; throws when it cannot be reached. */
  check(yaml: string, migration: Migration[]): Promise<CheckAnswer>
  /** The text with its legacy evidence settings rewritten as sources and policies. */
  convert(yaml: string): Promise<{ ok: boolean; yaml?: string; problem?: string }>
  /** The Policies tab's preview: what a sample observation would score. Null when this page cannot preview. */
  score: ((body: Record<string, unknown>) => Promise<Record<string, unknown> & { ok: boolean }>) | null
  /** Saves the draft's text and message, or rebases it onto the head. */
  save(input: { yaml: string; message: string | null; rebase: boolean }): Promise<Outcome>
  /** Discards the draft; the page goes on to the head. */
  discard(): Promise<Outcome>
  /** Publishes the draft; the page goes on to the history. */
  publish(input: PublishRequest): Promise<Outcome>
  /** What the account attests about sources, when this page can change it (Docket Cloud). */
  trust?: TrustWrites | null
  /** Where the account's users are listed, for the Sources tab to link to; null when there is no such page. */
  membersHref?: string | null
}

export interface TrustWrites {
  setPerson(login: string, attributes: Record<string, unknown>): Promise<Outcome>
  register(source: string, instance: string, attributes: Record<string, string>): Promise<Outcome>
  unregister(source: string, instance: string): Promise<Outcome>
}

/** Where the editor is - its tab and what is selected - so a link opens it at the same place. */
export interface Place {
  tab?: string | null
  type?: string | null
  source?: string | null
  policy?: string | null
  try?: string | null
  rule?: string | null
}
