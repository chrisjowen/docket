import { z } from 'zod'

import { SLUG } from './schemas.js'
import { acct, op, withAcct } from './define.js'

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
] as const
