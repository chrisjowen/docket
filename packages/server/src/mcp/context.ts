import type { Tool } from '@chrisjowen/docket'

import type { Role } from '../auth/roles.js'
import type { Scope } from '../auth/scopes.js'
import type { AuditOutcome, StoreContext, StoreRunner } from '../ports.js'
import type { Writer } from '../write/inputs.js'
import type { QueryClient } from './query.js'

/**
 * What a workspace's MCP tools run with: one workspace, named by the
 * caller's credential (never by a tool's arguments), and the ways in to its
 * data. The MCP handler makes one for each request; a deployment supplies the
 * store, the query service and the model gate behind it.
 */
export interface ToolContext extends ToolOptions {
  workspaceId: string
  /** The workspace's graph browser: `docket_search`'s `viewer`, where a resource opens at `#<id>`. */
  viewer: string
  /** The workspace's ontology history, where a published version can be rolled back. */
  ontologyHistory: string
  /** Runs `fn` in one transaction in the workspace's store. */
  store: StoreRunner
  /** Where search and ask are answered: the workspace's projections. */
  query: QueryClient
  /** Runs before every model call (`docket_ask`): throws when the caller may not make one now. */
  beforeModelCall(): Promise<void>
  /** Who is calling, as the audit log names them. */
  actor: string
  /** The member the credential belongs to, whose questions a query trace files them under. */
  userId: string
  /** The person the caller acts for, as the people directory names them; absent when they act for no one. */
  actsFor?: string
  /** Who writes, as the write tools stamp evidence with and record in the activity log: looked up only when a write tool runs. */
  writer(): Promise<Writer>
  /** The caller's role now: `docket_publish_ontology_change` checks it against the workspace's setting. */
  role(): Promise<Role | null>
  /**
   * Runs a write in one store transaction and records the request's audit
   * event in it, last, so the change and its audit event commit together.
   * `fn` says how the call went and which resources it touched.
   */
  audited<T>(fn: (ctx: StoreContext) => Promise<{ value: T; outcome: AuditOutcome; target: string[] }>): Promise<T>
}

/**
 * How a deployment shapes what the tools answer, where it differs from
 * docket's own. Every option is output only, and absent means docket's own.
 */
export interface ToolOptions {
  /**
   * The link `docket_get` answers with for resource `id`: `context.viewer`
   * when absent. docket's answer adds `#<id>` to it.
   */
  resourceViewer?(id: string): string
  /**
   * How `docket_get` reads a pending proposal: `full`, the open proposal as
   * the store holds it (the default), or `summary`, just `proposal`, `by`,
   * `reason`, `score`, `threshold` and `stale` (and `id` on `pendingReplaces`).
   */
  pendingView?: 'full' | 'summary'
  /**
   * Whether `docket_get` shows a newer proposal for a record that is already
   * superseded (`pendingReplacement`): false by default.
   */
  pendingWhenSuperseded?: boolean
  /**
   * The audit target of `docket_add_evidence` on a supersede proposal:
   * `resource`, the record the proposal would replace (the default, nothing
   * when the proposal is not found), or `both`, that record and its
   * replacement, and the supersession id itself when the proposal is not
   * found.
   */
  auditProposalTargets?: 'resource' | 'both'
  /** Words a deployment chooses for its tools: docket's own when absent. */
  wording?: ToolWording
}

/** Words in the tools' definitions and answers that a deployment may choose. */
export interface ToolWording {
  /** `docket_retire`'s whole description: docket's says what is "written on this server". */
  retireDescription?: string
  /** `docket_search`'s note when the index is behind: "the server is still projecting the latest writes." by default. */
  searchBehind?: string
}

/** A tool and the scope a call to it needs. */
export interface ServerTool {
  scope: Scope
  tool: Tool
}

export { failed, UNTRUSTED_NOTE } from '../docket.js'

/**
 * What `beforeModelCall` throws when the caller may not make a model call
 * now, with the message the model reads. An error named `AiCapReached` (a
 * spent AI budget) reads as `CAP_MESSAGE`.
 */
export class ModelCallRefused extends Error {
  override name = 'ModelCallRefused'
}
