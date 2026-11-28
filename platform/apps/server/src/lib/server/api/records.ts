// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'
import {
  addEvidence,
  describeResource,
  enqueue,
  explainEntity,
  explainLink,
  hasErrors,
  listDocuments,
  listIngests,
  orgTrust,
  parseOntology,
  publishedOntology,
  readWorkspace,
  trustModel,
  writeResource,
  type Diagnostic,
  type EvidenceInput,
  type WriteResult,
} from '@docket/platform-canonical-store'

import { ACTIVITY_SHOWN, activityEntries } from '../activity'
import { searchAcross } from '../ask'
import { askDeps } from '../ask-runtime'
import { captureVocabulary, shown } from '../capture'
import { activityActors, actorNames } from '../workspace'
import { ApiFailure } from './caller'
import { auditFields, inDocket, writerOf, type ApiCall, type DocketScope, type Handler } from './context'

/**
 * A docket's record (the graph tab): what the capture forms offer, the
 * timeline's history, the direct search, a record's confidence explained,
 * the captures themselves and rebuilding the index - each with the check
 * the graph tab made, on the docket (`inDocket`).
 */

const evidence = (value: unknown) => (Array.isArray(value) ? (value as EvidenceInput[]) : [])

/** A refused write: nothing is written, and the call is recorded as refused, with each error's code. */
function refused(diagnostics: readonly Diagnostic[]): never {
  const errors = diagnostics.filter((d) => d.severity === 'error')
  throw new ApiFailure(
    'invalid_request',
    errors.map((d) => d.message).join(' ') || 'Not written.',
    errors.map((d) => ({ path: 'body', message: d.message, code: d.code })),
  )
}

/**
 * One capture as the caller (`writerOf`), its audit event in the same transaction. A refused write is kept as the
 * page kept it - the activity log's refused entry and the audit event saying invalid - and answered as an
 * `invalid_request` once that is committed.
 */
async function capture(call: ApiCall, write: (scope: DocketScope) => Promise<WriteResult>) {
  const id = String(call.body.id ?? '')
  call.audit.target = [id.slice(0, 200)]
  const result = await inDocket(
    call,
    async (scope) => {
      const done = await write(scope)
      await audit(scope.ctx.tx, auditFields(call, hasErrors(done.diagnostics) ? 'invalid' : 'ok'))
      return done
    },
    { cap: 'write', denied: 'You cannot write to this docket.' },
  )
  call.audit.written = true
  if (hasErrors(result.diagnostics)) refused(result.diagnostics)
  return { body: { id, created: result.created, changed: result.changed, diagnostics: shown(result.diagnostics) } }
}

export const RECORD_HANDLERS: Record<string, Handler> = {
  'records.vocabulary': async (call) => {
    const vocabulary = await inDocket(call, async ({ workspace, ctx }) => {
      const head = await publishedOntology(ctx, workspace.id)
      return captureVocabulary(head ? parseOntology(head.text).ontology : null)
    })
    return {
      body: {
        types: vocabulary.types,
        relationships: vocabulary.relationships,
        sources: vocabulary.sources.map((source) => ({ name: source.name, description: source.description, requires: source.requires, requires_any: source.requiresAny })),
        location_fields: vocabulary.locationFields,
      },
    }
  },

  'records.history': async (call) => {
    const read = await inDocket(call, async ({ acct, workspace, ctx }) => ({
      acct,
      events: await listIngests(ctx, { workspaceId: workspace.id, limit: ACTIVITY_SHOWN }),
      records: await listDocuments(ctx.tx, workspace.id),
    }))
    const name = await actorNames(read.acct)
    return {
      body: {
        activity: activityEntries(read.events, activityActors(name)),
        documents: read.records.map((record) => ({
          path: record.path,
          origin: record.origin,
          origin_ref: record.originRef ?? null,
          revision: record.revision,
          created_by: name(record.createdBy),
          created_at: record.createdAt.toISOString(),
        })),
      },
    }
  },

  'records.search': async (call) => {
    const { acct, workspace } = await inDocket(call, async ({ acct, workspace }) => ({ acct, workspace }))
    const one = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
    const filters = { types: [one(call.query.type)].filter(Boolean), tags: [one(call.query.tag)].filter(Boolean) }
    // As the caller, so the search is kept in their query log.
    const found = await searchAcross(askDeps(acct, call.caller.user.id), [{ id: workspace.id, slug: workspace.slug, name: workspace.name }], one(call.query.q), filters)
    return { body: { matched: found.hits.map((hit) => hit.id), notes: found.notes.map((note) => note.message) } }
  },

  'records.explain': async (call) => {
    const id = String(call.query.id)
    const rel = typeof call.query.rel === 'string' ? call.query.rel.trim() : ''
    const target = typeof call.query.target === 'string' ? call.query.target.trim() : ''
    const explained = await inDocket(call, async ({ workspace, ctx }) => {
      const read = await readWorkspace(ctx, workspace.id)
      const entity = read.entities.find((each) => each.id === id)
      if (!entity) throw new ApiFailure('not_found', 'No such record.')
      const model = trustModel(read.ontology ?? { version: 1, resourceTypes: {}, relationships: {} }, await orgTrust(ctx))
      if (rel || target) {
        const link = entity.links.find((each) => each.rel === rel && each.target === target)
        if (!link) throw new ApiFailure('not_found', 'No such link.')
        return explainLink(model, link.rel, link.evidence)
      }
      return explainEntity(model, entity)
    })
    return { body: { explained } }
  },

  'records.write': (call) =>
    capture(call, async ({ workspace, ctx }) =>
      writeResource(ctx, await writerOf(call, workspace.id), {
        id: String(call.body.id),
        type: String(call.body.type),
        title: String(call.body.title),
        ...(call.body.attributes && Object.keys(call.body.attributes).length ? { attributes: call.body.attributes as Record<string, unknown> } : {}),
        ...(typeof call.body.body === 'string' && call.body.body.trim() ? { body: call.body.body } : {}),
        evidence: evidence(call.body.evidence),
      }),
    ),

  'records.link': (call) =>
    capture(call, async ({ workspace, ctx }) => {
      const id = String(call.body.id)
      const from = await describeResource(ctx, workspace.id, id)
      if (!from) throw new ApiFailure('invalid_request', `There is no resource ${id} in this docket.`)
      return writeResource(ctx, await writerOf(call, workspace.id), {
        id,
        type: from.type,
        title: from.title,
        links: [{ rel: String(call.body.rel), target: String(call.body.target), evidence: evidence(call.body.evidence) }],
        evidence: [],
      })
    }),

  'records.evidence': (call) =>
    capture(call, async ({ workspace, ctx }) => {
      const link = call.body.link as { rel: string; target: string } | undefined
      return addEvidence(ctx, await writerOf(call, workspace.id), { id: String(call.body.id), ...(link ? { link } : {}), evidence: evidence(call.body.evidence) })
    }),

  'dockets.rebuild': async (call) => {
    await inDocket(call, async ({ workspace, ctx }) => enqueue(ctx.tx, workspace.id, 'rebuild'), {
      cap: 'publish',
      change: true,
      denied: "Only someone who publishes this docket's ontology can rebuild its index.",
    })
    return { status: 204, body: null }
  },
}
