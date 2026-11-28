// SPDX-License-Identifier: AGPL-3.0-only
import type { ResponseBody } from '@docket/api'

import type { TrustData } from '$platform/ontology/schema'

import { fail, redirectTo, text, type ActionData, type PageAction } from './actions'
import { ApiError, call } from './api'

/**
 * A docket's Schema tab and its history, as the server's pages drew them:
 * read from `ontology.get` and `ontology.versions`, their forms' actions
 * made through the draft, publish and rollback operations.
 */

type Docket = { acct: string; docket: string }

/** The Schema tab, as the page and the schema editor read it. */
export function schemaOf(view: ResponseBody<'ontology.get'>, here: { propose: boolean; publish: boolean }) {
  return {
    propose: here.propose,
    publish: here.publish,
    head: view.head,
    drafts: view.drafts.map((draft) => ({
      id: draft.id,
      author: draft.author,
      updatedAt: draft.updated_at,
      parentNumber: draft.parent_number,
      source: draft.source,
      message: draft.message,
    })),
    draft: view.draft
      ? { id: view.draft.id, yaml: view.draft.yaml, parentNumber: view.draft.parent_number, message: view.draft.message, source: view.draft.source, author: view.draft.author }
      : null,
    usage: view.usage,
    // The directory and registry as the Sources pane reads them (camelCase from the server's own views).
    trust: view.trust as unknown as SchemaTrust,
    templates: view.templates,
    vocabulary: { icons: view.vocabulary.icons, attributeTypes: view.vocabulary.attribute_types, locationFields: view.vocabulary.location_fields },
  }
}

/** What the schema editor's Sources and Policies panes read about the account's attestations. */
export type SchemaTrust = TrustData & {
  records: { id: string; title: string; type: string; confidence: number }[]
}

/** The operations' paths the editor calls itself, for its dry run, its preview and its converter. */
export const editorUrls = ({ acct, docket }: Docket) => {
  const base = `/api/v1/accounts/${encodeURIComponent(acct)}/dockets/${encodeURIComponent(docket)}/ontology`
  return { check: `${base}/check`, score: `${base}/score`, convert: `${base}/convert` }
}

/** A refused publish or save, as the server's page worded it for the editor. */
export function refusal(cause: unknown): ActionData {
  if (!(cause instanceof ApiError)) return { problem: 'That could not be done. Try again.' }
  const blocked = cause.issues.find((issue) => issue.code === 'breaking' || issue.code === 'narrowing')
  if (blocked) return { problem: cause.message, blocked: blocked.code }
  if (cause.message === 'That is not a valid docket ontology.') return { problem: cause.message, diagnostics: cause.issues.map((issue) => issue.message) }
  return { problem: cause.message }
}

const json = (data: FormData, name: string): unknown => {
  try {
    return JSON.parse(text(data, name) || 'null')
  } catch {
    return null
  }
}

/** The Schema tab's forms: start or import a draft, save, rebase, discard and publish it. */
export function schemaActions(docket: () => Docket): Record<string, PageAction> {
  const here = () => `/a/${docket().acct}/d/${docket().docket}/ontology`
  const guarded =
    (action: PageAction): PageAction =>
    async (data, at) => {
      try {
        return await action(data, at)
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 401) throw cause
        return fail(cause instanceof ApiError ? cause.status : 500, refusal(cause))
      }
    }
  return {
    draft: guarded(async (data) => {
      const { id } = await call(fetch, 'ontology.drafts.create', { params: docket(), body: { from: text(data, 'from') || 'head' } })
      return redirectTo(`${here()}?draft=${id}`)
    }),
    import: guarded(async (data) => {
      const file = data.get('file')
      const yaml = file instanceof File && file.size > 0 ? await file.text() : text(data, 'yaml')
      if (!yaml.trim()) return fail(400, { problem: 'Choose an entities.yaml file, or paste one.' })
      const { id } = await call(fetch, 'ontology.drafts.create', { params: docket(), body: { yaml } })
      return redirectTo(`${here()}?draft=${id}`)
    }),
    save: guarded(async (data) => {
      const rebase = data.get('rebase') === 'on'
      await call(fetch, 'ontology.drafts.update', {
        params: { ...docket(), id: text(data, 'draft') },
        body: { yaml: text(data, 'yaml'), message: text(data, 'message').trim() || null, rebase },
      })
      return { flash: rebase ? 'Draft rebased onto the head. Check it again before you publish.' : 'Draft saved.' }
    }),
    discard: guarded(async (data) => {
      await call(fetch, 'ontology.drafts.delete', { params: { ...docket(), id: text(data, 'draft') } })
      return redirectTo(here())
    }),
    publish: guarded(async (data) => {
      const migration = json(data, 'migration')
      if (migration !== null && !Array.isArray(migration)) return fail(400, { problem: 'The migration is not a list.' })
      const dispositions = json(data, 'dispositions')
      const { number } = await call(fetch, 'ontology.publish', {
        params: { ...docket(), id: text(data, 'draft') },
        body: {
          expected_head: Number(text(data, 'expectedHead') || 0),
          ...(text(data, 'yaml') ? { yaml: text(data, 'yaml') } : {}),
          message: text(data, 'message').trim() || null,
          migration: (migration ?? []) as Record<string, unknown>[],
          accept_narrowing: data.get('acceptNarrowing') === 'on',
          dispositions: (dispositions && typeof dispositions === 'object' ? dispositions : {}) as Record<string, string>,
        },
      })
      return redirectTo(`${here()}/history?published=${number}`)
    }),
  }
}

/** The history page's forms: roll back to a version, or open one as a draft. */
export function historyActions(docket: () => Docket): Record<string, PageAction> {
  return {
    rollback: async (data) => {
      const { number } = await call(fetch, 'ontology.rollback', {
        params: { ...docket(), number: text(data, 'to') },
        body: { expected_head: Number(text(data, 'expectedHead') || 0) },
      })
      return redirectTo(`?published=${number}`)
    },
    draft: async (data) => {
      const { id } = await call(fetch, 'ontology.drafts.create', { params: docket(), body: { from: `v${text(data, 'from')}` } })
      return redirectTo(`/a/${docket().acct}/d/${docket().docket}/ontology?draft=${id}`)
    },
  }
}
