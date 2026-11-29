// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The AI every account gets on Docket's key (§11): the free allowance, unless
 * the operator sets another by environment (`configureAiAllowance`). Search,
 * the graph and MCP reads and writes need no model, so they work whatever it is.
 */

/**
 * `free`: every use runs on the cheap models, and the background AI -
 * enrichment, the consolidation that follows it, and cognee - stays off.
 * `full`: the platform's whole model list, and the background AI may be turned on.
 */
export type AiTier = 'free' | 'full'

export interface AiAllowance {
  /** Each account's monthly AI budget, in US dollars, unless an owner set a lower one (`DOCKET_AI_MONTHLY_USD`). */
  monthlyUsd: number
  /** The most an owner may set it to (`DOCKET_AI_MAX_MONTHLY_USD`; by default the allowance itself). */
  maxMonthlyUsd: number
  /** `DOCKET_AI_TIER`. */
  tier: AiTier
}

/** About $0.50 a month on the cheap model, with the heavier AI off. */
export const FREE_AI_ALLOWANCE: Readonly<AiAllowance> = Object.freeze({ monthlyUsd: 0.5, maxMonthlyUsd: 0.5, tier: 'free' })

/** The allowance in force: the free one, or what `configureAiAllowance` set. Read it when it applies, not once at load. */
export const AI_ALLOWANCE: Readonly<AiAllowance> = { ...FREE_AI_ALLOWANCE }

function dollars(name: string, raw: string | undefined): number | null {
  const text = raw?.trim()
  if (!text) return null
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} is an amount in US dollars, 0 or more, not ${JSON.stringify(text)}`)
  return Math.round(value * 100) / 100
}

/**
 * Sets the allowance from the environment; unset or empty is the free one. A
 * malformed value is an error, so the server and the worker do not start on it.
 */
export function configureAiAllowance(env: Record<string, string | undefined>): Readonly<AiAllowance> {
  const monthlyUsd = dollars('DOCKET_AI_MONTHLY_USD', env.DOCKET_AI_MONTHLY_USD) ?? FREE_AI_ALLOWANCE.monthlyUsd
  const maxMonthlyUsd = dollars('DOCKET_AI_MAX_MONTHLY_USD', env.DOCKET_AI_MAX_MONTHLY_USD) ?? monthlyUsd
  if (maxMonthlyUsd < monthlyUsd) throw new Error('DOCKET_AI_MAX_MONTHLY_USD is at least DOCKET_AI_MONTHLY_USD')
  const rawTier = env.DOCKET_AI_TIER?.trim() || FREE_AI_ALLOWANCE.tier
  if (rawTier !== 'free' && rawTier !== 'full') throw new Error(`DOCKET_AI_TIER is free or full, not ${JSON.stringify(rawTier)}`)
  Object.assign(AI_ALLOWANCE as AiAllowance, { monthlyUsd, maxMonthlyUsd, tier: rawTier })
  return AI_ALLOWANCE
}

/** "$0.50". */
export const usd = (amount: number) => `$${amount.toFixed(2)}`

/** The background AI features the free tier leaves off. */
export type HeavyAiFeature = 'enrichment' | 'cognee'

const HEAVY_AI_LABEL: Record<HeavyAiFeature, string> = { enrichment: 'Enrichment (and the consolidation that follows it)', cognee: 'cognee' }

/**
 * Why a background AI feature cannot be turned on here, or null when it can:
 * on the free tier it is off, because it spends more AI than the allowance
 * covers. A docket that already has it on keeps it.
 */
export function heavyAiRefusal(feature: HeavyAiFeature): string | null {
  if (AI_ALLOWANCE.tier !== 'free') return null
  return `${HEAVY_AI_LABEL[feature]} is off for free accounts: it runs AI in the background, more than the free allowance of ${usd(AI_ALLOWANCE.monthlyUsd)} a month covers.`
}
