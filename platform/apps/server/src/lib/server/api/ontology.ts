// SPDX-License-Identifier: AGPL-3.0-only
import { convertOntologyText } from '@chrisjowen/docket'
import { audit } from '@docket/platform-audit'
import {
  ATTRIBUTE_TYPES,
  EVIDENCE_LOCATION_FIELDS,
  ICON_NAMES,
  attestationsChanged,
  connectedRepositories,
  parseOntology,
  postgresSource,
  readCanonical,
  readWorkspace,
  registerSource,
  setMemberAttributes,
  TrustError,
  unregisterSource,
  type StoreContext,
} from '@docket/platform-canonical-store'
import {
  DISPOSITIONS,
  MigrationInvalid,
  OntologyBreakingChange,
  OntologyInvalid,
  OntologyNarrowingChange,
  StaleDraft,
  TEMPLATES,
  VersionNotFound,
  checkDraft,
  createDraft,
  describeMigration,
  diffOntologies,
  discardDraft,
  exportYaml,
  headOf,
  isTemplateId,
  listDrafts,
  listPublished,
  migrationSteps,
  publish,
  rollback,
  template,
  updateDraft,
  versionById,
  versionByNumber,
  type Disposition,
} from '@docket/platform-ontology-service'
import { ACCOUNT } from '@docket/platform-tenancy'

import { scoreSample } from '../sample-score'
import { directory, memberByLogin, registered, registry } from '../trust'
import { actorNames } from '../workspace'
import { ApiFailure } from './caller'
import { account, auditFields, inDocket, refuse, runtime, type ApiCall, type Handler } from './context'

/**
 * A docket's schema (`@docket/api`'s ontology.ts): the Schema tab's reads,
 * drafts, dry runs, publishes and history, with the checks the tab made; and
 * what the account attests about evidence sources, which the tab's Sources
 * pane changes.
 */

/** Who an ontology change is recorded under: the audit actor, and the login its evidence names. */
const publisherOf = (call: ApiCall) => ({ actor: call.caller.actor, login: call.caller.user.login })

/** The ontology service's refusals, as the API words them. */
function ontologyFailure(caught: unknown, rollbackTo?: number): never {
  if (caught instanceof OntologyInvalid) {
    throw new ApiFailure(
      'invalid_request',
      'That is not a valid docket ontology.',
      caught.diagnostics.map((d) => ({ path: 'body.yaml', message: d.message, code: d.code })),
    )
  }
  if (caught instanceof StaleDraft) throw new ApiFailure('conflict', `${caught.message}. ${rollbackTo ? 'Reload and try again.' : 'Rebase the draft and check it again.'}`)
  if (caught instanceof OntologyBreakingChange || caught instanceof OntologyNarrowingChange) {
    const message = rollbackTo
      ? `Rolling back to v${rollbackTo} would give ${caught.check.affected.length} resource(s) new diagnostics. Open it as a draft to see them and add a migration.`
      : caught.message
    throw new ApiFailure('invalid_request', message, [{ path: 'body', message, code: caught.check.classification }])
  }
  if (caught instanceof MigrationInvalid) throw new ApiFailure('invalid_request', caught.message)
  if (caught instanceof VersionNotFound) throw new ApiFailure('not_found', caught.message)
  throw caught
}

/** A change to what the account attests, audited in its log; every docket is scored again. */
async function attest<T>(call: ApiCall, change: (ctx: StoreContext) => Promise<{ value: T; target: string[]; args?: unknown }>): Promise<T> {
  const acct = await account(call)
  if (!acct.can('settings')) refuse('Only someone who changes the account’s settings can change what it attests.')
  const { keyring, router } = runtime()
  const keys = await keyring.forOrg(acct.org.id)
  try {
    const value = await router.withTenant(acct.org.id, async (tx) => {
      const ctx = { tx, keys }
      const done = await change(ctx)
      const promoted = await attestationsChanged(ctx)
      call.audit.target = done.target
      call.audit.args = { ...(done.args as object | undefined), ...(promoted.length ? { accepted: promoted.map((each) => each.id) } : {}) }
      await audit(tx, auditFields(call, 'ok'))
      return done.value
    })
    call.audit.written = true
    return value
  } catch (caught) {
    if (caught instanceof TrustError) throw new ApiFailure(caught.code === 'not-found' ? 'not_found' : 'invalid_request', caught.message)
    throw caught
  }
}

function dispositionsOf(value: unknown): Record<string, Disposition> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, Disposition] => DISPOSITIONS.includes(entry[1] as Disposition)))
}

export const ONTOLOGY_HANDLERS: Record<string, Handler> = {
  'ontology.get': async (call) => {
    const draftId = typeof call.query.draft === 'string' ? call.query.draft : null
    const read = await inDocket(call, async ({ acct, access, workspace, ctx }) => {
      const propose = access.can('propose')
      const head = await headOf(ctx.tx, workspace.id)
      const drafts = propose ? await listDrafts(ctx.tx, workspace.id) : []
      const draft = draftId && propose ? await versionById(ctx.tx, workspace.id, draftId) : null
      // What the documents use, so the editor can say what a change touches.
      const { documents } = await readCanonical(postgresSource(ctx, workspace.id))
      const types: Record<string, number> = {}
      const relationships: Record<string, number> = {}
      for (const document of documents) {
        types[document.type] = (types[document.type] ?? 0) + 1
        for (const link of document.links) relationships[link.rel] = (relationships[link.rel] ?? 0) + 1
      }
      // The records a sample observation can be added to, in the preview.
      const records = (await readWorkspace(ctx, workspace.id)).entities
        .map((entity) => ({ id: entity.id, title: entity.title, type: entity.type, confidence: entity.confidence }))
        .sort((a, b) => a.title.localeCompare(b.title))
        .slice(0, 500)
      return {
        acct,
        head,
        drafts,
        draft: draft?.status === 'draft' ? draft : null,
        usage: { types, relationships },
        trust: { people: await directory(acct, ctx), registered: await registry(ctx, null), repositories: await connectedRepositories(ctx), records },
      }
    })
    const name = await actorNames(read.acct)
    return {
      body: {
        head: read.head ? { number: read.head.number ?? 0, yaml: read.head.yaml, hash: read.head.yamlHash } : null,
        drafts: read.drafts.map((draft) => ({
          id: draft.id,
          author: name(draft.author),
          updated_at: draft.updatedAt.toISOString(),
          parent_number: draft.parentNumber,
          source: draft.source,
          message: draft.message,
        })),
        draft: read.draft
          ? { id: read.draft.id, yaml: read.draft.yaml, parent_number: read.draft.parentNumber ?? 0, message: read.draft.message, source: read.draft.source, author: name(read.draft.author) }
          : null,
        usage: read.usage,
        trust: { ...read.trust, manage: read.acct.capsAt(ACCOUNT).has('settings') },
        templates: TEMPLATES.map(({ id, name }) => ({ id, name })),
        vocabulary: { icons: [...ICON_NAMES], attribute_types: [...ATTRIBUTE_TYPES], location_fields: [...EVIDENCE_LOCATION_FIELDS] },
      },
    }
  },

  'ontology.export': async (call) => {
    const v = typeof call.query.v === 'number' ? call.query.v : null
    const body = await inDocket(call, async ({ acct, workspace, ctx }) => {
      const version = v ? await versionByNumber(ctx.tx, workspace.id, v) : await headOf(ctx.tx, workspace.id)
      if (!version?.number) throw new ApiFailure('not_found', v ? `No version ${v}.` : 'Nothing is published yet.')
      const text = exportYaml({ org: acct.org.slug, workspace: workspace.slug, number: version.number, hash: version.yamlHash, yaml: version.yaml })
      return { number: version.number, filename: 'entities.yaml', yaml: text }
    })
    return { body }
  },

  'ontology.versions': async (call) => {
    const read = await inDocket(call, async ({ acct, workspace, ctx }) => ({ acct, versions: await listPublished(ctx.tx, workspace.id) }))
    const name = await actorNames(read.acct)
    const oldestFirst = [...read.versions].reverse()
    const parsed = oldestFirst.map((version) => parseOntology(version.yaml).ontology)
    return {
      body: {
        versions: oldestFirst
          .map((version, i) => ({
            number: version.number ?? 0,
            message: version.message,
            source: version.source,
            published_by: name(version.publishedBy),
            published_at: version.publishedAt?.toISOString() ?? null,
            hash: version.yamlHash,
            classification: version.checkResult?.classification ?? 'safe',
            affected: version.checkResult?.affected.length ?? 0,
            migration: (version.migration ?? []).map(describeMigration),
            dispositions: (version.dispositions ?? []).map((d) => `${d.resourceId}: ${d.disposition.replace(/-/g, ' ')}`),
            changes: parsed[i] ? diffOntologies(i > 0 ? (parsed[i - 1] ?? null) : null, parsed[i]) : [],
            yaml: version.yaml,
          }))
          .reverse(),
      },
    }
  },

  'ontology.drafts.create': async (call) => {
    const imported = typeof call.body.yaml === 'string' ? call.body.yaml : null
    const from = typeof call.body.from === 'string' ? call.body.from : 'head'
    if (imported !== null && !imported.trim()) throw new ApiFailure('invalid_request', 'Choose an entities.yaml file, or paste one.')
    const publisher = publisherOf(call)
    try {
      const draft = await inDocket(
        call,
        async ({ workspace, ctx }) => {
          if (imported !== null) return createDraft(ctx.tx, workspace.id, { yaml: imported, source: 'import', author: publisher.actor, message: 'Imported' })
          const old = /^v(\d+)$/.exec(from)
          if (old) {
            const version = await versionByNumber(ctx.tx, workspace.id, Number(old[1]))
            if (!version) throw new ApiFailure('not_found', `No version ${old[1]}.`)
            return createDraft(ctx.tx, workspace.id, { yaml: version.yaml, source: `rollback:v${old[1]}`, author: publisher.actor, message: `Back to v${old[1]}` })
          }
          const head = await headOf(ctx.tx, workspace.id)
          const id = from.startsWith('template:') ? from.slice('template:'.length) : null
          const yaml = id && isTemplateId(id) ? template(id).yaml : (head?.yaml ?? template('blank').yaml)
          const created = await createDraft(ctx.tx, workspace.id, { yaml, source: id ? from : 'editor', author: publisher.actor })
          call.audit.args = { from }
          return created
        },
        { cap: 'propose', change: true, denied: 'You cannot propose changes to this schema.' },
      )
      call.audit.target = [`ontology-draft:${draft.id}`]
      return { status: 201, body: { id: draft.id } }
    } catch (caught) {
      ontologyFailure(caught)
    }
  },

  'ontology.drafts.update': async (call) => {
    const id = call.params.id ?? ''
    call.audit.target = [`ontology-draft:${id}`]
    try {
      await inDocket(
        call,
        async ({ workspace, ctx }) =>
          updateDraft(ctx.tx, workspace.id, id, {
            yaml: String(call.body.yaml),
            message: typeof call.body.message === 'string' ? call.body.message.trim() || null : null,
            rebase: call.body.rebase === true,
          }),
        { cap: 'propose', change: true, denied: 'You cannot propose changes to this schema.' },
      )
    } catch (caught) {
      ontologyFailure(caught)
    }
    return { body: { id } }
  },

  'ontology.drafts.delete': async (call) => {
    const id = call.params.id ?? ''
    call.audit.target = [`ontology-draft:${id}`]
    try {
      await inDocket(call, async ({ workspace, ctx }) => discardDraft(ctx.tx, workspace.id, id), { cap: 'propose', change: true, denied: 'You cannot propose changes to this schema.' })
    } catch (caught) {
      ontologyFailure(caught)
    }
    return { status: 204, body: null }
  },

  'ontology.publish': async (call) => {
    const id = call.params.id ?? ''
    const migration = migrationSteps(call.body.migration ?? [])
    if (!migration) throw new ApiFailure('invalid_request', 'The migration is not a list.')
    const message = typeof call.body.message === 'string' ? call.body.message.trim() || null : null
    const publisher = publisherOf(call)
    try {
      const published = await inDocket(
        call,
        async ({ access, workspace, ctx }) => {
          if (typeof call.body.yaml === 'string' && call.body.yaml) {
            if (!access.can('propose')) refuse('You cannot propose changes to this schema.')
            await updateDraft(ctx.tx, workspace.id, id, { yaml: call.body.yaml, message })
          }
          const done = await publish(ctx, workspace.id, id, {
            expectedHead: Number(call.body.expected_head),
            migration,
            acceptNarrowing: call.body.accept_narrowing === true,
            dispositions: dispositionsOf(call.body.dispositions),
            publisher,
            message,
            requestId: call.meta.requestId,
          })
          call.audit.target = [`ontology:v${done.number}`, ...done.rewritten.map((document) => document.resourceId)]
          call.audit.args = { classification: done.checkResult?.classification, migration, dispositions: done.dispositions }
          return done
        },
        { cap: 'publish', change: true, denied: 'You cannot publish changes to this schema.' },
      )
      return { body: { number: published.number ?? 0 } }
    } catch (caught) {
      ontologyFailure(caught)
    }
  },

  'ontology.rollback': async (call) => {
    const to = Number(call.params.number)
    try {
      const published = await inDocket(
        call,
        async ({ workspace, ctx }) => {
          const done = await rollback(ctx, workspace.id, to, { expectedHead: Number(call.body.expected_head), publisher: publisherOf(call), requestId: call.meta.requestId })
          call.audit.target = [`ontology:v${done.number}`, `ontology:v${to}`]
          return done
        },
        { cap: 'publish', change: true, denied: 'You cannot publish changes to this schema.' },
      )
      return { body: { number: published.number ?? 0 } }
    } catch (caught) {
      ontologyFailure(caught, to)
    }
  },

  'ontology.check': async (call) => {
    const migration = migrationSteps(call.body.migration ?? [])
    if (!migration) throw new ApiFailure('invalid_request', 'The migration is not a list.')
    const body = await inDocket(
      call,
      async ({ workspace, ctx }) => {
        try {
          return { ok: true, check: await checkDraft(ctx, workspace.id, String(call.body.yaml), { migration, login: call.caller.user.login }) }
        } catch (caught) {
          if (caught instanceof OntologyInvalid) return { ok: false, invalid: caught.diagnostics }
          if (caught instanceof MigrationInvalid) return { ok: false, migration: caught.problems }
          throw caught
        }
      },
      { cap: 'propose', denied: 'You cannot propose changes to this schema.' },
    )
    return { body }
  },

  'ontology.convert': async (call) => {
    await inDocket(call, async () => null, { cap: 'propose', denied: 'You cannot propose changes to this schema.' })
    try {
      return { body: { ok: true, ...convertOntologyText(String(call.body.yaml)) } }
    } catch (caught) {
      return { body: { ok: false, problem: caught instanceof Error ? caught.message : 'The draft is not an ontology.' } }
    }
  },

  'ontology.score': async (call) => {
    const body = await inDocket(call, async ({ workspace, ctx }) => scoreSample(ctx, workspace.id, call.body, String(call.body.yaml), String(call.body.source)), {
      cap: 'propose',
      denied: 'You cannot propose changes to this schema.',
    })
    return { body }
  },

  'trust.people.update': async (call) => {
    const acct = await account(call)
    const member = await memberByLogin(acct, call.params.login ?? '')
    const attributes = (call.body.attributes ?? {}) as Record<string, unknown>
    const person = await attest(call, async (ctx) => ({
      value: await setMemberAttributes(ctx, { userId: member.id, login: member.login, name: member.name, attributes, actor: call.caller.actor }),
      target: [`user:${member.id}`],
      args: { attributes },
    }))
    return { body: { login: member.login, attributes: person?.attributes ?? {}, updated_at: person?.updatedAt.toISOString() ?? null } }
  },

  'trust.sources.register': async (call) => {
    const source = String(call.body.source)
    const instance = String(call.body.instance)
    const attributes = (call.body.attributes ?? {}) as Record<string, unknown>
    const entry = await attest(call, async (ctx) => ({
      value: await registerSource(ctx, { source, instance, attributes, actor: call.caller.actor }),
      target: [`source:${source}:${instance}`.slice(0, 200)],
      args: { attributes },
    }))
    const shown = registered(entry)
    return { body: { source: shown.source, instance: shown.instance, attributes: shown.attributes, updated_by: shown.updatedBy, updated_at: shown.updatedAt } }
  },

  'trust.sources.unregister': async (call) => {
    const source = String(call.query.source)
    const instance = String(call.query.instance)
    await attest(call, async (ctx) => ({ value: await unregisterSource(ctx, { source, instance }), target: [`source:${source}:${instance}`.slice(0, 200)] }))
    return { status: 204, body: null }
  },
}
