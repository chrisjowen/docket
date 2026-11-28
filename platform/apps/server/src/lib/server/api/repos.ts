// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'
import { workspaceBySlug } from '@docket/platform-canonical-store'
import {
  ConnectionError,
  connectionById,
  createConnection,
  disconnect,
  enqueueRepoJob,
  lastJobs,
  latestExports,
  orgInstallations,
  orgRoutes,
  pendingJobs,
  recentIngests,
  setExportEnabled,
  workspaceConnections,
  type Repository,
} from '@docket/platform-github'
import { listDrafts } from '@docket/platform-ontology-service'
import type { Tx } from '@docket/platform-tenancy'

import { actorNames } from '../workspace'
import { ApiFailure } from './caller'
import { auditFields, inDocket, runtime, type ApiCall, type Handler } from './context'

/**
 * A docket's Repos tab (§14.1, §18 "Repos"): what it reads in one call, and
 * connecting, syncing, exporting and disconnecting repos - each with the
 * check the tab made: Read and ask to see it, Change settings on the docket
 * to change it.
 */

const errorText = (caught: unknown) => (caught instanceof Error ? caught.message : String(caught))

/**
 * Runs `fn` in one transaction that starts as the platform (routes and jobs live there) and then enters the
 * account, with the docket from the path; its audit event is written there, once `fn` is done.
 */
async function inPlatformThenDocket<T>(call: ApiCall, orgId: string, fn: (tx: Tx, enter: () => Promise<{ id: string; slug: string }>) => Promise<T>): Promise<T> {
  const { router } = runtime()
  const value = await router.withPlatform(async (tx) => {
    let entered = false
    const done = await fn(tx, async () => {
      await router.enterTenant(tx, orgId)
      entered = true
      const workspace = await workspaceBySlug(tx, call.params.docket ?? '')
      if (!workspace) throw new ApiFailure('not_found', 'Not found.')
      return workspace
    })
    if (!entered) await router.enterTenant(tx, orgId)
    await audit(tx, auditFields(call, 'ok'))
    return done
  })
  call.audit.written = true
  return value
}

/** The connection named in the path, which must belong to the docket. */
async function ownConnection(tx: Tx, workspaceId: string, connectionId: string) {
  const connection = await connectionById(tx, connectionId)
  if (!connection || connection.workspaceId !== workspaceId) throw new ApiFailure('not_found', 'No such connection.')
  return connection
}

/** Queues a job for a connection the account routes, or answers 404. */
async function queue(call: ApiCall, tx: Tx, orgId: string, connectionId: string, kind: 'sync' | 'export') {
  const route = await tx.query('SELECT 1 FROM platform.repo_routes WHERE connection_id = $1 AND org_id = $2', [connectionId, orgId])
  if (!route.rowCount) throw new ApiFailure('not_found', 'No such connection.')
  await enqueueRepoJob(tx, { orgId, connectionId, kind, full: kind === 'sync', requestedBy: call.caller.actor })
}

/** Whoever may change the docket's settings: its account, and the docket. */
const managing = (call: ApiCall) => inDocket(call, async ({ acct, workspace }) => ({ acct, workspace }), { cap: 'settings', denied: 'You cannot change this docket’s repos.' })

const connected = (connection: { id: string; repoFullName: string; branch: string; path: string; exportEnabled: boolean }) => ({
  id: connection.id,
  repo: connection.repoFullName,
  branch: connection.branch,
  path: connection.path,
  export_enabled: connection.exportEnabled,
})

export const REPO_HANDLERS: Record<string, Handler> = {
  'repos.overview': async (call) => {
    const { githubApp, router, webhookSecret } = runtime()
    const read = await inDocket(call, async ({ access, workspace, ctx }) => {
      // Jobs are read before what they write: the worker records a sync or export, then finishes its job, so a job
      // seen as finished here has its result in the reads below, and the tab never misses both.
      const platform = await router.withPlatform(async (tx) => ({
        installations: await orgInstallations(tx, access.org.id),
        routes: await orgRoutes(tx, access.org.id),
        pending: await pendingJobs(tx, access.org.id),
        last: await lastJobs(tx, access.org.id),
      }))
      const connections = await workspaceConnections(ctx.tx, workspace.id)
      return {
        access,
        platform,
        connections,
        exports: await latestExports(ctx.tx, connections.map((connection) => connection.id)),
        ingests: await recentIngests(ctx.tx, { workspaceId: workspace.id, limit: 15 }),
        proposed: (await listDrafts(ctx.tx, workspace.id)).filter((draft) => draft.source.startsWith('repo:')),
      }
    })
    const { access, platform } = read
    const manage = access.can('settings')
    const live = platform.installations.filter((installation) => !installation.deletedAt)

    // What each live installation can read, for the connect form. GitHub being slow or down only hides the form.
    const available: { installationId: number; account: string; repos: Repository[]; error: string | null }[] = []
    if (manage && githubApp) {
      for (const installation of live) {
        try {
          available.push({ installationId: installation.installationId, account: installation.accountLogin, repos: await githubApp.repositories(installation.installationId), error: null })
        } catch (caught) {
          available.push({ installationId: installation.installationId, account: installation.accountLogin, repos: [], error: errorText(caught) })
        }
      }
    }

    const name = await actorNames(access)
    const routes = new Map(platform.routes.map((route) => [route.connectionId, route]))
    return {
      body: {
        manage,
        configured: githubApp !== null && webhookSecret !== null,
        installations: platform.installations.map((installation) => ({
          id: installation.installationId,
          account: installation.accountLogin,
          state: installation.deletedAt ? 'uninstalled' : installation.suspendedAt ? 'suspended' : 'active',
        })),
        available,
        connections: read.connections.map((connection) => {
          const exported = read.exports.get(connection.id)
          const failed = platform.last.find((job) => job.connectionId === connection.id && job.outcome === 'error' && job.kind === 'export')
          const jobs = platform.pending.filter((job) => job.connectionId === connection.id)
          return {
            id: connection.id,
            repo: connection.repoFullName,
            branch: connection.branch,
            path: connection.path,
            exportEnabled: connection.exportEnabled,
            lastSyncSha: connection.lastSyncSha,
            lastSyncAt: connection.lastSyncAt?.toISOString() ?? null,
            lastSyncError: connection.lastSyncError,
            blocked: routes.get(connection.id)?.blocked ?? null,
            syncing: jobs.find((job) => job.kind === 'sync')?.running ?? null,
            exporting: jobs.find((job) => job.kind === 'export')?.running ?? null,
            files: Object.keys(connection.tree).filter((path) => path.endsWith('.md')).length,
            lastExport: exported ? { url: exported.prUrl, number: exported.prNumber, documents: exported.documents.length, at: exported.createdAt.toISOString() } : null,
            exportError: failed && (!exported || failed.finishedAt > exported.createdAt) ? failed.error : null,
          }
        }),
        ingests: read.ingests.map((ingest) => {
          const count = (change: string) => ingest.documents.filter((document) => document.change === change).length
          return {
            id: ingest.id,
            at: ingest.createdAt.toISOString(),
            actor: name(ingest.actor),
            channel: ingest.channel,
            repository: ingest.repository,
            commit: ingest.commit,
            upserted: count('upserted'),
            retired: count('retired'),
            exported: count('exported'),
            documents: ingest.documents,
            notices: ingest.notices,
            outcome: ingest.outcome,
            draftId: ingest.ontologyDraftId,
          }
        }),
        proposed: read.proposed.map((draft) => ({
          id: draft.id,
          message: draft.message,
          classification: draft.checkResult?.classification ?? null,
          createdAt: draft.createdAt.toISOString(),
        })),
      },
    }
  },

  /** Connects a repo the account's installation can read, and queues its first import. */
  'repos.connect': async (call) => {
    const { acct } = await managing(call)
    const { githubApp, router } = runtime()
    if (!githubApp) throw new ApiFailure('invalid_request', 'Repo sync is not configured.')
    const installationId = Number(call.body.installation)
    const repoId = Number(call.body.repo)
    const path = String(call.body.path ?? '').trim() || '.docket/'
    const installations = await router.withPlatform((tx) => orgInstallations(tx, acct.org.id))
    if (!installations.some((installation) => installation.installationId === installationId && !installation.deletedAt)) {
      throw new ApiFailure('invalid_request', 'Choose a repo from the list.')
    }
    let repo: Repository | undefined
    try {
      repo = (await githubApp.repositories(installationId)).find((candidate) => candidate.id === repoId)
    } catch (caught) {
      throw new ApiFailure('invalid_request', `GitHub did not answer: ${errorText(caught)}`)
    }
    if (!repo) throw new ApiFailure('invalid_request', 'The GitHub App cannot read that repo. Install it on the repo first.')
    const found = repo
    const branch = String(call.body.branch ?? '').trim() || found.defaultBranch
    try {
      const connection = await inPlatformThenDocket(call, acct.org.id, async (tx, enter) => {
        const created = await createConnection(tx, {
          orgId: acct.org.id,
          installationId,
          repo: { id: found.id, fullName: found.fullName },
          branch,
          path,
          createdBy: call.caller.actor,
          requestId: call.meta.requestId,
          enterWorkspace: async () => (await enter()).id,
        })
        call.audit.target = [`${found.fullName}@${branch}:${created.path}`]
        return created
      })
      return { status: 201, body: connected(connection) }
    } catch (caught) {
      if (caught instanceof ConnectionError) throw new ApiFailure(caught.code === 'conflict' ? 'conflict' : 'invalid_request', caught.message)
      throw caught
    }
  },

  /** Queues a full sync now: every file, not only changed blobs (§14.1 "Resync now"). */
  'repos.sync': async (call) => {
    const { acct } = await managing(call)
    const id = call.params.id ?? ''
    await inPlatformThenDocket(call, acct.org.id, async (tx, enter) => {
      await queue(call, tx, acct.org.id, id, 'sync')
      const connection = await ownConnection(tx, (await enter()).id, id)
      call.audit.target = [connection.repoFullName]
    })
    return { status: 204, body: null }
  },

  /** Turns export PRs on or off for a connection. */
  'repos.update': async (call) => {
    const { acct } = await managing(call)
    const id = call.params.id ?? ''
    const enabled = call.body.export_enabled === true
    const connection = await inPlatformThenDocket(call, acct.org.id, async (tx, enter) => {
      await ownConnection(tx, (await enter()).id, id)
      const updated = await setExportEnabled(tx, id, enabled)
      call.audit.target = [updated.repoFullName]
      call.audit.args = { export_enabled: enabled }
      return updated
    })
    return { body: connected(connection) }
  },

  /** "Export cloud knowledge": queues an export PR (§14.3). */
  'repos.export': async (call) => {
    const { acct } = await managing(call)
    const id = call.params.id ?? ''
    await inPlatformThenDocket(call, acct.org.id, async (tx, enter) => {
      // Queued first, in the platform; the account's check below rolls it back if the connection is not this docket's.
      await queue(call, tx, acct.org.id, id, 'export')
      const connection = await ownConnection(tx, (await enter()).id, id)
      if (!connection.exportEnabled) throw new ApiFailure('conflict', 'Turn on export PRs for this connection first.')
      call.audit.target = [connection.repoFullName]
    })
    return { status: 204, body: null }
  },

  /** Disconnects a repo: pushes stop syncing; its documents stay until retired. */
  'repos.disconnect': async (call) => {
    const { acct } = await managing(call)
    const id = call.params.id ?? ''
    await inPlatformThenDocket(call, acct.org.id, async (tx, enter) => {
      const connection = await disconnect(tx, { orgId: acct.org.id, connectionId: id, enterWorkspace: async () => ownConnection(tx, (await enter()).id, id) })
      call.audit.target = [connection.repoFullName]
    })
    return { status: 204, body: null }
  },
}
