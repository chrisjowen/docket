// SPDX-License-Identifier: AGPL-3.0-only
import {
  CHANNELS,
  checkDocument,
  cloudDocumentPath,
  documentHistory,
  DocumentError,
  ingestActors,
  listDocuments,
  listIngests,
  parseMemoryFile,
  postgresSource,
  putDocument,
  readDocument,
  retireDocument,
  validate,
  workspaceGraph,
  type Channel,
  type IngestEvent,
} from '@docket/platform-canonical-store'
import { listAudit } from '@docket/platform-audit'
import { DEFAULT_TOKEN_DAYS, MAX_TOKEN_DAYS, issueApiToken, mcpResourceUrl, revokeApiToken, revokeConnection } from '@docket/platform-auth'
import { rateLimitMessage, tokenCreateLimits } from '@docket/platform-limits'
import { LIMITS, listMembers, type Tx } from '@docket/platform-tenancy'

import { decideProposal, DECISIONS, proposalsQueue, type Decision, type StatusFilter } from '../proposals'
import { accountDockets, actorNamer, connectionView, tokenView, workspaceConnections, workspaceTokens } from '../tokens'
import { activityActors, actorNames } from '../workspace'
import { ApiFailure } from './caller'
import { inDocket, inPlatform, runtime, writerOf, type ApiCall, type Handler } from './context'

/**
 * What the operations inside a docket do (`@docket/api`'s dockets.ts): the
 * reads and changes behind its pages, each with the check that page or button
 * makes, on that docket (`inDocket`).
 */

/** Splits a docket file into its frontmatter block and its body, as written. */
function sections(raw: string): { frontmatter: string | null; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw)
  return match ? { frontmatter: match[1] ?? '', body: raw.slice(match[0].length) } : { frontmatter: null, body: raw }
}

/** The expiries a token made on a docket's MCP tab may have, in days. */
const EXPIRY_CHOICES = [7, 30, 60, MAX_TOKEN_DAYS]

/** A docket's own credential change: the caller's own, or anyone's pinned to it for whoever manages tokens there. */
async function revokeHere(
  call: ApiCall,
  revoke: (tx: Tx, scope: { orgId: string; workspaceId: string; userId: string; manage: boolean; resources: ReadonlyMap<string, string> }) => Promise<string[]>,
) {
  const { acct, workspace, manage } = await inDocket(call, async ({ acct, access, workspace }) => ({ acct, workspace, manage: access.can('tokens') }))
  const { resources } = await accountDockets(acct.org)
  // The revocation and its audit event in one transaction.
  await inPlatform(call, acct, async (tx) => {
    call.audit.target = await revoke(tx, { orgId: acct.org.id, workspaceId: workspace.id, userId: call.caller.user.id, manage, resources })
  })
  return { status: 204, body: null }
}

/** One change in a docket's activity, as the API shows it. */
export function activityEvent(entry: IngestEvent, display: (actor: string, label: string) => string) {
  return {
    id: entry.id,
    at: entry.createdAt.toISOString(),
    channel: entry.channel,
    action: entry.action,
    actor: entry.actor,
    actor_label: display(entry.actor, entry.actorLabel),
    outcome: entry.outcome,
    documents: entry.documents.map((document) => ({
      document_id: document.documentId ?? null,
      path: document.path,
      resource_id: document.resourceId ?? null,
      revision: document.revision ?? null,
      change: document.change,
    })),
    evidence_count: entry.evidenceCount,
    resource_id: entry.detail?.resourceId ?? null,
    evidence: entry.detail?.evidence ?? [],
    diagnostics: entry.detail?.diagnostics ?? [],
    reason: entry.detail?.reason ?? null,
    ontology: entry.detail?.ontology ?? null,
    detail_error: entry.detailError ?? null,
    request_id: entry.requestId,
  }
}

export const DOCKET_HANDLERS: Record<string, Handler> = {
  'dockets.graph': async (call) => ({
    body: await inDocket(call, ({ acct, workspace, ctx }) => workspaceGraph(ctx, workspace, { root: `/o/${acct.org.slug}/w/${workspace.slug}` })),
  }),

  'activity.list': async (call) => {
    const channel = typeof call.query.channel === 'string' ? (call.query.channel as Channel) : null
    const actor = typeof call.query.actor === 'string' && call.query.actor ? call.query.actor : null
    const limit = typeof call.query.limit === 'number' ? call.query.limit : 200
    const read = await inDocket(call, async ({ acct, workspace, ctx }) => ({
      acct,
      events: await listIngests(ctx, { workspaceId: workspace.id, limit, ...(channel ? { channel } : {}), ...(actor ? { actor } : {}) }),
      actors: await ingestActors(ctx, workspace.id),
    }))
    const display = activityActors(await actorNames(read.acct))
    return {
      body: {
        channels: [...CHANNELS],
        actors: read.actors.map((entry) => ({ actor: entry.actor, label: display(entry.actor, entry.label) })),
        events: read.events.map((entry) => activityEvent(entry, display)),
      },
    }
  },

  'proposals.list': async (call) => {
    const id = typeof call.query.id === 'string' ? call.query.id : null
    const queue = await inDocket(call, async (scope) =>
      proposalsQueue(scope, { status: (call.query.status as StatusFilter | undefined) ?? null, id, viewer: await writerOf(call, scope.workspace.id) }),
    )
    return {
      body: {
        status: queue.status,
        counts: queue.counts,
        proposals: queue.queue.map((row) => ({
          id: row.id,
          status: row.status,
          resource: row.resource,
          resource_title: row.resourceTitle,
          by: row.by,
          by_title: row.byTitle,
          score: row.score,
          threshold: row.threshold,
          stale: row.stale,
          recorded_at: row.recordedAt,
        })),
        detail: queue.detail,
      },
    }
  },

  'proposals.decide': async (call) => {
    const decision = call.body.decision as Decision
    const id = call.params.id ?? ''
    call.audit.target = [id.slice(0, 100)]
    const done = await inDocket(
      call,
      async ({ workspace, ctx }) => {
        const result = await decideProposal(ctx, await writerOf(call, workspace.id), { decision, id, words: String((decision === 'confirm' ? call.body.note : call.body.reason) ?? '') })
        const errors = result.diagnostics.filter((each) => each.severity === 'error')
        // Refused: nothing was written, and the call is recorded as refused.
        if (errors.length) throw new ApiFailure(errors.some((each) => each.code === 'unknown-proposal') ? 'not_found' : 'invalid_request', errors.map((each) => each.message).join(' '))
        if (result.proposal) call.audit.target = [result.proposal.resource, result.proposal.supersededBy]
        call.audit.args = { proposal: id.slice(0, 100), decision }
        return result
      },
      { cap: DECISIONS[decision], change: true, denied: decision === 'accept' ? 'Only an owner or admin can accept a proposal regardless.' : 'You cannot decide on proposals here.' },
    )
    return { body: { decision, changed: done.changed, proposal: done.proposal ?? null } }
  },

  'documents.list': async (call) => {
    const read = await inDocket(call, async ({ acct, workspace, ctx }) => ({
      acct,
      records: await listDocuments(ctx.tx, workspace.id),
      validation: await validate({ source: postgresSource(ctx, workspace.id) }),
    }))
    const name = await actorNames(read.acct)
    const titles = new Map(read.validation.documents.map((document) => [document.path, document.title]))
    const byPath = new Map<string, { severity: string; code: string; message: string }[]>()
    for (const d of read.validation.diagnostics) {
      if (!d.path) continue
      byPath.set(d.path, [...(byPath.get(d.path) ?? []), { severity: d.severity, code: d.code, message: d.message }])
    }
    return {
      body: {
        limit: LIMITS.documentsPerWorkspace,
        documents: read.records.map((record) => ({
          path: record.path,
          resource_id: record.resourceId,
          resource_type: record.resourceType,
          title: titles.get(record.path) ?? null,
          origin: record.origin,
          revision: record.revision,
          created_by: name(record.createdBy),
          diagnostics: byPath.get(record.path) ?? [],
        })),
      },
    }
  },

  'documents.get': async (call) => {
    const path = String(call.query.path)
    const asked = typeof call.query.rev === 'number' ? call.query.rev : null
    const read = await inDocket(call, async ({ acct, workspace, ctx }) => {
      const document = await readDocument(ctx, workspace.id, path)
      if (!document) throw new ApiFailure('not_found', 'No live document at that path.')
      return { acct, document, history: await documentHistory(ctx, workspace.id, document.id) }
    })
    const name = await actorNames(read.acct)
    const { document, history } = read
    const shown = asked === null ? history[0] : history.find((revision) => revision.revision === asked)
    if (!shown) throw new ApiFailure('not_found', 'That document has no such revision.')
    const parsed = shown.raw === undefined ? null : parseMemoryFile(shown.raw, document.path).document
    return {
      body: {
        document: {
          path: document.path,
          resource_id: document.resourceId,
          resource_type: document.resourceType,
          title: parsed?.title ?? null,
          origin: document.origin,
          origin_ref: document.originRef ?? null,
          revision: document.revision,
          created_by: name(document.createdBy),
          created_at: document.createdAt.toISOString(),
        },
        shown: {
          revision: shown.revision,
          current: shown.revision === document.revision,
          error: shown.raw === undefined ? (shown.error ?? 'This revision could not be opened.') : null,
          ...(shown.raw === undefined ? { frontmatter: null, body: '' } : sections(shown.raw)),
        },
        revisions: history.map((revision) => ({ revision: revision.revision, created_by: name(revision.createdBy), created_at: revision.createdAt.toISOString() })),
      },
    }
  },

  'documents.import': async (call) => {
    const files = call.body.files as { name: string; text: string }[]
    call.audit.args = { files: files.length }
    const done = await inDocket(
      call,
      async ({ workspace, ctx }) => {
        const problems: string[] = []
        const written: string[] = []
        let unchanged = 0
        for (const file of files) {
          let path: string
          try {
            const parsed = checkDocument('.docket/upload.md', file.text)
            path = cloudDocumentPath(parsed)
            checkDocument(path, file.text)
          } catch (caught) {
            if (caught instanceof DocumentError) {
              problems.push(`${file.name}: ${caught.message.replace(/^\.docket\/upload\.md: /, '')}`)
              continue
            }
            throw caught
          }
          try {
            const { document, changed } = await putDocument(ctx, { workspaceId: workspace.id, path, raw: file.text, origin: 'cloud', actor: call.caller.actor })
            if (changed) written.push(document.resourceId)
            else unchanged += 1
          } catch (caught) {
            // Past the docket's limit, or a path another origin holds: what was written so far stays.
            if (caught instanceof DocumentError) {
              problems.push(`${file.name}: ${caught.message}`)
              break
            }
            throw caught
          }
        }
        call.audit.target = written
        return { written, unchanged, problems }
      },
      { cap: 'write', change: true, denied: 'You cannot write to this docket.' },
    )
    return { body: done }
  },

  'documents.retire': async (call) => {
    const path = String(call.query.path)
    const retired = await inDocket(
      call,
      async ({ workspace, ctx }) => {
        try {
          const done = await retireDocument(ctx.tx, { workspaceId: workspace.id, path })
          call.audit.target = [done.resourceId]
          return done
        } catch (caught) {
          if (caught instanceof DocumentError) throw new ApiFailure('not_found', caught.message)
          throw caught
        }
      },
      { cap: 'write', change: true, denied: 'You cannot write to this docket.' },
    )
    return { body: { path, resource_id: retired.resourceId } }
  },

  'dockets.credentials': async (call) => {
    const userId = call.caller.user.id
    const { acct, workspace, manage, write, full } = await inDocket(call, async ({ acct, access, workspace }) => ({
      acct,
      workspace,
      manage: access.can('tokens'),
      write: access.can('write'),
      full: access.can('audit'),
    }))
    const { router, origin } = runtime()
    const { dockets, resources } = await accountDockets(acct.org)
    const { tokens, connections, members } = await router.withPlatform(async (tx) => ({
      tokens: await workspaceTokens(tx, { orgId: acct.org.id, workspaceId: workspace.id, userId, manage }),
      connections: await workspaceConnections(tx, { orgId: acct.org.id, workspaceId: workspace.id, userId, manage, resources }),
      members: await listMembers(tx, acct.org.id),
    }))
    const logins = new Map(members.map((member) => [member.id, member.login]))
    const own = tokens.filter((token) => token.ownerId === userId)
    const events = await router.withTenant(acct.org.id, (tx) =>
      listAudit(tx, {
        workspaceId: workspace.id,
        actionPrefixes: ['mcp.', 'cli.', 'oauth.', 'tokens.', 'api.me.tokens.', 'api.dockets.tokens.', 'api.dockets.connections.'],
        ...(full ? {} : { actor: `user:${userId}`, actors: own.map((token) => `token:${token.prefix}`) }),
        limit: 100,
      }),
    )
    const actorName = await actorNamer(acct.org)
    const now = Date.now()
    const pinned = (ids: readonly string[] | null) => ids?.length === 1 && ids[0] === workspace.id
    return {
      body: {
        endpoint: mcpResourceUrl(origin, acct.org.slug, workspace.slug),
        manage,
        read_only_here: !write,
        expiry_choices: EXPIRY_CHOICES,
        default_days: DEFAULT_TOKEN_DAYS,
        tokens: tokens.map((token) => ({ ...tokenView(token, userId, dockets, now), revocable: token.ownerId === userId || pinned(token.dockets) })),
        connections: connections.map((connection) => ({ ...connectionView(connection, userId, dockets, logins), revocable: connection.userId === userId || pinned(connection.dockets) })),
        full,
        events: events.map((entry) => ({
          id: entry.id,
          at: entry.at.toISOString(),
          actor: actorName(entry.actor),
          action: entry.action,
          target: entry.target,
          outcome: entry.outcome,
          args_digest: entry.argsDigest ?? null,
          latency_ms: entry.latencyMs ?? null,
        })),
      },
    }
  },

  'dockets.tokens.create': async (call) => {
    // At most 10 new tokens a minute per person (§19), the CLI's `token create` and the API's included.
    const decision = await runtime().limiter.check(tokenCreateLimits(call.caller.user.id))
    if (!decision.allowed) throw new ApiFailure('rate_limited', rateLimitMessage(decision), undefined, { 'retry-after': String(decision.retryAfterSeconds) })
    const { acct, workspace, write } = await inDocket(call, async ({ acct, access, workspace }) => ({ acct, workspace, write: access.can('write') }))
    const days = typeof call.body.days === 'number' ? call.body.days : DEFAULT_TOKEN_DAYS
    const issued = await inPlatform(call, acct, async (tx) => {
      const done = await issueApiToken(tx, {
        orgId: acct.org.id,
        ownerId: call.caller.user.id,
        createdBy: call.caller.user.id,
        // Read-only when asked, and always for a member who may not write here.
        readOnly: call.body.read_only === true || !write,
        dockets: [workspace.id],
        expiresInDays: days,
        name: typeof call.body.name === 'string' ? call.body.name : '',
      })
      call.audit.target = [done.id]
      call.audit.args = { prefix: done.prefix, owner: call.caller.user.id, readOnly: done.readOnly, dockets: [workspace.id], days }
      return done
    })
    return { status: 201, body: { id: issued.id, prefix: issued.prefix, token: issued.token, read_only: issued.readOnly, expires_at: issued.expiresAt.toISOString() } }
  },

  'dockets.tokens.revoke': (call) =>
    revokeHere(call, async (tx, { orgId, workspaceId, userId, manage }) => {
      const tokenId = call.params.id ?? ''
      const whose = manage ? { ownOrPinned: { ownerId: userId, workspaceId } } : { ownerId: userId }
      const revoked = await revokeApiToken(tx, { orgId, tokenId, by: userId, ...whose })
      call.audit.args = { prefix: revoked.prefix }
      return [tokenId]
    }),

  'dockets.connections.revoke': (call) =>
    revokeHere(call, async (tx, { orgId, workspaceId, userId, manage, resources }) => {
      const grantId = call.params.id ?? ''
      const whose = manage ? { ownOrPinned: { userId, workspaceId } } : { userId }
      const revoked = await revokeConnection(tx, { orgId, grantId, resources, ...whose })
      call.audit.args = { name: revoked.name }
      return [revoked.clientId, `conn:${revoked.id}`]
    }),
}
