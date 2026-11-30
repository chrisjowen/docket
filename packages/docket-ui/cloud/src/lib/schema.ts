// SPDX-License-Identifier: AGPL-3.0-only
import { afterNavigate, goto, invalidateAll, replaceState } from '$app/navigation'
import { page } from '$app/state'
import type { ResponseBody } from '@docket/api'
import { untrack } from 'svelte'

import type { Outcome, Place, SchemaClient } from '$schema/client'
import type { TrustData } from '$schema/schema'

import { fail, redirectTo, runAction, text, type ActionData, type PageAction } from './actions'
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

/**
 * The schema editor's calls on a Docket Cloud page: its save, discard and
 * publish are the page's own actions (`?/save`, `?/discard`, `?/publish`),
 * posted the fields its forms posted, so every action and redirect stays as it
 * was; its dry run, preview and converter are the operations at `urls`; and
 * what the account attests is changed through its people and sources
 * operations.
 */
export function editorClient({ draft, csrf, urls, org }: { draft: string; csrf: string | null; urls: { check: string; score: string; convert: string }; org: string }): SchemaClient {
  const headers = { 'content-type': 'application/json', 'x-csrf-token': csrf ?? '' }
  const post = async (url: string, body: unknown) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
  /** Runs one of the page's actions, as its form's post did. */
  const action = async (name: string, fields: Record<string, string>): Promise<Outcome> => {
    const data = new FormData()
    data.set('draft', draft)
    for (const [key, value] of Object.entries(fields)) data.set(key, value)
    const result = await runAction(new URL(`?/${name}`, location.href), data)
    if (result.type === 'redirect') {
      await goto(result.location)
      return { ok: true }
    }
    if (result.type === 'success') {
      await invalidateAll()
      const flash = (result.data as { flash?: unknown } | undefined)?.flash
      return { ok: true, ...(typeof flash === 'string' ? { message: flash } : {}) }
    }
    if (result.type === 'failure') {
      const data = (result.data ?? {}) as { problem?: unknown; diagnostics?: unknown }
      return {
        ok: false,
        problem: typeof data.problem === 'string' ? data.problem : 'That could not be done. Try again.',
        ...(Array.isArray(data.diagnostics) ? { diagnostics: data.diagnostics as string[] } : {}),
      }
    }
    return { ok: false, problem: result.type === 'error' ? String((result.error as { message?: unknown })?.message ?? 'That could not be done.') : 'That could not be done.' }
  }
  const attest = async (url: string, method: 'PUT' | 'DELETE', body?: unknown): Promise<Outcome> => {
    const response = await fetch(url, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    if (response.ok) return { ok: true }
    const problem = (await response.json().catch(() => null)) as { error_description?: string; message?: string } | null
    return { ok: false, problem: problem?.error_description ?? problem?.message ?? `That was refused (${response.status}).` }
  }
  const account = `/api/v1/accounts/${encodeURIComponent(org)}`
  return {
    async check(yaml, migration) {
      const response = await post(urls.check, { yaml, migration })
      if (!response.ok) throw new Error(`The check failed (${response.status}). Try again in a moment.`)
      return response.json()
    },
    async convert(yaml) {
      const response = await post(urls.convert, { yaml })
      return (await response.json().catch(() => null)) ?? { ok: false }
    },
    async score(body) {
      const response = await post(urls.score, body)
      return response.ok ? response.json() : { ok: false, problem: `The preview failed (${response.status}).` }
    },
    save: ({ yaml, message, rebase }) => action('save', { yaml, message: message ?? '', ...(rebase ? { rebase: 'on' } : {}) }),
    discard: () => action('discard', {}),
    publish: (input) =>
      action('publish', {
        yaml: input.yaml,
        message: input.message ?? '',
        expectedHead: String(input.expectedHead),
        migration: JSON.stringify(input.migration),
        dispositions: JSON.stringify(input.dispositions),
        ...(input.acceptNarrowing ? { acceptNarrowing: 'on' } : {}),
      }),
    trust: {
      setPerson: (login, attributes) => attest(`${account}/people/${encodeURIComponent(login)}`, 'PUT', { attributes }),
      register: (source, instance, attributes) => attest(`${account}/sources`, 'PUT', { source, instance, attributes }),
      unregister: (source, instance) => attest(`${account}/sources?source=${encodeURIComponent(source)}&instance=${encodeURIComponent(instance)}`, 'DELETE'),
    },
    membersHref: `/a/${encodeURIComponent(org)}/members`,
  }
}

/**
 * Where the schema editor is, kept in the page's address so a link opens the
 * same tab and selection: read once, then written as it moves, once the
 * router is up. Call from the page's script.
 */
export function usePlace(): { place: Place; onplace: (place: Place) => void } {
  const search = untrack(() => page.url.searchParams)
  const place: Place = Object.fromEntries((['tab', 'type', 'source', 'policy', 'try', 'rule'] as const).map((key) => [key, search.get(key)]))
  let routed = false
  let pending: Place | null = null
  const write = (next: Place) => {
    const url = new URL(page.url)
    for (const key of ['tab', 'type', 'source', 'policy'] as const) {
      const value = next[key]
      if (value) url.searchParams.set(key, value)
      else url.searchParams.delete(key)
    }
    url.searchParams.delete('try')
    url.searchParams.delete('rule')
    // eslint-disable-next-line svelte/no-navigation-without-resolve -- this page's own path, with the editor's place as the query
    if (url.search !== page.url.search) replaceState(`${page.url.pathname}${url.search}`, page.state)
  }
  afterNavigate(() => {
    routed = true
    if (pending) write(pending)
    pending = null
  })
  return {
    place,
    onplace: (next) => {
      if (routed) write(next)
      else pending = next
    },
  }
}
