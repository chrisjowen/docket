import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { ONTOLOGY_TEMPLATES } from '../config/defaults.js'
import { loadConfig } from '../config/loader.js'
import { bandOf, confidenceModel, explain, scoreObservation, type Subject } from '../evidence/confidence.js'
import { createDraft, discardDraft, isDraftId, listDrafts, readDraft, readVersionText, writeDraft, type LocalDraft } from '../mcp/local/drafts.js'
import { headOf, readHistory, readWorkspace, snapshotOf, snapshotProposals, writeLock, type LocalWorkspace } from '../mcp/local/files.js'
import { publishOntologyChange } from '../mcp/local/ontology.js'
import { ATTRIBUTE_TYPES, EVIDENCE_LOCATION_FIELDS, type MemoryEvidence } from '../model/index.js'
import { convertOntologyText } from '../ontology/convert.js'
import { ICON_NAMES } from '../ontology/icons.js'
import { parseOntology } from '../ontology/loader.js'
import { hashContent } from '../source/hashing.js'
import { checkDraft, DISPOSITIONS, type Disposition, type StoredDocument } from '../workspace/ontology/check.js'
import { diffOntologies } from '../workspace/ontology/diff.js'
import { MigrationInvalid, OntologyBreakingChange, OntologyInvalid, OntologyNarrowingChange, StaleDraft } from '../workspace/ontology/errors.js'
import { describeMigration, migrationSteps } from '../workspace/ontology/migrations.js'
import { exportYaml, importYaml, MAX_ONTOLOGY_BYTES } from '../workspace/ontology/yaml-io.js'
import type { Writer } from '../workspace/write/inputs.js'
import { readGraph } from './graph.js'

/*
 * The Schema page's API over a project's files: the ontology's head, its
 * drafts, the live check of a draft against every document, converting
 * legacy evidence settings, a sample observation's score, publishing, the
 * versions published and rolling back to one. The same operations, answers
 * and field names as Docket Cloud's (`@docket/api`'s `ontology.*`), at
 * `/api/ontology/...` rather than under an account and docket:
 *
 *   GET    /api/ontology[?draft=<id>]               ontology.get
 *   GET    /api/ontology/export                     ontology.export
 *   GET    /api/ontology/versions                   ontology.versions
 *   POST   /api/ontology/drafts                     ontology.drafts.create
 *   PUT    /api/ontology/drafts/<id>                ontology.drafts.update
 *   DELETE /api/ontology/drafts/<id>                ontology.drafts.delete
 *   POST   /api/ontology/drafts/<id>/publish        ontology.publish
 *   POST   /api/ontology/versions/<n>/rollback      ontology.rollback
 *   POST   /api/ontology/check                      ontology.check
 *   POST   /api/ontology/convert                    ontology.convert
 *   POST   /api/ontology/score                      ontology.score
 *
 * Drafts are files under `<root>/ontology-drafts/`, each version's text is
 * kept under `<root>/ontology-versions/`, and a publish goes through the same
 * check, migration and history as `docket_publish_ontology_change`, under the
 * project's write lock.
 */

/** What the caller may do: on one person's machine, everything; on a server, as their token says. */
export interface OntologyAccess {
  propose: boolean
  publish: boolean
  /** Confirm and reject proposals (the Proposals page). Omitted: no. */
  write?: boolean
  /** Accept a proposal regardless of its score: an owner's or admin's override. Omitted: no. */
  decide?: boolean
  /** Who drafts and publishes, as drafts, evidence and the history name them. */
  writer: { actor: string; label: string; principal?: string | undefined }
}

export class OntologyApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail: Record<string, unknown> = {}
  ) {
    super(message)
  }
}

export interface OntologyRequest {
  method: string
  /** The path below `/api/ontology`: '' for the view itself. */
  rest: string
  query: URLSearchParams
  /** The JSON body, read only for a change. */
  body: () => Promise<unknown>
}

export interface OntologyAnswer {
  status: number
  body: unknown
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const yamlOf = (value: unknown, field = 'yaml'): string => {
  if (typeof value !== 'string') throw new OntologyApiError(400, `${field} must be the ontology's text.`)
  if (Buffer.byteLength(value, 'utf8') > MAX_ONTOLOGY_BYTES) throw new OntologyApiError(413, `${field} is larger than ${MAX_ONTOLOGY_BYTES} bytes.`)
  return value
}

const messageOf = (value: unknown): string | null => (typeof value === 'string' ? value.trim().slice(0, 500) || null : null)

const dispositionsOf = (value: unknown): Record<string, Disposition> =>
  isObject(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, Disposition] => DISPOSITIONS.includes(entry[1] as Disposition))) : {}

const migrationOf = (value: unknown) => {
  const steps = migrationSteps(value ?? [])
  if (!steps) throw new OntologyApiError(400, 'The migration is not a list of steps.')
  return steps
}

const expectedHeadOf = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new OntologyApiError(400, 'expected_head is the head the change was checked against.')
  return value
}

/** Every template a draft can start from: docket's own ontologies, and a blank one. */
const TEMPLATE_NAMES: Record<string, string> = {
  sdlc: 'Software delivery (SDLC)',
  'people-org': 'People and organisation',
  crm: 'CRM',
  research: 'Research',
  'personal-knowledge': 'Personal knowledge',
  'product-catalogue': 'Product catalogue',
  blank: 'Blank'
}

const BLANK_YAML = '# A blank ontology: no resource types or relationships yet.\nversion: 1\nresourceTypes: {}\nrelationships: {}\n'

const templateText = async (id: string): Promise<string | null> => {
  if (id === 'blank') return BLANK_YAML
  const file = ONTOLOGY_TEMPLATES[id]
  return file ? readFile(file, 'utf8') : null
}

/** What the documents use, so the editor can say what a change touches. */
function usageOf(workspace: LocalWorkspace): { types: Record<string, number>; relationships: Record<string, number> } {
  const types: Record<string, number> = {}
  const relationships: Record<string, number> = {}
  for (const entry of workspace.documents) {
    const document = entry.document
    if (!document) continue
    types[document.type] = (types[document.type] ?? 0) + 1
    for (const link of document.links) relationships[link.rel] = (relationships[link.rel] ?? 0) + 1
  }
  return { types, relationships }
}

const peopleOf = (workspace: LocalWorkspace) =>
  Object.entries(workspace.people.people).map(([login, person]) => ({
    login,
    name: person.name ?? login,
    aliases: person.aliases ?? [],
    attributes: person.attributes,
    me: workspace.people.me === login
  }))

const draftSummary = (draft: LocalDraft) => ({
  id: draft.id,
  author: draft.author,
  updated_at: draft.updatedAt,
  parent_number: draft.parentNumber,
  source: draft.source,
  message: draft.message
})

/** The workspace as a check reads it, with each document's text for a migration. */
const storedOf = (workspace: LocalWorkspace): StoredDocument[] =>
  workspace.documents.flatMap((entry) => (entry.raw === undefined ? [] : [{ path: entry.path, origin: 'local' as const, raw: entry.raw }]))

/** Maps the lifecycle's refusals to answers the editor reads. */
function refusal(caught: unknown): never {
  if (caught instanceof OntologyApiError) throw caught
  if (caught instanceof StaleDraft) throw new OntologyApiError(409, `The head moved to v${caught.head}: rebase the draft and check it again.`, { code: 'stale', head: caught.head })
  if (caught instanceof OntologyBreakingChange) throw new OntologyApiError(409, caught.message, { code: 'breaking', check: caught.check })
  if (caught instanceof OntologyNarrowingChange) throw new OntologyApiError(409, caught.message, { code: 'narrowing', check: caught.check })
  if (caught instanceof OntologyInvalid) throw new OntologyApiError(400, caught.message, { code: 'invalid', diagnostics: caught.diagnostics })
  if (caught instanceof MigrationInvalid) throw new OntologyApiError(400, caught.message, { code: 'migration', problems: caught.problems })
  throw caught
}

/**
 * Answers one request to the Schema page's API over the project at `cwd`, or
 * null when `rest` names nothing here. Refuses (403) a change the caller may
 * not make; whether the request came from a page allowed to change anything
 * at all is for the server around it to decide first.
 */
export async function ontologyApi(cwd: string, request: OntologyRequest, access: OntologyAccess): Promise<OntologyAnswer | null> {
  const { method, rest } = request
  const allow = (...methods: string[]): void => {
    if (!methods.includes(method)) throw new OntologyApiError(405, `/api/ontology${rest} answers ${methods.join(' and ')}, not ${method}.`, { allow: methods.join(', ') })
  }
  const need = (what: 'propose' | 'publish'): void => {
    if (!access[what]) {
      throw new OntologyApiError(403, what === 'propose' ? 'You cannot propose changes to this schema.' : 'You cannot publish changes to this schema.')
    }
  }
  const resolved = await loadConfig(cwd)
  const read = () => readWorkspace(resolved)
  const writing = <T>(fn: (workspace: LocalWorkspace) => Promise<T>): Promise<T> => writeLock(resolved, async () => fn(await read()))
  const writer = (): Writer => ({
    workspaceId: resolved.projectRoot,
    actor: access.writer.actor,
    label: access.writer.label,
    channel: 'ui',
    requestId: `ui:${randomUUID()}`,
    ...(access.writer.principal !== undefined ? { principal: access.writer.principal } : {})
  })

  if (rest === '' || rest === '/') {
    allow('GET', 'HEAD')
    const workspace = await read()
    const head = await headOf(workspace)
    const draftId = request.query.get('draft')
    const drafts = access.propose ? await listDrafts(workspace) : []
    const draft = draftId && access.propose ? await readDraft(workspace, draftId) : null
    const graph = await readGraph(cwd)
    const records = graph.entities
      .map((entity) => ({ id: entity.id, title: entity.title, type: entity.type, confidence: entity.assessment?.confidence ?? null }))
      .sort((a, b) => a.title.localeCompare(b.title))
      .slice(0, 500)
    return {
      status: 200,
      body: {
        head: head ? { number: head.version, yaml: head.text, hash: head.revision } : null,
        drafts: drafts.map(draftSummary),
        draft: draft ? { id: draft.id, yaml: draft.yaml, parent_number: draft.parentNumber, message: draft.message, source: draft.source, author: draft.author } : null,
        usage: usageOf(workspace),
        trust: { people: peopleOf(workspace), registered: [], repositories: [], records, manage: false },
        templates: Object.keys({ ...ONTOLOGY_TEMPLATES, blank: '' }).map((id) => ({ id, name: TEMPLATE_NAMES[id] ?? id })),
        vocabulary: { icons: [...ICON_NAMES], attribute_types: [...ATTRIBUTE_TYPES], location_fields: [...EVIDENCE_LOCATION_FIELDS] },
        /** What this caller may do here: Docket Cloud's page reads it from the docket's frame. */
        can: { propose: access.propose, publish: access.publish },
        /** Where the ontology file is, relative to the project. */
        file: resolved.ontologyPath.startsWith(resolved.projectRoot) ? resolved.ontologyPath.slice(resolved.projectRoot.length + 1) : resolved.ontologyPath
      }
    }
  }

  if (rest === '/export') {
    allow('GET', 'HEAD')
    const workspace = await read()
    const head = await headOf(workspace)
    const asked = request.query.get('v')
    const number = asked === null ? (head?.version ?? 0) : Number(asked)
    if (!Number.isInteger(number) || number < 1) throw new OntologyApiError(asked === null ? 404 : 400, asked === null ? 'Nothing is published yet.' : 'v is a version number.')
    const yaml = await versionText(workspace, number)
    if (yaml === null) throw new OntologyApiError(404, `The text of v${number} is not kept here: restore it from git's history of the ontology file.`)
    const project = resolved.projectRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? 'docket'
    return { status: 200, body: { number, filename: 'entities.yaml', yaml: exportYaml({ org: 'local', workspace: project, number, hash: hashContent(yaml), yaml }) } }
  }

  if (rest === '/versions') {
    allow('GET', 'HEAD')
    return { status: 200, body: { versions: await versionsOf(await read()) } }
  }

  if (rest === '/check') {
    allow('POST')
    need('propose')
    const body = await request.body()
    if (!isObject(body)) throw new OntologyApiError(400, 'Send a JSON object: { "yaml": "..." }.')
    const yaml = yamlOf(body.yaml)
    const migration = migrationOf(body.migration)
    const workspace = await read()
    const head = await headOf(workspace)
    try {
      const check = checkDraft(snapshotOf(workspace, head, await snapshotProposals(workspace)), migration.length ? storedOf(workspace) : [], yaml, {
        migration,
        login: access.writer.label
      })
      return { status: 200, body: { ok: true, check } }
    } catch (caught) {
      if (caught instanceof OntologyInvalid) return { status: 200, body: { ok: false, invalid: caught.diagnostics } }
      if (caught instanceof MigrationInvalid) return { status: 200, body: { ok: false, migration: caught.problems } }
      throw caught
    }
  }

  if (rest === '/convert') {
    allow('POST')
    need('propose')
    const body = await request.body()
    if (!isObject(body)) throw new OntologyApiError(400, 'Send a JSON object: { "yaml": "..." }.')
    try {
      return { status: 200, body: { ok: true, ...convertOntologyText(yamlOf(body.yaml)) } }
    } catch (caught) {
      return { status: 200, body: { ok: false, problem: caught instanceof Error ? caught.message : String(caught) } }
    }
  }

  if (rest === '/score') {
    allow('POST')
    need('propose')
    const body = await request.body()
    if (!isObject(body)) throw new OntologyApiError(400, 'Send a JSON object: { "yaml": "...", "source": "..." }.')
    return { status: 200, body: await previewScore(cwd, await read(), body) }
  }

  if (rest === '/drafts') {
    allow('POST')
    need('propose')
    const body = await request.body()
    const input = isObject(body) ? body : {}
    const imported = typeof input.yaml === 'string' ? input.yaml : null
    const from = typeof input.from === 'string' ? input.from : 'head'
    if (imported !== null && !imported.trim()) throw new OntologyApiError(400, 'Choose an entities.yaml file, or paste one.')
    const id = await writing(async (workspace) => {
      const head = await headOf(workspace)
      const parentNumber = head?.version ?? 0
      const author = access.writer.label
      if (imported !== null) {
        let yaml: string
        try {
          yaml = importYaml(yamlOf(imported)).yaml
        } catch (caught) {
          refusal(caught)
        }
        return createDraft(workspace, { yaml, source: 'import', author, message: 'Imported', parentNumber })
      }
      const old = /^v(\d+)$/.exec(from)
      if (old) {
        const number = Number(old[1])
        const text = await versionText(workspace, number)
        if (text === null) throw new OntologyApiError(404, `The text of v${number} is not kept here: restore it from git's history of the ontology file.`)
        return createDraft(workspace, { yaml: text, source: `rollback:v${number}`, author, message: `Back to v${number}`, parentNumber })
      }
      const templateId = from.startsWith('template:') ? from.slice('template:'.length) : null
      if (templateId !== null) {
        const text = await templateText(templateId)
        if (text === null) throw new OntologyApiError(404, `No template ${templateId}.`)
        return createDraft(workspace, { yaml: text, source: from, author, message: null, parentNumber })
      }
      if (from !== 'head') throw new OntologyApiError(400, 'from is head, template:<id> or v<n>.')
      const text = head?.text ?? BLANK_YAML
      return createDraft(workspace, { yaml: text, source: 'editor', author, message: null, parentNumber })
    })
    return { status: 201, body: { id } }
  }

  const draftRoute = /^\/drafts\/([^/]+)(\/publish)?$/.exec(rest)
  if (draftRoute) {
    const id = decodeURIComponent(draftRoute[1] as string)
    if (!isDraftId(id)) throw new OntologyApiError(404, `No draft ${id}.`)
    if (draftRoute[2]) {
      allow('POST')
      need('publish')
      const body = await request.body()
      if (!isObject(body)) throw new OntologyApiError(400, 'Send a JSON object: { "expected_head": <n> }.')
      const expectedHead = expectedHeadOf(body.expected_head)
      const migration = migrationOf(body.migration)
      const text = typeof body.yaml === 'string' && body.yaml ? yamlOf(body.yaml) : null
      if (text !== null) need('propose')
      const message = messageOf(body.message)
      try {
        const published = await writing(async (workspace) => {
          const draft = await readDraft(workspace, id)
          if (!draft) throw new OntologyApiError(404, `No draft ${id}: it was published or discarded.`)
          const yaml = text ?? draft.yaml
          const done = await publishOntologyChange(
            workspace,
            writer(),
            {
              yaml,
              ...((message ?? draft.message) ? { message: (message ?? draft.message) as string } : {}),
              expectedHead,
              migration,
              acceptNarrowing: body.accept_narrowing === true,
              dispositions: dispositionsOf(body.dispositions)
            },
            { source: draft.source }
          )
          await discardDraft(workspace, id)
          return done
        })
        return { status: 200, body: { number: published.version } }
      } catch (caught) {
        refusal(caught)
      }
    }
    allow('PUT', 'DELETE')
    need('propose')
    if (method === 'DELETE') {
      await writing(async (workspace) => {
        if (!(await readDraft(workspace, id))) throw new OntologyApiError(404, `No draft ${id}.`)
        await discardDraft(workspace, id)
      })
      return { status: 204, body: null }
    }
    const body = await request.body()
    if (!isObject(body)) throw new OntologyApiError(400, 'Send a JSON object: { "yaml": "...", "message": "..." }.')
    const yaml = yamlOf(body.yaml)
    await writing(async (workspace) => {
      const draft = await readDraft(workspace, id)
      if (!draft) throw new OntologyApiError(404, `No draft ${id}: it was published or discarded.`)
      const parentNumber = body.rebase === true ? ((await headOf(workspace))?.version ?? 0) : draft.parentNumber
      await writeDraft(workspace, { ...draft, yaml, message: 'message' in body ? messageOf(body.message) : draft.message, parentNumber })
    })
    return { status: 200, body: { id } }
  }

  const rollback = /^\/versions\/(\d+)\/rollback$/.exec(rest)
  if (rollback) {
    allow('POST')
    need('publish')
    const to = Number(rollback[1])
    const body = await request.body()
    if (!isObject(body)) throw new OntologyApiError(400, 'Send a JSON object: { "expected_head": <n> }.')
    const expectedHead = expectedHeadOf(body.expected_head)
    try {
      const published = await writing(async (workspace) => {
        const text = await versionText(workspace, to)
        if (text === null) throw new OntologyApiError(404, `The text of v${to} is not kept here: restore it from git's history of the ontology file.`)
        return publishOntologyChange(workspace, writer(), { yaml: text, message: `Rolled back to v${to}`, expectedHead }, { source: `rollback:v${to}` })
      })
      return { status: 200, body: { number: published.version } }
    } catch (caught) {
      refusal(caught)
    }
  }

  return null
}

/** The text version `number` was published with: kept beside the history, or the file itself when it is that version. */
async function versionText(workspace: LocalWorkspace, number: number): Promise<string | null> {
  const kept = await readVersionText(workspace, number)
  if (kept !== null) return kept
  const head = await headOf(workspace)
  return head && head.version === number ? head.text : null
}

/**
 * Every published version, newest first, each with its structural diff from
 * the one before: the history's, and the file itself when it was changed by
 * hand since (or never published here), as the version after the last.
 */
async function versionsOf(workspace: LocalWorkspace) {
  const history = await readHistory(workspace)
  const head = await headOf(workspace)
  type Entry = { number: number; message: string | null; source: string; publishedBy: string; publishedAt: string | null; classification: string; migration: string[]; dispositions: string[]; yaml: string | null }
  const recorded = new Map<number, Entry>(
    history.map((version) => [
      version.version,
      {
        number: version.version,
        message: version.message,
        source: version.source ?? 'editor',
        publishedBy: version.publishedBy,
        publishedAt: version.publishedAt,
        classification: version.classification,
        migration: (version.migration ?? []).map(describeMigration),
        dispositions: (version.dispositions ?? []).map((d) => `${d.resourceId}: ${d.disposition.replace(/-/g, ' ')}`),
        yaml: null
      }
    ])
  )
  const first = history[0]?.version ?? head?.version ?? 1
  const last = Math.max(history.at(-1)?.version ?? 0, head?.version ?? 0)
  const entries: Entry[] = []
  for (let number = 1; number <= last; number++) {
    const known = recorded.get(number)
    if (known) {
      entries.push(known)
    } else if (head && head.version === number) {
      entries.push({
        number,
        message: number === 1 ? 'The ontology file as the project has it' : 'The ontology file, changed by hand since the last publish',
        source: 'file',
        publishedBy: 'the ontology file',
        publishedAt: new Date(head.publishedAt).toISOString(),
        classification: 'safe',
        migration: [],
        dispositions: [],
        yaml: head.text
      })
    } else {
      entries.push({
        number,
        // The versions before the first one recorded here, or the file changed by hand between two publishes.
        message: number < first ? 'Before docket recorded publishes' : 'The ontology file, changed by hand between publishes',
        source: 'file',
        publishedBy: 'the ontology file',
        publishedAt: null,
        classification: 'safe',
        migration: [],
        dispositions: [],
        yaml: null
      })
    }
  }
  for (const entry of entries) entry.yaml ??= await versionText(workspace, entry.number)
  const parsed = entries.map((entry) => (entry.yaml === null ? null : parseOntology(entry.yaml, 'ontology').ontology))
  return entries
    .map((entry, i) => {
      const after = parsed[i] ?? null
      const before = i > 0 ? (parsed[i - 1] ?? null) : null
      const diffable = after !== null && (i === 0 || before !== null)
      return {
        number: entry.number,
        message: entry.message,
        source: entry.source,
        published_by: entry.publishedBy,
        published_at: entry.publishedAt,
        hash: entry.yaml === null ? '' : hashContent(entry.yaml),
        classification: entry.classification,
        affected: 0,
        migration: entry.migration,
        dispositions: entry.dispositions,
        // A version whose text or predecessor's is not kept here has no diff to show.
        changes: after !== null && diffable ? diffOntologies(before, after) : [],
        /** Whether `changes` is its diff: false when its text or its predecessor's is not kept. */
        diffable,
        yaml: entry.yaml ?? '',
        /** Whether its text is kept, so it can be rolled back to. */
        kept: entry.yaml !== null
      }
    })
    .reverse()
}

/** A short string from the body, trimmed and capped; undefined when absent or empty. */
const field = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed.slice(0, max)
}

/** The string values of a small map in the body, such as a sample's claims or its locator. */
const fieldMap = (value: unknown): Record<string, string> => {
  const out: Record<string, string> = {}
  if (!isObject(value)) return out
  for (const [key, item] of Object.entries(value).slice(0, 20)) {
    const text = field(item, 500)
    if (text !== undefined) out[key.slice(0, 64)] = text
  }
  return out
}

/** A claim as typed: true and false, and numbers, read as what they say. */
const typed = (text: string): string | number | boolean => {
  if (text === 'true') return true
  if (text === 'false') return false
  return /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : text
}

/**
 * The Policies tab's "what would this evidence score?": docket's own scoring
 * of one sample observation by the text's policies, over the project's people
 * directory, and - when the sample names a record - its confidence before and
 * after the sample joined its evidence. Writes nothing.
 */
async function previewScore(cwd: string, workspace: LocalWorkspace, body: Record<string, unknown>) {
  const source = field(body.source, 64)
  if (source === undefined) throw new OntologyApiError(400, 'source names the kind of source the sample comes from.')
  const parsed = parseOntology(yamlOf(body.yaml), 'ontology').ontology
  if (!parsed) return { ok: false, problem: 'The draft is not a valid ontology yet.' }
  const model = confidenceModel(parsed, { people: workspace.people })

  const about = field(body.about, 100)
  const subject: Subject = about !== undefined && about in parsed.relationships ? { kind: 'relationship', rel: about } : { kind: 'resource', type: about ?? '' }
  const instance = field(body.instance, 500)
  const claims = Object.entries(fieldMap(body.claims))
  const locator = fieldMap(body.locator)
  const sample: MemoryEvidence = { source }
  if (instance !== undefined) {
    sample.sourceRef = instance
    // Evidence from a person names who gave it.
    if (model.sources[source]?.kind === 'identity') sample.principal = instance
  }
  if (claims.length > 0) sample.attributes = Object.fromEntries(claims.map(([key, text]) => [key, typed(text)]))
  if (Object.keys(locator).length > 0) sample.locator = locator

  const scored = scoreObservation(model, subject, sample)
  const unclamped = scored.adjustments.reduce((total, each) => total + (each.adjust ?? 0), scored.base?.score ?? model.fallback)

  let record: { id: string; title: string; before: number; after: number; sameInstance: boolean } | null = null
  const recordId = field(body.record, 200)
  const entity = recordId === undefined ? undefined : (await readGraph(cwd)).entities.find((each) => each.id === recordId)
  if (entity) {
    const of: Subject = { kind: 'resource', type: entity.type }
    const evidence = entity.evidence as unknown as MemoryEvidence[]
    const before = explain(model, of, evidence)
    const instanceOfSample = scoreObservation(model, of, sample).source.instance
    record = {
      id: entity.id,
      title: entity.title,
      before: before.confidence,
      after: explain(model, of, [...evidence, sample]).confidence,
      sameInstance: before.observations.some((each) => each.source.instance === instanceOfSample)
    }
  }
  return {
    ok: true,
    score: scored.score,
    band: bandOf(model, scored.score),
    clamped: Math.round(unclamped * 100) / 100 !== scored.score,
    fallback: model.fallback,
    cap: model.cap,
    source: scored.source,
    base: scored.base ?? null,
    beaten: scored.beaten,
    adjustments: scored.adjustments,
    record
  }
}
