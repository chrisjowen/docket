import { z } from 'zod'

import { acct, docket, op, withAcct, withDocket } from './define.js'

/**
 * A docket's ontology (its schema) and what the account attests to score
 * evidence by: the Schema tab's reads, drafts, dry runs and publishes, and
 * its version history. Drafting needs Propose ontology changes on the docket;
 * publishing or rolling back, Publish ontology changes; attestations, Change
 * settings on the account.
 */

const timestamp = z.iso.datetime({ offset: true })
/** Described by the view that draws it, not here. */
const loose = z.record(z.string(), z.unknown())
const yaml = z.string().max(512 * 1024)
/** A migration step: renameType, renameRelationship, retype... as the editor builds them. */
const migration = z.array(loose).max(200)

const Draft = z.object({
  id: z.string(),
  author: z.string(),
  updated_at: timestamp,
  parent_number: z.number().int().nullable(),
  /** Where it started: `editor` (the head), `template:<id>`, `import`, `rollback:v<n>`. */
  source: z.string(),
  message: z.string().nullable(),
})

/**
 * The Schema tab (`ontology.get`): the published head, the open drafts (for
 * whoever may propose), one draft's text, what the documents use, what the
 * account attests about evidence sources, and what the editor offers.
 */
export const OntologyView = z.object({
  head: z.object({ number: z.number().int(), yaml: z.string(), hash: z.string() }).nullable(),
  drafts: z.array(Draft),
  draft: z.object({ id: z.string(), yaml: z.string(), parent_number: z.number().int(), message: z.string().nullable(), source: z.string(), author: z.string() }).nullable(),
  /** How many documents use each type and relationship: what a change would touch. */
  usage: z.object({ types: z.record(z.string(), z.number().int()), relationships: z.record(z.string(), z.number().int()) }),
  /** The directory, the source registry, connected repositories and the records a sample can be tried on; `manage`: may change them. */
  trust: z.object({ people: z.array(loose), registered: z.array(loose), repositories: z.array(loose), records: z.array(loose), manage: z.boolean() }),
  templates: z.array(z.object({ id: z.string(), name: z.string() })),
  vocabulary: z.object({ icons: z.array(z.string()), attribute_types: z.array(z.string()), location_fields: z.array(z.string()) }),
})

/** The published versions, newest first, each with its structural diff from the one before (`ontology.versions`). */
export const OntologyVersions = z.object({
  versions: z.array(
    z.object({
      number: z.number().int(),
      message: z.string().nullable(),
      source: z.string(),
      published_by: z.string(),
      published_at: timestamp.nullable(),
      hash: z.string(),
      classification: z.string(),
      affected: z.number().int(),
      migration: z.array(z.string()),
      dispositions: z.array(z.string()),
      changes: z.array(loose),
      yaml: z.string(),
    }),
  ),
})

/**
 * A dry run's answer (`ontology.check`), as the editor reads it: `ok` with the
 * check (what every document would say, what would be rescored), or not ok
 * with why the text is not an ontology (`invalid`) or the migration does not
 * apply (`migration`).
 */
export const OntologyCheck = z.object({ ok: z.boolean(), check: loose.optional(), invalid: z.array(loose).optional(), migration: z.array(loose).optional() })

const publishInput = {
  expected_head: z.number().int().min(0).describe('The head this was checked against: a publish refuses (409) when another landed first'),
}

export const ONTOLOGY_OPERATIONS = [
  op({
    id: 'ontology.get',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology',
    tag: 'Schema',
    summary: "A docket's schema: the published head, open drafts and one draft's text, what the documents use, and the account's attestations.",
    params: docket,
    query: z.object({ draft: z.string().max(100).optional() }),
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket; Propose ontology changes to see drafts' },
    response: OntologyView,
    status: 200,
  }),
  op({
    id: 'ontology.export',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology/export',
    tag: 'Schema',
    summary: 'The published head, or version `v`, as `entities.yaml` with its Docket header.',
    params: docket,
    query: z.object({ v: z.coerce.number().int().min(1).optional() }),
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket' },
    response: z.object({ number: z.number().int(), filename: z.string(), yaml: z.string() }),
    status: 200,
  }),
  op({
    id: 'ontology.versions',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology/versions',
    tag: 'Schema',
    summary: 'Every published version with its author, message, migration and structural diff from the one before.',
    params: docket,
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket' },
    response: OntologyVersions,
    status: 200,
  }),
  op({
    id: 'ontology.drafts.create',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology/drafts',
    tag: 'Schema',
    summary: 'Starts a draft: from the head, a template, an old version, or an imported entities.yaml (which goes through the same checks).',
    params: docket,
    body: z.object({
      from: z.string().max(100).optional().describe('head (default), template:<id> or v<n>'),
      yaml: yaml.optional().describe('An entities.yaml to import as the draft, instead of `from`'),
    }),
    needs: { capability: 'propose', on: 'docket', text: 'Propose ontology changes on the docket' },
    response: z.object({ id: z.string() }),
    status: 201,
  }),
  op({
    id: 'ontology.drafts.update',
    method: 'PUT',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology/drafts/{id}',
    tag: 'Schema',
    summary: "Saves a draft's text and message, or rebases it onto the head.",
    params: withDocket({ id: z.string().min(1).max(100) }),
    body: z.object({ yaml, message: z.string().max(500).nullable().optional(), rebase: z.boolean().optional() }),
    needs: { capability: 'propose', on: 'docket', text: 'Propose ontology changes on the docket' },
    response: z.object({ id: z.string() }),
    status: 200,
  }),
  op({
    id: 'ontology.drafts.delete',
    method: 'DELETE',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology/drafts/{id}',
    tag: 'Schema',
    summary: 'Discards a draft.',
    params: withDocket({ id: z.string().min(1).max(100) }),
    needs: { capability: 'propose', on: 'docket', text: 'Propose ontology changes on the docket' },
    response: null,
    status: 204,
  }),
  op({
    id: 'ontology.publish',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology/drafts/{id}/publish',
    tag: 'Schema',
    summary:
      'Publishes a draft (saving its text first, when given): refused while a breaking change leaves a record unknown without a disposition, or while it narrows without accept_narrowing.',
    params: withDocket({ id: z.string().min(1).max(100) }),
    body: z.object({
      ...publishInput,
      yaml: yaml.optional(),
      message: z.string().max(500).nullable().optional(),
      migration: migration.optional(),
      accept_narrowing: z.boolean().optional(),
      dispositions: z.record(z.string(), z.string()).optional().describe('What becomes of each record the change leaves unknown, by id'),
    }),
    needs: { capability: 'publish', on: 'docket', text: 'Publish ontology changes on the docket (and Propose, to save the text)' },
    response: z.object({ number: z.number().int() }),
    status: 200,
  }),
  op({
    id: 'ontology.rollback',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology/versions/{number}/rollback',
    tag: 'Schema',
    summary: 'Publishes a new version equal to an old one, checked like any publish.',
    params: withDocket({ number: z.coerce.number().int().min(1) }),
    body: z.object(publishInput),
    needs: { capability: 'publish', on: 'docket', text: 'Publish ontology changes on the docket' },
    response: z.object({ number: z.number().int() }),
    status: 200,
  }),
  op({
    id: 'ontology.check',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology/check',
    tag: 'Schema',
    summary: "The editor's dry run: every document validated against the text, with the migration applied. Writes nothing.",
    params: docket,
    body: z.object({ yaml, migration: migration.optional() }),
    needs: { capability: 'propose', on: 'docket', text: 'Propose ontology changes on the docket' },
    response: OntologyCheck,
    status: 200,
  }),
  op({
    id: 'ontology.convert',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology/convert',
    tag: 'Schema',
    summary: "Rewrites a text's legacy evidence settings as sources and policies that score exactly as they did. Writes nothing.",
    params: docket,
    body: z.object({ yaml }),
    needs: { capability: 'propose', on: 'docket', text: 'Propose ontology changes on the docket' },
    response: z.object({ ok: z.boolean(), yaml: z.string().optional(), problem: z.string().optional() }).loose(),
    status: 200,
  }),
  op({
    id: 'ontology.score',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/ontology/score',
    tag: 'Schema',
    summary: "The Policies tab's preview: what a sample observation would score under the text's policies. Writes nothing.",
    params: docket,
    body: z
      .object({ yaml, source: z.string().min(1).max(64), about: z.string().max(100).optional(), instance: z.string().max(500).optional(), record: z.string().max(200).optional() })
      .loose(),
    needs: { capability: 'propose', on: 'docket', text: 'Propose ontology changes on the docket' },
    response: z.object({ ok: z.boolean() }).loose(),
    status: 200,
  }),

  // --- What the account attests ------------------------------------------------
  op({
    id: 'trust.people.update',
    method: 'PUT',
    path: '/api/v1/accounts/{acct}/people/{login}',
    tag: 'Schema',
    summary: 'Sets what the directory attests about a member (their role, flags...), replacing what it said; every docket is scored again.',
    params: withAcct({ login: z.string().min(1).max(80) }),
    body: z.object({ attributes: z.record(z.string(), z.unknown()) }),
    needs: { capability: 'settings', on: 'account', text: 'Change settings on the account' },
    response: z.object({ login: z.string(), attributes: loose, updated_at: timestamp.nullable() }),
    status: 200,
  }),
  op({
    id: 'trust.sources.register',
    method: 'PUT',
    path: '/api/v1/accounts/{acct}/sources',
    tag: 'Schema',
    summary: 'Registers a source instance (a document by its URL...) with what the account attests about it, or replaces that; every docket is scored again.',
    params: acct,
    body: z.object({ source: z.string().min(1).max(64), instance: z.string().min(1).max(500), attributes: z.record(z.string(), z.unknown()).optional() }),
    needs: { capability: 'settings', on: 'account', text: 'Change settings on the account' },
    response: z.object({ source: z.string(), instance: z.string(), attributes: loose, updated_by: z.string().nullable(), updated_at: timestamp }),
    status: 200,
  }),
  op({
    id: 'trust.sources.unregister',
    method: 'DELETE',
    path: '/api/v1/accounts/{acct}/sources',
    tag: 'Schema',
    summary: 'Unregisters a source instance.',
    params: acct,
    query: z.object({ source: z.string().min(1).max(64), instance: z.string().min(1).max(500) }),
    needs: { capability: 'settings', on: 'account', text: 'Change settings on the account' },
    response: null,
    status: 204,
  }),
] as const
