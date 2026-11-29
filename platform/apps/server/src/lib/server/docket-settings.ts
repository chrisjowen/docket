// SPDX-License-Identifier: AGPL-3.0-only
import { actorMonthSpend, aiTierOf, heavyAiRefusal, monthOf, placeAiSettings, resolveAiSettings } from '@docket/platform-ai'
import {
  HISTORY_DAYS,
  HISTORY_LIMIT,
  cogneeAiActor,
  cogneeSettings,
  indexStatus,
  listIngests,
  listQueryTraces,
  optionalStatus,
  postgresSource,
  spaceById,
  validate,
  type StoreContext,
  type Workspace,
} from '@docket/platform-canonical-store'
import { enrichmentAiActor, enrichmentSettings, recentRuns } from '@docket/platform-enrichment'

import { modelSlots } from './place-settings'
import { getRuntime } from './runtime'
import type { NamespaceAccess } from './request'
import { HISTORY_SHOWN, syncLive } from './sync-status'
import { actorNames } from './workspace'

/**
 * A docket's Settings tab (`dockets.settings.overview`): its models (its own
 * choice, or its space's), its background enrichment - its settings, what
 * its AI review has spent this month, its recent runs - and cognee, the
 * optional projection (on or off, its search floor, what its cognify has
 * spent this month). Everyone who reads the docket sees them; whoever may
 * change settings here changes them (`dockets.settings.update`), and only an
 * owner runs enrichment now.
 */

/** What the tab reads inside the docket's own schema, in the caller's transaction. */
export async function docketSettingsRead(ctx: StoreContext, workspace: Workspace) {
  return {
    settings: await enrichmentSettings(ctx.tx, workspace.id),
    runs: await recentRuns(ctx.tx, workspace.id, 5),
    cognee: await cogneeSettings(ctx.tx, workspace.id),
    space: (await spaceById(ctx.tx, workspace.spaceId))?.name ?? 'its space',
  }
}

export async function docketSettingsView(access: NamespaceAccess, workspaceId: string, read: Awaited<ReturnType<typeof docketSettingsRead>>) {
  const { router, caps, cognee: cogneeRuns } = getRuntime()
  const { settings, runs } = read
  const month = monthOf(new Date())
  const [cap, spentUsd, cogneeSpentUsd, name, ai] = await Promise.all([
    caps.status(access.org.id),
    router.withPlatform((tx) => actorMonthSpend(tx, access.org.id, enrichmentAiActor(workspaceId), month)),
    router.withPlatform((tx) => actorMonthSpend(tx, access.org.id, cogneeAiActor(workspaceId), month)),
    actorNames(access),
    router.withPlatform(async (tx) => {
      const resolved = await resolveAiSettings(tx, access.org.id, { docketId: workspaceId })
      return { resolved, own: await placeAiSettings(tx, access.org.id, { kind: 'docket', id: workspaceId }), tier: await aiTierOf(tx, access.org.id) }
    }),
  ])
  return {
    /** The docket's models (tenancy v2 §5): its own choice, or its space's; whoever may change settings here changes them. */
    models: {
      slots: modelSlots(ai.resolved, ai.own).map((slot) => ({ ...slot, choices: [...slot.choices], offers: [...slot.offers], allowed: [...slot.allowed] })),
      space: read.space,
      key: ai.resolved.key.from === 'space' ? { provider: ai.resolved.key.provider, hint: ai.resolved.key.hint } : null,
      canChange: access.caps.has('settings'),
    },
    cognee: {
      available: cogneeRuns,
      // Off for free accounts; a docket that has it on keeps it.
      unavailable: read.cognee.enabled ? null : heavyAiRefusal('cognee', ai.tier),
      enabled: read.cognee.enabled,
      floor: read.cognee.floor,
      monthlyLimitUsd: read.cognee.monthlyLimitUsd,
      spentUsd: cogneeSpentUsd,
      capUsd: cap.capUsd,
    },
    enrichment: {
      unavailable: settings.enabled ? null : heavyAiRefusal('enrichment', ai.tier),
      enabled: settings.enabled,
      schedule: settings.schedule,
      monthlyLimitUsd: settings.monthlyLimitUsd,
      nextRunAt: settings.nextRunAt?.toISOString() ?? null,
      requestedAt: settings.requestedAt?.toISOString() ?? null,
      canRunNow: access.owner,
      spentUsd,
      capUsd: cap.capUsd,
      runs: runs.map((run) => ({
        id: run.id,
        trigger: run.trigger,
        requestedBy: run.requestedBy ? name(run.requestedBy) : null,
        status: run.status,
        startedAt: run.startedAt.toISOString(),
        finishedAt: run.finishedAt?.toISOString() ?? null,
        summary: run.summary,
        costUsd: run.costUsd,
        error: run.error,
        retiredAt: run.retiredAt?.toISOString() ?? null,
        retiredBy: run.retiredBy ? name(run.retiredBy) : null,
        live: run.live,
      })),
    },
  }
}

/** Traces Settings › Queries replays. */
const TRACES_SHOWN = 50

/**
 * Settings › Queries (`dockets.queries.overview`): the docket's recent
 * questions replayed step by step, read-only - what the documents held,
 * which stores were asked and what each returned, the query each ran and who
 * wrote it, what went into the answer and what it cost. Whoever sees audit
 * here sees every question asked of the docket; everyone else only the ones
 * they asked, through any of their tokens or connections.
 */
export async function docketQueriesView(access: NamespaceAccess, ctx: StoreContext, workspace: Workspace, userId: string) {
  const everyone = access.can('audit')
  const traces = await listQueryTraces(ctx, workspace.id, { limit: TRACES_SHOWN, ...(everyone ? {} : { askedBy: userId }) })
  return { everyone, traces }
}

export async function docketQueriesPage(access: NamespaceAccess, read: Awaited<ReturnType<typeof docketQueriesView>>) {
  // A member reads as @login; through a token or connection, by its name too.
  const name = await actorNames(access)
  return {
    kept: { limit: HISTORY_LIMIT, days: HISTORY_DAYS },
    everyone: read.everyone,
    traces: read.traces.map((trace) => ({
      id: trace.id,
      at: trace.at.toISOString(),
      tool: trace.tool,
      actor: name(trace.actor),
      outcome: trace.outcome,
      durationMs: trace.durationMs,
      costUsd: trace.costUsd,
      detail: trace.detail,
      detailError: trace.detailError ?? null,
    })),
  }
}

/**
 * Settings › Sync (`dockets.sync.overview`): how the docket's documents reach
 * its stores, read-only. Each store's standing - when it last caught up, how
 * far it lags, its failures - and the recent history: every document change
 * and every pass that projected them, with what each changed. The documents
 * are read and validated here for each store's lag; the open page follows
 * the rest of the standing through `dockets.sync.status`, which opens none.
 */
export async function docketSyncRead(ctx: StoreContext, workspace: Workspace) {
  const validation = await validate({ source: postgresSource(ctx, workspace.id) })
  const broken = new Set(validation.diagnostics.flatMap((d) => (d.severity === 'error' && d.path !== undefined ? [d.path] : [])))
  const statusRead = { entities: validation.entities, documents: validation.documents, broken }
  const live = await syncLive(ctx.tx, workspace.id)
  const index = await indexStatus(ctx.tx, workspace.id, statusRead)
  const optional = live.stores.filter((store) => store.optional).map((store) => store.id)
  return {
    entities: validation.entities,
    documents: validation.documents.length,
    unreadable: validation.diagnostics.filter((d) => d.severity === 'error').length,
    index: { ...index, instances: [...index.instances, ...(optional.length ? await optionalStatus(ctx.tx, workspace.id, statusRead, optional) : [])] },
    live,
    ingests: await listIngests(ctx, { workspaceId: workspace.id, limit: HISTORY_SHOWN }),
  }
}

export async function docketSyncView(access: NamespaceAccess, read: Awaited<ReturnType<typeof docketSyncRead>>) {
  const name = await actorNames(access)
  const titles = new Map(read.entities.map((entity) => [entity.id, entity.title]))
  return {
    canRecheck: access.owner,
    documents: {
      documents: read.documents,
      exhibits: read.entities.length,
      unreadable: read.unreadable,
      failures: read.ingests.filter((entry) => entry.outcome === 'refused' || entry.outcome === 'error').length,
    },
    live: {
      ...read.live,
      stores: read.live.stores.map((store) => {
        const status = read.index.instances.find((instance) => instance.id === store.id)
        return { ...store, synced: status?.synced ?? null, behind: status?.behind ?? null }
      }),
      runs: read.live.runs.map((run) => ({
        ...run,
        instances: run.instances.map((instance) => ({
          ...instance,
          changes: instance.changes.map((change) => ({ ...change, title: change.kind === 'entity' ? (titles.get(change.id) ?? null) : null })),
        })),
      })),
    },
    ingests: read.ingests.map((entry) => ({
      id: entry.id,
      at: entry.createdAt.toISOString(),
      channel: entry.channel,
      action: entry.action,
      actor: entry.actor.startsWith('user:') && name(entry.actor) !== entry.actor ? name(entry.actor) : entry.actorLabel,
      outcome: entry.outcome,
      documents: entry.documents.map((document) => ({ path: document.path, resourceId: document.resourceId, change: document.change })),
    })),
  }
}

export type DocketQueriesPage = Awaited<ReturnType<typeof docketQueriesPage>>
export type DocketSyncPage = Awaited<ReturnType<typeof docketSyncView>>

export type DocketSettingsPage = Awaited<ReturnType<typeof docketSettingsView>>
