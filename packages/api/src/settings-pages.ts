import { z } from 'zod'

import { SLUG } from './schemas.js'
import { acct, docket, op, withAcct, withDocket } from './define.js'

/**
 * The settings pages, each read in one call in the page's own shape (its
 * fields camelCase, as the page's components read them): what the page
 * shows beside the settings themselves - this month's spend, the places
 * with choices of their own, each model's help. They are changed through
 * the settings operations (`accounts.settings.update`,
 * `spaces.settings.update`, `dockets.settings.update`...).
 */

const timestamp = z.iso.datetime({ offset: true })

/** One use's model at a place, as the model picker draws it. */
export const ModelSlot = z.object({
  use: z.string(),
  label: z.string(),
  help: z.string(),
  /** This place's own choice, '' for none. */
  own: z.string(),
  model: z.string().nullable(),
  from: z.string(),
  inherited: z.string().nullable(),
  inheritedFrom: z.string(),
  choices: z.array(z.string()),
  /** What the places inside may choose from, before this place's own limit. */
  offers: z.array(z.string()),
  /** This place's own limit, empty for none. */
  allowed: z.array(z.string()),
})

/** The account's Settings page (`accounts.settings.overview`). */
export const AccountSettingsOverview = z.object({
  ai: z.object({ capUsd: z.number(), spentUsd: z.number(), month: z.string(), warnedAt: timestamp.nullable() }),
  models: z.array(ModelSlot),
  /** Every space or docket that chose something of its own, or pays with its own key. */
  overrides: z.array(
    z.object({ kind: z.enum(['space', 'docket']), name: z.string(), slug: z.string(), models: z.array(z.string()), sliceUsd: z.number().nullable(), key: z.string().nullable() }),
  ),
  maxCapUsd: z.number(),
  /** Whether the caller is an owner, who alone sets the monthly cap. */
  owner: z.boolean(),
})

/** A space's Settings page (`spaces.settings.overview`). */
export const SpaceSettingsOverview = z.object({
  models: z.array(ModelSlot),
  /** Its own provider key: never the key, only its provider and last four characters. */
  key: z.object({ provider: z.string(), providerLabel: z.string(), hint: z.string(), createdAt: timestamp, createdBy: z.string().nullable() }).nullable(),
  providers: z.array(z.object({ id: z.string(), label: z.string() })),
  budget: z.object({
    sliceUsd: z.number().nullable(),
    effectiveUsd: z.number().nullable(),
    accountCapUsd: z.number(),
    spentUsd: z.number(),
    accountSpentUsd: z.number(),
    month: z.string(),
  }),
  storage: z.object({
    /** Its own Neo4j, while asked for, made or given up; null: the account's. */
    graph: z.object({ status: z.string(), lastError: z.string().nullable(), requestedBy: z.string().nullable(), requestedAt: timestamp }).nullable(),
    pods: z.object({ used: z.number().int(), capacity: z.number().int(), left: z.number().int() }),
    dockets: z.number().int(),
    /** Its older dockets that keep the account's shared Qdrant collection. */
    sharedCollection: z.number().int(),
  }),
})

/** A docket's Settings tab (`dockets.settings.overview`): its models, its background enrichment and its cognee projection. */
export const DocketSettingsOverview = z.object({
  models: z.object({
    slots: z.array(ModelSlot),
    /** Its space's name, whose choice it takes when it makes none. */
    space: z.string(),
    /** Its space's own key, when its calls go on that: only its provider and last four characters. */
    key: z.object({ provider: z.string(), hint: z.string() }).nullable(),
    canChange: z.boolean(),
  }),
  cognee: z.object({
    /** Whether a cognee service runs on this server. */
    available: z.boolean(),
    /** Why it cannot be turned on here although it runs (off for free accounts), or null. */
    unavailable: z.string().nullable(),
    enabled: z.boolean(),
    floor: z.number(),
    monthlyLimitUsd: z.number(),
    spentUsd: z.number(),
    capUsd: z.number(),
  }),
  enrichment: z.object({
    /** Why it cannot be turned on here (off for free accounts), or null. A docket that has it on keeps it. */
    unavailable: z.string().nullable(),
    enabled: z.boolean(),
    schedule: z.enum(['nightly', 'weekly']),
    monthlyLimitUsd: z.number(),
    nextRunAt: timestamp.nullable(),
    requestedAt: timestamp.nullable(),
    /** Only an owner of the account runs it now. */
    canRunNow: z.boolean(),
    spentUsd: z.number(),
    capUsd: z.number(),
    runs: z.array(
      z.object({
        id: z.string(),
        trigger: z.string(),
        requestedBy: z.string().nullable(),
        status: z.string(),
        startedAt: timestamp,
        finishedAt: timestamp.nullable(),
        summary: z.record(z.string(), z.unknown()).nullable(),
        costUsd: z.number().nullable(),
        error: z.string().nullable(),
        retiredAt: timestamp.nullable(),
        retiredBy: z.string().nullable(),
        /** How many of what it wrote are still live. */
        live: z.number().int(),
      }),
    ),
  }),
})

/** Described by the view that draws it, not here. */
const loose = z.record(z.string(), z.unknown())

/** Settings › Queries (`dockets.queries.overview`): the docket's recent questions, each replayed step by step. */
export const DocketQueries = z.object({
  /** How many traces are kept, and for how long. */
  kept: z.object({ limit: z.number().int(), days: z.number().int() }),
  /** True: every question asked of the docket; false: the caller's own. */
  everyone: z.boolean(),
  traces: z.array(
    z.object({
      id: z.string(),
      at: timestamp,
      tool: z.string(),
      actor: z.string(),
      outcome: z.string(),
      durationMs: z.number(),
      costUsd: z.number(),
      /** The trace's steps, as the page replays them; null when it did not open (`detailError`). */
      detail: loose.nullable(),
      detailError: z.string().nullable(),
    }),
  ),
})

/** Settings › Sync (`dockets.sync.overview`): how the docket's documents reach its stores, and the recent history. */
export const DocketSync = z.object({
  /** Only an owner of the account asks for a re-check. */
  canRecheck: z.boolean(),
  documents: z.object({ documents: z.number().int(), exhibits: z.number().int(), unreadable: z.number().int(), failures: z.number().int() }),
  /** Each store's standing and the recent passes, with each store's lag (`synced`, `behind`), as `dockets.sync.status` answers them again. */
  live: loose,
  ingests: z.array(loose),
})

export const SETTINGS_PAGE_OPERATIONS = [
  op({
    id: 'accounts.settings.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/settings/overview',
    tag: 'Settings',
    summary: "The account's Settings page: its models and limits, this month's AI spend against its cap, and the spaces and dockets with settings of their own.",
    params: acct,
    needs: { capability: 'settings', on: 'account', text: 'Change settings on the account' },
    response: AccountSettingsOverview,
    status: 200,
  }),
  op({
    id: 'spaces.settings.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/spaces/{space}/settings/overview',
    tag: 'Settings',
    summary: "A space's Settings page: its models, its slice of the cap and this month's spend, whose key it pays with, and where its dockets' graph and vectors live.",
    params: withAcct({ space: SLUG }),
    needs: { capability: 'settings', on: 'space', text: 'Change settings on the space' },
    response: SpaceSettingsOverview,
    status: 200,
  }),
  op({
    id: 'dockets.settings.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/settings/overview',
    tag: 'Settings',
    summary: "A docket's Settings tab: its models, its background enrichment (this month's spend and its recent runs) and its cognee projection.",
    params: docket,
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket; Change settings on it to change them' },
    response: DocketSettingsOverview,
    status: 200,
  }),
  op({
    id: 'dockets.enrichment.run',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/enrichment/runs',
    tag: 'Settings',
    summary: "Asks the worker to run the docket's background enrichment now, ahead of its schedule; its review counts against the same monthly limit.",
    params: docket,
    needs: { capability: 'owner', on: 'account', text: 'An owner of the account' },
    response: null,
    status: 204,
  }),
  op({
    id: 'dockets.enrichment.retire',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/enrichment/runs/{id}/retire',
    tag: 'Settings',
    summary: 'Retires everything one enrichment run wrote that is still live; no later run writes any of it again.',
    params: withDocket({ id: z.string().min(1).max(100) }),
    needs: { capability: 'settings', on: 'docket', text: 'Change settings on the docket' },
    response: z.object({ retired: z.number().int() }),
    status: 200,
  }),
  op({
    id: 'dockets.queries.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/queries/overview',
    tag: 'Settings',
    summary: "Settings › Queries: the docket's recent questions replayed step by step - everyone's for whoever sees audit and usage on it, the caller's own otherwise.",
    params: docket,
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket; See audit and usage on it for everyone’s' },
    response: DocketQueries,
    status: 200,
  }),
  op({
    id: 'dockets.sync.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/sync/overview',
    tag: 'Settings',
    summary: "Settings › Sync: each store's standing and lag against the docket's documents, and the recent document changes and passes.",
    params: docket,
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket' },
    response: DocketSync,
    status: 200,
  }),
  op({
    id: 'dockets.sync.status',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/sync/status',
    tag: 'Settings',
    summary: "Settings › Sync's standing as the worker moves it, for the open page to read again: each store's last sync and failures, the changes waiting, the recent passes. Opens no document.",
    params: docket,
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket' },
    response: loose,
    status: 200,
  }),
  op({
    id: 'dockets.sync.recheck',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/sync/recheck',
    tag: 'Settings',
    summary: 'Asks the worker to check every store against the documents now, outside its backoff: it projects only what is missing.',
    params: docket,
    needs: { capability: 'owner', on: 'account', text: 'An owner of the account' },
    response: null,
    status: 204,
  }),
] as const
