// SPDX-License-Identifier: AGPL-3.0-only
import type { Tx } from '@docket/platform-tenancy'

/**
 * The AI every account gets on Docket's key (§11): $20 a month on the whole
 * model list, unless the operator sets another allowance by environment
 * (`configureAiAllowance`), such as the free one. Search, the graph and MCP
 * reads and writes need no model, so they work whatever it is.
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
  /** The most an owner may set it to (`DOCKET_AI_MAX_MONTHLY_USD`; by default the allowance itself when that is set, else $100). */
  maxMonthlyUsd: number
  /** `DOCKET_AI_TIER`. */
  tier: AiTier
}

/** $20 a month, which an owner may raise to $100, on the whole model list: what a server gives unless its operator says otherwise. */
export const DEFAULT_AI_ALLOWANCE: Readonly<AiAllowance> = Object.freeze({ monthlyUsd: 20, maxMonthlyUsd: 100, tier: 'full' })

/** The allowance in force: the default, or what `configureAiAllowance` set. Read it when it applies, not once at load. */
export const AI_ALLOWANCE: Readonly<AiAllowance> = { ...DEFAULT_AI_ALLOWANCE }

function dollars(name: string, raw: string | undefined): number | null {
  const text = raw?.trim()
  if (!text) return null
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} is an amount in US dollars, 0 or more, not ${JSON.stringify(text)}`)
  return Math.round(value * 100) / 100
}

/**
 * Sets the allowance from the environment; each variable unset or empty is the
 * default's. The free allowance is `DOCKET_AI_MONTHLY_USD=0.50` with
 * `DOCKET_AI_TIER=free`. A malformed value is an error, so the server and the
 * worker do not start on it.
 */
export function configureAiAllowance(env: Record<string, string | undefined>): Readonly<AiAllowance> {
  const monthlyUsd = dollars('DOCKET_AI_MONTHLY_USD', env.DOCKET_AI_MONTHLY_USD) ?? DEFAULT_AI_ALLOWANCE.monthlyUsd
  const maxMonthlyUsd =
    dollars('DOCKET_AI_MAX_MONTHLY_USD', env.DOCKET_AI_MAX_MONTHLY_USD) ?? (env.DOCKET_AI_MONTHLY_USD?.trim() ? monthlyUsd : DEFAULT_AI_ALLOWANCE.maxMonthlyUsd)
  if (maxMonthlyUsd < monthlyUsd) throw new Error('DOCKET_AI_MAX_MONTHLY_USD is at least DOCKET_AI_MONTHLY_USD')
  const rawTier = env.DOCKET_AI_TIER?.trim() || DEFAULT_AI_ALLOWANCE.tier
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
 * The account's tier: its own, kept for an account made before the free
 * allowance (platform 0023), else the server's.
 */
export async function aiTierOf(tx: Tx, orgId: string): Promise<AiTier> {
  const { rows } = await tx.query<{ tier: AiTier | null }>('SELECT tier FROM platform.ai_caps WHERE org_id = $1', [orgId])
  return rows[0]?.tier ?? AI_ALLOWANCE.tier
}

/**
 * The most an account's owner may set its cap to: the server's maximum, or,
 * for an account kept on the full tier on a free server, the default's ($100).
 */
export function maxCapFor(tier: AiTier): number {
  return tier === 'full' && AI_ALLOWANCE.tier === 'free' ? DEFAULT_AI_ALLOWANCE.maxMonthlyUsd : AI_ALLOWANCE.maxMonthlyUsd
}

/**
 * Why a background AI feature cannot be turned on for an account on `tier`,
 * or null when it can: on the free tier it is off, because it spends more AI
 * than the allowance covers. A docket that already has it on keeps it.
 */
export function heavyAiRefusal(feature: HeavyAiFeature, tier: AiTier): string | null {
  if (tier !== 'free') return null
  return `${HEAVY_AI_LABEL[feature]} is off for free accounts: it runs AI in the background, more than the free allowance of ${usd(AI_ALLOWANCE.monthlyUsd)} a month covers.`
}
