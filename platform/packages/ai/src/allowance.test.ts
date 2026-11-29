// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AI_ALLOWANCE, FREE_AI_ALLOWANCE, configureAiAllowance, heavyAiRefusal } from './allowance.js'

describe('the AI allowance every account gets', () => {
  // The free allowance, as an unconfigured server has it (the suite's setup raises it).
  beforeEach(() => configureAiAllowance({}))
  afterEach(() => configureAiAllowance({}))

  it('is $0.50 a month on the cheap model, with the background AI off, unless the operator says otherwise', () => {
    expect(configureAiAllowance({})).toEqual({ monthlyUsd: 0.5, maxMonthlyUsd: 0.5, tier: 'free' })
    expect(AI_ALLOWANCE).toEqual(FREE_AI_ALLOWANCE)
    configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '20', DOCKET_AI_MAX_MONTHLY_USD: '100', DOCKET_AI_TIER: 'full' })
    expect(AI_ALLOWANCE).toEqual({ monthlyUsd: 20, maxMonthlyUsd: 100, tier: 'full' })
    // The maximum follows the allowance unless it is set too.
    configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '2' })
    expect(AI_ALLOWANCE).toEqual({ monthlyUsd: 2, maxMonthlyUsd: 2, tier: 'free' })
  })

  it('refuses a value it cannot use, so the server does not start on it', () => {
    expect(() => configureAiAllowance({ DOCKET_AI_MONTHLY_USD: 'lots' })).toThrow(/DOCKET_AI_MONTHLY_USD is an amount in US dollars/)
    expect(() => configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '-1' })).toThrow(/DOCKET_AI_MONTHLY_USD/)
    expect(() => configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '5', DOCKET_AI_MAX_MONTHLY_USD: '1' })).toThrow(/at least DOCKET_AI_MONTHLY_USD/)
    expect(() => configureAiAllowance({ DOCKET_AI_TIER: 'gold' })).toThrow(/DOCKET_AI_TIER is free or full/)
  })

  it('says in plain words why enrichment and cognee are off on the free tier, and nothing on the full one', () => {
    expect(heavyAiRefusal('enrichment')).toBe(
      'Enrichment (and the consolidation that follows it) is off for free accounts: it runs AI in the background, more than the free allowance of $0.50 a month covers.',
    )
    expect(heavyAiRefusal('cognee')).toMatch(/^cognee is off for free accounts/)
    configureAiAllowance({ DOCKET_AI_TIER: 'full' })
    expect(heavyAiRefusal('enrichment')).toBeNull()
    expect(heavyAiRefusal('cognee')).toBeNull()
  })
})
