// SPDX-License-Identifier: AGPL-3.0-only
import type { ResponseBody } from '@docket/api'

import { attributesFromForm, evidenceFromForm, type CaptureProblem, type CaptureVocabulary } from '$platform/graph/capture'
import type { GraphHistory } from '$platform/graph/browse'

import { fail, text, type PageAction } from './actions'
import { ApiError, call } from './api'

/**
 * A docket's record (the graph tab), as the server's page drew it: what the
 * capture forms offer (`records.vocabulary`), the timeline's history
 * (`records.history`), and the forms' actions - captures (`records.write`,
 * `records.link`, `records.evidence`) and Rebuild index (`dockets.rebuild`).
 */

/** What the capture forms offer, as the capture panel reads it. */
export function vocabularyOf(answer: ResponseBody<'records.vocabulary'>): CaptureVocabulary {
  return {
    types: answer.types,
    relationships: answer.relationships,
    sources: answer.sources.map((source) => ({ name: source.name, description: source.description, requires: source.requires, requiresAny: source.requires_any })),
    locationFields: answer.location_fields,
  }
}

/** The timeline's history, as the graph's views read it. */
export function historyOf(answer: ResponseBody<'records.history'>): GraphHistory {
  return {
    activity: answer.activity as unknown as GraphHistory['activity'],
    documents: answer.documents.map((document) => ({
      path: document.path,
      origin: document.origin,
      originRef: document.origin_ref,
      revision: document.revision,
      createdBy: document.created_by,
      createdAt: document.created_at,
    })),
  }
}

type Kind = 'resource' | 'link' | 'evidence'

const problems = (cause: unknown): CaptureProblem[] =>
  cause instanceof ApiError
    ? cause.issues.length
      ? cause.issues.map((issue) => ({ severity: 'error' as const, code: issue.code ?? 'invalid', message: issue.message }))
      : [{ severity: 'error', code: cause.code, message: cause.message }]
    : [{ severity: 'error', code: 'error', message: 'The capture could not be written. Try again.' }]

/** The capture panel's forms and Rebuild index, by the names the server's page gave its actions. */
export function recordActions(docket: () => { acct: string; docket: string }, vocabulary: () => CaptureVocabulary): Record<string, PageAction> {
  /** One capture: written, the words the server's page used; refused, the panel shows why and stays open. */
  const capture =
    (kind: Kind, write: (form: FormData, evidence: Record<string, unknown>[]) => Promise<ResponseBody<'records.write'>> | CaptureProblem[]): PageAction =>
    async (form) => {
      const id = text(form, 'id').trim()
      try {
        const done = await write(form, evidenceFromForm(form, vocabulary().locationFields))
        if (Array.isArray(done)) return fail(400, { capture: { kind, id, diagnostics: done, done: false } })
        const what = kind === 'resource' ? (done.created ? 'Captured' : 'Updated') : kind === 'link' ? 'Linked' : 'Added evidence to'
        return {
          flash: done.changed ? `${what} ${id}. Search picks it up at the next index update.` : `Nothing new: ${id} already holds this.`,
          capture: { kind, id, diagnostics: done.diagnostics, done: true },
        }
      } catch (cause) {
        if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403 || cause.status === 404)) throw cause
        return fail(400, { capture: { kind, id, diagnostics: problems(cause), done: false } })
      }
    }

  return {
    rebuild: async () => {
      await call(fetch, 'dockets.rebuild', { params: docket() })
      return { flash: 'Rebuilding the index: every document is projected again. Search catches up in a few minutes.' }
    },
    resource: capture('resource', (form, evidence) => {
      const type = text(form, 'type').trim()
      const attributes = attributesFromForm(form, vocabulary().types.find((candidate) => candidate.name === type)?.attributes ?? [])
      if (attributes.problems.length) return attributes.problems
      const body = text(form, 'body')
      return call(fetch, 'records.write', {
        params: docket(),
        body: {
          id: text(form, 'id').trim(),
          type,
          title: text(form, 'title').trim(),
          ...(Object.keys(attributes.values).length ? { attributes: attributes.values } : {}),
          ...(body.trim() ? { body } : {}),
          evidence,
        },
      })
    }),
    link: capture('link', (form, evidence) =>
      call(fetch, 'records.link', { params: docket(), body: { id: text(form, 'id').trim(), rel: text(form, 'rel').trim(), target: text(form, 'target').trim(), evidence } }),
    ),
    evidence: capture('evidence', (form, evidence) => {
      // `<rel> <target>`: relationship names have no spaces.
      const chosen = text(form, 'link').trim()
      const space = chosen.indexOf(' ')
      const link = space > 0 ? { rel: chosen.slice(0, space), target: chosen.slice(space + 1) } : undefined
      return call(fetch, 'records.evidence', { params: docket(), body: { id: text(form, 'id').trim(), ...(link ? { link } : {}), evidence } })
    }),
  }
}
