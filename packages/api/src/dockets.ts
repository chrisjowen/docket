import { z } from 'zod'

import { docket, op } from './define.js'

/**
 * The operations inside one docket - what its pages read and change: its
 * records and how they connect, its activity, documents, ontology and
 * proposals. Each needs what the docket's page or button needs, on that
 * docket (`/accounts/{acct}/dockets/{docket}/...`): 404 where the caller
 * cannot see it, 403 where they see it but may not read it or lack the
 * capability.
 */

const timestamp = z.iso.datetime({ offset: true })
/** A record as rich as the docket's ontology makes it: described by the view that draws it, not here. */
const loose = z.record(z.string(), z.unknown())

/**
 * A docket's records and how they connect (`dockets.graph`), in the shape
 * `docket open` serves at `GET /api/graph` (docket-ui's `UiGraph`): its
 * records (each with its standing on the evidence), their relations, the
 * types and relationships the ontology registers, the validator's
 * diagnostics, how far each store's index has caught up, and the ontology's
 * trust bands with the pending replacement proposals.
 */
export const Graph = z.object({
  project: z.object({ name: z.string(), root: z.string() }),
  entities: z.array(loose),
  edges: z.array(loose),
  types: z.array(loose),
  relationships: z.array(loose),
  diagnostics: z.array(loose),
  index: z.object({ synced: z.boolean(), behind: z.number().int(), instances: z.array(loose) }).loose(),
  trust: z.object({ bands: z.object({ established: z.number(), probable: z.number() }), proposals: z.array(loose) }),
})

/** The channels a change reaches a docket through. */
export const CHANNEL_IDS = ['mcp', 'ui', 'cli', 'repo', 'ontology', 'enrichment'] as const

/** One change to a docket's knowledge, as its activity log shows it. */
export const ActivityEvent = z.object({
  id: z.string(),
  at: timestamp,
  channel: z.string(),
  action: z.string(),
  /** The audit actor: `user:<id>`, `token:<prefix>`, `oauth:<client>/...`. */
  actor: z.string(),
  /** How the actor reads: @login, or how a token or client names itself. */
  actor_label: z.string(),
  outcome: z.string(),
  documents: z.array(
    z.object({ document_id: z.string().nullable(), path: z.string(), resource_id: z.string().nullable(), revision: z.number().int().nullable(), change: z.string() }),
  ),
  evidence_count: z.number().int(),
  resource_id: z.string().nullable(),
  evidence: z.array(loose),
  diagnostics: z.array(z.object({ severity: z.string(), code: z.string(), message: z.string() })),
  reason: z.string().nullable(),
  ontology: loose.nullable(),
  /** Why the change's detail could not be read, when it could not. */
  detail_error: z.string().nullable(),
  request_id: z.string(),
})

/** A docket's activity (`activity.list`): its changes, newest first, and the channels and actors to filter by. */
export const Activity = z.object({
  channels: z.array(z.string()),
  actors: z.array(z.object({ actor: z.string(), label: z.string() })),
  events: z.array(ActivityEvent),
})

export const DOCKET_OPERATIONS = [
  op({
    id: 'dockets.graph',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/graph',
    tag: 'Records',
    summary: "A docket's records and how they connect, each with its standing on the evidence, and how far its index has caught up.",
    params: docket,
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket' },
    response: Graph,
    status: 200,
  }),
  op({
    id: 'activity.list',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/activity',
    tag: 'Records',
    summary: "A docket's activity, newest first: every change to its knowledge, who made it, through which channel, and what the validator said.",
    params: docket,
    query: z.object({
      channel: z.enum(CHANNEL_IDS).optional(),
      actor: z.string().max(300).optional().describe('An actor, as `actors` lists them'),
      limit: z.coerce.number().int().min(1).max(200).optional().describe('At most this many (default 200)'),
    }),
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket' },
    response: Activity,
    status: 200,
  }),
] as const
