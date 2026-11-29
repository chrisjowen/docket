// SPDX-License-Identifier: AGPL-3.0-only
import { createTestOrg, type TestOrg } from '@docket/platform-canonical-store/testing'
import { PLATFORM_MIGRATIONS, type Tx } from '@docket/platform-tenancy'
import { TEST_PG_URL } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { aiTierOf, configureAiAllowance, heavyAiRefusal } from './allowance.js'
import { capOf, setCap } from './caps.js'
import { modelChoices } from './settings.js'

const GRANDFATHERING = PLATFORM_MIGRATIONS.find((migration) => migration.name === '0023_ai_tier_grandfathering')

describe.skipIf(!TEST_PG_URL)('accounts made before the free AI allowance', () => {
  let org: TestOrg
  let capped: string
  let later: string
  const platform = <T>(fn: (tx: Tx) => Promise<T>) => org.router.withPlatform(fn)

  beforeAll(async () => {
    org = await createTestOrg()
    // The platform schema as it was before the migration: no tier of an account's own.
    await org.db.admin.query('ALTER TABLE platform.ai_caps DROP COLUMN tier')
    // One account chose a mid-tier model for answers and never set a cap, so it ran on the $20 default.
    await org.db.admin.query(
      `INSERT INTO platform.ai_settings (org_id, place_kind, place_id, models) VALUES ($1, 'account', '', '{"synthesis": "anthropic/claude-sonnet-5.5"}')`,
      [org.orgId],
    )
    // Another set a cap of its own.
    capped = (await org.addOrg()).orgId
    await org.db.admin.query("INSERT INTO platform.ai_caps (org_id, monthly_usd) VALUES ($1, 5)", [capped])

    await org.db.admin.query(GRANDFATHERING?.sql ?? 'SELECT missing_migration')
    // The operator then turns the free allowance on, and someone makes a new account.
    configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '0.50', DOCKET_AI_TIER: 'free' })
    later = (await org.addOrg()).orgId
  })
  afterAll(async () => {
    configureAiAllowance({})
    await org?.drop()
  })

  it('keeps the old $20 default for an account with no cap of its own, and a cap an owner set as it was', async () => {
    expect(await platform((tx) => capOf(tx, org.orgId))).toBe(20)
    expect(await platform((tx) => capOf(tx, capped))).toBe(5)
    // An account made after it gets the server's allowance.
    expect(await platform((tx) => capOf(tx, later))).toBe(0.5)
  })

  it('keeps its saved models and its background AI, while a new account runs on the cheap model with them off', async () => {
    expect(await platform((tx) => aiTierOf(tx, org.orgId))).toBe('full')
    expect(await platform((tx) => aiTierOf(tx, capped))).toBe('full')
    expect((await platform((tx) => modelChoices(tx, org.orgId))).synthesis).toBe('anthropic/claude-sonnet-5.5')
    expect(heavyAiRefusal('enrichment', await platform((tx) => aiTierOf(tx, org.orgId)))).toBeNull()

    expect(await platform((tx) => aiTierOf(tx, later))).toBe('free')
    expect((await platform((tx) => modelChoices(tx, later))).synthesis).toBe('anthropic/claude-haiku-5.5')
    expect(heavyAiRefusal('enrichment', await platform((tx) => aiTierOf(tx, later)))).toMatch(/is off for free accounts/)
  })

  it('lets its owner set the cap up to the old $100 as before, lower it to the free allowance and raise it back, keeping the tier', async () => {
    await platform((tx) => setCap(tx, org.orgId, 25, org.userId))
    expect(await platform((tx) => capOf(tx, org.orgId))).toBe(25)
    await platform((tx) => setCap(tx, org.orgId, 0.5, org.userId))
    expect(await platform((tx) => capOf(tx, org.orgId))).toBe(0.5)
    await platform((tx) => setCap(tx, org.orgId, 100, org.userId))
    expect(await platform((tx) => capOf(tx, org.orgId))).toBe(100)
    await expect(platform((tx) => setCap(tx, org.orgId, 101, org.userId))).rejects.toThrow('A monthly AI cap is at most $100.00 on this server.')
    expect(await platform((tx) => aiTierOf(tx, org.orgId))).toBe('full')
    // A new account is held to the free allowance.
    await expect(platform((tx) => setCap(tx, later, 1, org.userId))).rejects.toThrow('The AI allowance for free accounts is $0.50 a month, so the cap can be at most that.')
  })
})
