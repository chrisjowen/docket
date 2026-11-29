// SPDX-License-Identifier: AGPL-3.0-only
import type { Tx } from '@docket/platform-tenancy'

import { AI_ALLOWANCE, aiTierOf, maxCapFor, usd } from './allowance.js'
import { monthOf, monthSpend, spaceMonthSpend } from './usage.js'
/** Owners are warned once a month when spend reaches this share of the cap (§11). */
export const WARN_AT = 0.8

/** The AI budget is spent: refused with the message §11 asks for. Search never raises it. */
export class AiCapReached extends Error {
  override name = 'AiCapReached'
  constructor(
    readonly orgId: string,
    readonly spentUsd: number,
    readonly capUsd: number,
    /** Set when it is a space's slice of the cap that is spent, not the account's cap. */
    readonly spaceId: string | null = null,
  ) {
    super(
      spaceId
        ? "This space's AI budget for this month is spent — search still works; ask whoever manages its settings to raise its slice"
        : 'AI budget for this month reached — search still works; ask an owner to raise the cap',
    )
  }
}

export interface CapStatus {
  orgId: string
  month: string
  capUsd: number
  spentUsd: number
  /** spent / cap; 1 or more is over. A zero cap is always over. */
  fraction: number
  /** When this month's owner warning went out. */
  warnedAt: Date | null
}

/** One owner warning: sent once per org and month, at `WARN_AT` of the cap. */
export interface CapWarning {
  orgId: string
  month: string
  spentUsd: number
  capUsd: number
}

export interface CapsDeps {
  /** Runs a query as the request role on the platform schema. */
  platform<T>(fn: (tx: Tx) => Promise<T>): Promise<T>
  /**
   * Tells the org's owners, inside the transaction that records the warning:
   * if it throws, the warning is not recorded and goes out on the next call.
   */
  notifyOwners(tx: Tx, warning: CapWarning): Promise<void>
  now?: () => Date
}

/** A space's slice of the account's cap (tenancy v2 §5): what its dockets spent this month against it. */
export interface SpaceCapStatus {
  spaceId: string
  month: string
  /** The space's slice, never above the account's cap; null: it has none, and only the account's cap holds. */
  capUsd: number | null
  spentUsd: number
}

export interface AiCaps {
  status(orgId: string): Promise<CapStatus>
  /** What a space's dockets spent this month, against its slice of the cap. */
  spaceStatus(orgId: string, spaceId: string): Promise<SpaceCapStatus>
  /**
   * Refuses an AI call once the month's spend reaches the cap, and sends the
   * owners one warning when it first passes 80%. Called before every model
   * call - never on the search path, which needs no model (§11). With a
   * space, it also refuses once that space's dockets spent its slice. A call
   * on the space's own key (`ownKey`) is held only to the slice: the
   * account's cap and its warning are for Docket's key.
   */
  assertWithinCap(orgId: string, at?: { spaceId?: string | null; ownKey?: boolean }): Promise<void>
}

/**
 * The org's monthly cap in US dollars: its own, or the allowance
 * (`AI_ALLOWANCE`). A cap of its own set above today's maximum is kept.
 */
export async function capOf(tx: Tx, orgId: string): Promise<number> {
  const { rows } = await tx.query<{ monthly_usd: string }>('SELECT monthly_usd FROM platform.ai_caps WHERE org_id = $1', [orgId])
  return rows[0] ? Number(rows[0].monthly_usd) : AI_ALLOWANCE.monthlyUsd
}

export class CapError extends Error {
  override name = 'CapError'
}

/** Sets the org's cap (owners only, §4), within the account's maximum (`maxCapFor` its tier). */
export async function setCap(tx: Tx, orgId: string, monthlyUsd: number, by: string): Promise<void> {
  const tier = await aiTierOf(tx, orgId)
  const max = maxCapFor(tier)
  if (!Number.isFinite(monthlyUsd) || monthlyUsd < 0) throw new CapError(`A monthly AI cap is between $0 and ${usd(max)}.`)
  if (monthlyUsd > max) {
    throw new CapError(
      tier === 'free'
        ? `The AI allowance for free accounts is ${usd(max)} a month, so the cap can be at most that.`
        : `A monthly AI cap is at most ${usd(max)} on this server.`,
    )
  }
  await tx.query(
    `INSERT INTO platform.ai_caps (org_id, monthly_usd, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (org_id) DO UPDATE SET monthly_usd = EXCLUDED.monthly_usd, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [orgId, Math.round(monthlyUsd * 100) / 100, by],
  )
}

async function statusIn(tx: Tx, orgId: string, now: Date): Promise<CapStatus> {
  const month = monthOf(now)
  const [capUsd, spentUsd, warned] = await Promise.all([
    capOf(tx, orgId),
    monthSpend(tx, orgId, month),
    tx.query<{ sent_at: Date }>(
      'SELECT sent_at FROM platform.ai_cap_warnings WHERE org_id = $1 AND month = $2 AND threshold = $3',
      [orgId, month, Math.round(WARN_AT * 100)],
    ),
  ])
  return {
    orgId,
    month,
    capUsd,
    spentUsd,
    fraction: capUsd > 0 ? spentUsd / capUsd : Number.POSITIVE_INFINITY,
    warnedAt: warned.rows[0]?.sent_at ?? null,
  }
}

/** A space's slice of the cap, held to the account's cap, and what its dockets spent this month. */
async function spaceStatusIn(tx: Tx, orgId: string, spaceId: string, now: Date): Promise<SpaceCapStatus> {
  const month = monthOf(now)
  const slice = await tx.query<{ monthly_usd: string | null }>(
    "SELECT monthly_usd FROM platform.ai_settings WHERE org_id = $1 AND place_kind = 'space' AND place_id = $2",
    [orgId, spaceId],
  )
  const accountCap = await capOf(tx, orgId)
  const spentUsd = await spaceMonthSpend(tx, orgId, spaceId, month)
  const own = slice.rows[0]?.monthly_usd
  return { spaceId, month, capUsd: own === null || own === undefined ? null : Math.min(Number(own), accountCap), spentUsd }
}

export function aiCaps(deps: CapsDeps): AiCaps {
  const now = deps.now ?? (() => new Date())

  /** Refuses once Docket's key spent the account's cap, warning the owners once at 80%. */
  async function accountWithinCap(orgId: string): Promise<void> {
    const status = await deps.platform(async (tx) => {
      const current = await statusIn(tx, orgId, now())
      if (current.fraction >= WARN_AT && !current.warnedAt) {
        const { rowCount } = await tx.query(
          `INSERT INTO platform.ai_cap_warnings (org_id, month, threshold, spent_usd, cap_usd) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT DO NOTHING`,
          [orgId, current.month, Math.round(WARN_AT * 100), current.spentUsd, current.capUsd],
        )
        // Concurrent calls race to the insert; only the one that made the row tells the owners.
        if (rowCount) await deps.notifyOwners(tx, { orgId, month: current.month, spentUsd: current.spentUsd, capUsd: current.capUsd })
      }
      return current
    })
    if (status.fraction >= 1) throw new AiCapReached(orgId, status.spentUsd, status.capUsd)
  }

  return {
    status: (orgId) => deps.platform((tx) => statusIn(tx, orgId, now())),
    spaceStatus: (orgId, spaceId) => deps.platform((tx) => spaceStatusIn(tx, orgId, spaceId, now())),

    async assertWithinCap(orgId, at = {}) {
      if (!at.ownKey) await accountWithinCap(orgId)
      if (at.spaceId) {
        const space = await deps.platform((tx) => spaceStatusIn(tx, orgId, at.spaceId as string, now()))
        if (space.capUsd !== null && space.spentUsd >= space.capUsd) throw new AiCapReached(orgId, space.spentUsd, space.capUsd, space.spaceId)
      }
    },
  }
}
