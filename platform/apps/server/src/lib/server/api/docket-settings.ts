// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'
import { requestRecheck } from '@docket/platform-canonical-store'
import { requestRun, retireRun, runById } from '@docket/platform-enrichment'

import { docketQueriesPage, docketQueriesView, docketSettingsRead, docketSettingsView, docketSyncRead, docketSyncView } from '../docket-settings'
import { syncLive } from '../sync-status'
import { ApiFailure } from './caller'
import { auditFields, inDocket, type Handler } from './context'

/**
 * A docket's Settings tab: what it reads in one call, and the enrichment
 * buttons beside its settings - running it now (an owner of the account)
 * and retiring one run (Change settings on the docket). The settings
 * themselves change through `dockets.settings.update`.
 */
export const DOCKET_SETTINGS_HANDLERS: Record<string, Handler> = {
  'dockets.settings.overview': async (call) => {
    const { access, workspace, read } = await inDocket(call, async ({ access, workspace, ctx }) => ({ access, workspace, read: await docketSettingsRead(ctx, workspace) }))
    return { body: await docketSettingsView(access, workspace.id, read) }
  },

  'dockets.enrichment.run': async (call) => {
    await inDocket(call, async ({ access, workspace, ctx }) => {
      if (!access.owner) throw new ApiFailure('forbidden', 'Only an owner of the account runs enrichment now.')
      call.audit.target = [workspace.slug]
      await requestRun(ctx.tx, workspace.id, call.caller.actor)
      await audit(ctx.tx, auditFields(call, 'ok'))
    })
    call.audit.written = true
    return { status: 204, body: null }
  },

  'dockets.enrichment.retire': async (call) => {
    const retired = await inDocket(
      call,
      async ({ workspace, ctx }) => {
        const run = await runById(ctx.tx, workspace.id, call.params.id ?? '')
        if (!run) throw new ApiFailure('not_found', 'No such run.')
        const done = await retireRun(ctx, { workspaceId: workspace.id, runId: run.id, actor: call.caller.actor, label: call.caller.user.login, requestId: call.meta.requestId })
        call.audit.target = [run.id]
        call.audit.args = { retired: done.retired }
        return done.retired
      },
      { cap: 'settings', change: true, denied: 'You cannot change this docket’s settings.' },
    )
    return { body: { retired } }
  },

  'dockets.queries.overview': async (call) => {
    const { access, read } = await inDocket(call, async ({ access, workspace, ctx }) => ({ access, read: await docketQueriesView(access, ctx, workspace, call.caller.user.id) }))
    return { body: await docketQueriesPage(access, read) }
  },

  'dockets.sync.overview': async (call) => {
    const { access, read } = await inDocket(call, async ({ access, workspace, ctx }) => ({ access, read: await docketSyncRead(ctx, workspace) }))
    return { body: await docketSyncView(access, read) }
  },

  'dockets.sync.status': async (call) => ({ body: await inDocket(call, ({ workspace, ctx }) => syncLive(ctx.tx, workspace.id)) }),

  'dockets.sync.recheck': async (call) => {
    await inDocket(call, async ({ access, workspace, ctx }) => {
      if (!access.owner) throw new ApiFailure('forbidden', 'Only an owner of the account asks for a re-check.')
      await requestRecheck(ctx.tx, workspace.id)
      await audit(ctx.tx, auditFields(call, 'ok'))
    })
    call.audit.written = true
    return { status: 204, body: null }
  },
}
