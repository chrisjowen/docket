import { z } from 'zod'

import { docket, op, withDocket } from './define.js'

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

export const PROPOSAL_STATUSES = ['pending', 'accepted', 'rejected'] as const

/** One replacement awaiting proof, or decided: which record it would replace, by which, and how far its evidence goes. */
export const ProposalRow = z.object({
  id: z.string(),
  status: z.enum(PROPOSAL_STATUSES),
  /** The record it would replace, and the one replacing it, by id and (while they exist) title. */
  resource: z.string(),
  resource_title: z.string().nullable(),
  by: z.string(),
  by_title: z.string().nullable(),
  score: z.number().nullable(),
  threshold: z.number().nullable(),
  /** Its score was taken before the evidence last changed. */
  stale: z.boolean(),
  recorded_at: timestamp,
})

/**
 * A docket's proposals (`proposals.list`): one status's queue, how many each
 * status holds, and one proposal in full - the one asked for, or the first in
 * the queue - with its evidence explained (as `/api/o/.../proposals/{id}`
 * shows a proposal), what a confirmation from the caller would be worth, and
 * what an agent that proposed it was told (`docket_supersede`'s answer).
 */
export const Proposals = z.object({
  status: z.enum([...PROPOSAL_STATUSES, 'all']),
  counts: z.object({ pending: z.number().int(), accepted: z.number().int(), rejected: z.number().int(), all: z.number().int() }),
  proposals: z.array(ProposalRow),
  detail: loose.nullable(),
})

/** A decision on a proposal (`proposals.decide`): the proposal as it now stands. */
export const ProposalDecision = z.object({
  decision: z.enum(['confirm', 'reject', 'accept']),
  changed: z.boolean(),
  proposal: z.object({ status: z.enum(PROPOSAL_STATUSES), score: z.number(), threshold: z.number() }).loose().nullable(),
})

const Finding = z.object({ severity: z.string(), code: z.string(), message: z.string() })

/** One of a docket's canonical documents: docket Markdown at its canonical path, and what the validator says of it. */
export const DocumentRow = z.object({
  path: z.string(),
  resource_id: z.string(),
  resource_type: z.string(),
  title: z.string().nullable(),
  /** Where it came from: written here (`cloud`), synced from a repo (`repo`)... */
  origin: z.string(),
  revision: z.number().int(),
  /** Who wrote its first revision, as the app names them. */
  created_by: z.string(),
  /** What docket's validator says about it under the published ontology. */
  diagnostics: z.array(Finding),
})

/** A docket's documents (`documents.list`), and how many it may hold. */
export const Documents = z.object({ limit: z.number().int(), documents: z.array(DocumentRow) })

/** One live document (`documents.get`): its record, one revision's text as written, and every revision, newest first. */
export const DocumentDetail = z.object({
  document: z.object({
    path: z.string(),
    resource_id: z.string(),
    resource_type: z.string(),
    title: z.string().nullable(),
    origin: z.string(),
    origin_ref: z.string().nullable(),
    revision: z.number().int(),
    created_by: z.string(),
    created_at: timestamp,
  }),
  shown: z.object({
    revision: z.number().int(),
    current: z.boolean(),
    /** Why this revision could not be opened, when it could not. */
    error: z.string().nullable(),
    /** Its frontmatter block and its body, as written. */
    frontmatter: z.string().nullable(),
    body: z.string(),
  }),
  revisions: z.array(z.object({ revision: z.number().int(), created_by: z.string(), created_at: timestamp })),
})

/** What an import came to (`documents.import`): the records written, the files that changed nothing, and each file refused. */
export const DocumentsImported = z.object({ written: z.array(z.string()), unchanged: z.number().int(), problems: z.array(z.string()) })

const documentPath = z.string().min(1).max(500).describe('The document\'s canonical path: .docket/resources/<type>/<slug>.md')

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
  op({
    id: 'proposals.list',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/proposals',
    tag: 'Proposals',
    summary: "A docket's proposals - replacements awaiting proof - by status, with one in full.",
    params: docket,
    query: z.object({
      status: z.enum([...PROPOSAL_STATUSES, 'all']).optional().describe('Default: pending, or all with `id`'),
      id: z.string().min(1).max(100).optional().describe('The proposal to show in full; default: the first listed'),
    }),
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket' },
    response: Proposals,
    status: 200,
  }),
  op({
    id: 'proposals.decide',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/proposals/{id}/decision',
    tag: 'Proposals',
    summary:
      'Decides on a pending proposal: confirm it (first-hand evidence from you, scored like any other), reject it (the older record stays current; both are kept), or accept it regardless of its score (an override).',
    params: withDocket({ id: z.string().min(1).max(100) }),
    body: z.object({
      decision: z.enum(['confirm', 'reject', 'accept']),
      note: z.string().max(2000).optional().describe('With confirm: what you saw'),
      reason: z.string().max(2000).optional().describe('With reject or accept: why (required)'),
    }),
    needs: { capability: 'write', on: 'docket', text: 'Write on the docket to confirm or reject; Decide on proposals to accept regardless' },
    response: ProposalDecision,
    status: 200,
  }),
  op({
    id: 'documents.list',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/documents',
    tag: 'Documents',
    summary: "A docket's canonical documents, each with what the validator says of it under the published ontology.",
    params: docket,
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket' },
    response: Documents,
    status: 200,
  }),
  op({
    id: 'documents.get',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/document',
    tag: 'Documents',
    summary: 'One live document, decrypted: its record, its text as written (the current revision, or `rev`), and every revision.',
    params: docket,
    query: z.object({ path: documentPath, rev: z.coerce.number().int().min(1).optional() }),
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket' },
    response: DocumentDetail,
    status: 200,
  }),
  op({
    id: 'documents.import',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/documents',
    tag: 'Documents',
    summary: 'Writes docket Markdown files as documents at their canonical paths, from their frontmatter; a file already there becomes a new revision.',
    params: docket,
    body: z.object({
      files: z
        .array(z.object({ name: z.string().min(1).max(200), text: z.string().max(256 * 1024) }))
        .min(1)
        .max(100),
    }),
    needs: { capability: 'write', on: 'docket', text: 'Write on the docket' },
    response: DocumentsImported,
    status: 200,
  }),
  op({
    id: 'documents.retire',
    method: 'DELETE',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/document',
    tag: 'Documents',
    summary: 'Retires a document: its record leaves the projections at the next reconciliation; its revisions are kept.',
    params: docket,
    query: z.object({ path: documentPath }),
    needs: { capability: 'write', on: 'docket', text: 'Write on the docket' },
    response: z.object({ path: z.string(), resource_id: z.string() }),
    status: 200,
  }),
] as const
