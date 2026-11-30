import type { DocketApi } from './api.js'
import type { Outcome, SchemaClient } from './schema/client'

/*
 * The Schema page's calls as docket open and docket serve answer them, at
 * `/api/ontology` (packages/docket/src/open/ontology.ts): Docket Cloud's
 * operations and field names, over the project's files. A change carries
 * docket open's session token, which it hands only to its own page (and the
 * pages `--allow-origin` named); docket serve refuses that token's request and
 * takes its signed-in cookie instead.
 */

/** The Schema page's view of the ontology (`GET /api/ontology`). */
export interface OntologyView {
  head: { number: number; yaml: string; hash: string } | null
  drafts: { id: string; author: string; updated_at: string; parent_number: number; source: string; message: string | null }[]
  draft: { id: string; yaml: string; parent_number: number; message: string | null; source: string; author: string } | null
  usage: { types: Record<string, number>; relationships: Record<string, number> }
  trust: {
    people: { login: string; name?: string; attributes: Record<string, unknown> }[]
    registered: { source: string; instance: string; attributes: Record<string, unknown> }[]
    repositories: { name: string }[]
    records: { id: string; title: string; type: string; confidence: number }[]
    manage: boolean
  }
  templates: { id: string; name: string }[]
  vocabulary: { icons: string[]; attribute_types: string[]; location_fields: string[] }
  can: { propose: boolean; publish: boolean }
  file: string
}

/** One published version (`GET /api/ontology/versions`), newest first. */
export interface OntologyVersion {
  number: number
  message: string | null
  source: string
  published_by: string
  published_at: string | null
  hash: string
  classification: string
  affected: number
  migration: string[]
  dispositions: string[]
  changes: { op: string; text: string }[]
  /** False when `changes` is empty only because its text or its predecessor's is not kept. */
  diffable?: boolean
  yaml: string
  kept: boolean
}

export class OntologyRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown>
  ) {
    super(message)
  }
}

const readJson = async (response: Response): Promise<Record<string, unknown>> => {
  if (response.status === 204) return {}
  try {
    return (await response.json()) as Record<string, unknown>
  } catch {
    return {}
  }
}

/**
 * The page's session token, as docket open hands it to its own page (and the
 * pages `--allow-origin` named); nothing on a server that refuses it, such as
 * docket serve, which takes its signed-in cookie instead. Asked each time, so
 * a docket open restarted since the page loaded still accepts the change.
 */
export const sessionHeaders = async (api: DocketApi): Promise<Record<string, string>> => {
  try {
    const response = await api.fetch('/api/session')
    if (!response.ok) return {}
    const { token } = (await response.json()) as { token?: string }
    return token ? { 'x-docket-session': token } : {}
  } catch {
    return {}
  }
}

/** A call to one of the pages' APIs under `base` (`/api/ontology`, `/api/proposals`): a change carries the session token. */
export const pageSender =
  (api: DocketApi, base: string) =>
  async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const headers: Record<string, string> = { ...(method === 'GET' ? {} : await sessionHeaders(api)), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }
    const response = await api.fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const answer = await readJson(response)
    if (!response.ok) throw new OntologyRequestError(response.status, typeof answer.error === 'string' ? answer.error : `The request failed (${response.status}).`, answer)
    return answer as T
  }

/** The ontology API on `api`: reads, and changes carrying the page's session token when the server hands one out. */
export function ontologyApi(api: DocketApi) {
  const send = pageSender(api, '/api/ontology')
  return {
    view: (draft: string | null) => send<OntologyView>('GET', draft ? `?draft=${encodeURIComponent(draft)}` : ''),
    versions: () => send<{ versions: OntologyVersion[] }>('GET', '/versions'),
    exported: (version?: number) => send<{ number: number; filename: string; yaml: string }>('GET', `/export${version ? `?v=${version}` : ''}`),
    createDraft: (body: { from?: string; yaml?: string }) => send<{ id: string }>('POST', '/drafts', body),
    updateDraft: (id: string, body: { yaml: string; message: string | null; rebase?: boolean }) => send<{ id: string }>('PUT', `/drafts/${encodeURIComponent(id)}`, body),
    deleteDraft: (id: string) => send<Record<string, never>>('DELETE', `/drafts/${encodeURIComponent(id)}`),
    publish: (id: string, body: Record<string, unknown>) => send<{ number: number }>('POST', `/drafts/${encodeURIComponent(id)}/publish`, body),
    rollback: (number: number, expectedHead: number) => send<{ number: number }>('POST', `/versions/${number}/rollback`, { expected_head: expectedHead }),
    check: (body: Record<string, unknown>) => send<Record<string, unknown>>('POST', '/check', body),
    convert: (yaml: string) => send<{ ok: boolean; yaml?: string; problem?: string }>('POST', '/convert', { yaml }),
    score: (body: Record<string, unknown>) => send<Record<string, unknown> & { ok: boolean }>('POST', '/score', body)
  }
}

export type OntologyApi = ReturnType<typeof ontologyApi>

/** A refused change as the editor shows it: the server's words, and the diagnostics when the text is not an ontology. */
export const refusal = (cause: unknown): Outcome => {
  if (!(cause instanceof OntologyRequestError)) return { ok: false, problem: cause instanceof Error ? cause.message : 'That could not be done. Try again.' }
  const diagnostics = Array.isArray(cause.body.diagnostics) ? (cause.body.diagnostics as { message?: string }[]).map((d) => d.message ?? String(d)) : undefined
  return { ok: false, problem: cause.message, ...(diagnostics ? { diagnostics } : {}) }
}

/** The schema editor's client for one draft, over the ontology API; `after` says what the page does once a change lands. */
export function schemaClient(
  ontology: OntologyApi,
  draft: string,
  after: { saved(rebased: boolean): Promise<void>; discarded(): Promise<void>; published(number: number): Promise<void> }
): SchemaClient {
  const attempt = async (change: () => Promise<void>): Promise<Outcome> => {
    try {
      await change()
      return { ok: true }
    } catch (cause) {
      return refusal(cause)
    }
  }
  return {
    async check(yaml, migration) {
      return (await ontology.check({ yaml, migration })) as Awaited<ReturnType<SchemaClient['check']>>
    },
    convert: (yaml) => ontology.convert(yaml),
    score: (body) => ontology.score(body),
    save: async ({ yaml, message, rebase }) => {
      const outcome = await attempt(async () => {
        await ontology.updateDraft(draft, { yaml, message, rebase })
        await after.saved(rebase)
      })
      return outcome.ok ? { ok: true, message: rebase ? 'Draft rebased onto the head. Check it again before you publish.' : 'Draft saved.' } : outcome
    },
    discard: () =>
      attempt(async () => {
        await ontology.deleteDraft(draft)
        await after.discarded()
      }),
    publish: (input) =>
      attempt(async () => {
        const { number } = await ontology.publish(draft, {
          expected_head: input.expectedHead,
          yaml: input.yaml,
          message: input.message,
          migration: input.migration,
          accept_narrowing: input.acceptNarrowing,
          dispositions: input.dispositions
        })
        await after.published(number)
      }),
    trust: null,
    membersHref: null
  }
}
