// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AI_ALLOWANCE, DEFAULT_AI_ALLOWANCE, configureAiAllowance, heavyAiRefusal } from './allowance.js'

describe('the AI allowance every account gets', () => {
  // The default allowance, as an unconfigured server has it.
  beforeEach(() => configureAiAllowance({}))
  afterEach(() => configureAiAllowance({}))

  it('is $20 a month, up to $100, on every model unless the operator sets another, such as the free one', () => {
    expect(configureAiAllowance({})).toEqual({ monthlyUsd: 20, maxMonthlyUsd: 100, tier: 'full' })
    expect(AI_ALLOWANCE).toEqual(DEFAULT_AI_ALLOWANCE)
    configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '0.50', DOCKET_AI_TIER: 'free' })
    // The maximum follows the allowance when it is set.
    expect(AI_ALLOWANCE).toEqual({ monthlyUsd: 0.5, maxMonthlyUsd: 0.5, tier: 'free' })
    configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '2', DOCKET_AI_MAX_MONTHLY_USD: '5' })
    expect(AI_ALLOWANCE).toEqual({ monthlyUsd: 2, maxMonthlyUsd: 5, tier: 'full' })
    configureAiAllowance({ DOCKET_AI_TIER: '' })
    expect(AI_ALLOWANCE).toEqual(DEFAULT_AI_ALLOWANCE)
  })

  it('refuses a value it cannot use, so the server does not start on it', () => {
    expect(() => configureAiAllowance({ DOCKET_AI_MONTHLY_USD: 'lots' })).toThrow(/DOCKET_AI_MONTHLY_USD is an amount in US dollars/)
    expect(() => configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '-1' })).toThrow(/DOCKET_AI_MONTHLY_USD/)
    expect(() => configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '5', DOCKET_AI_MAX_MONTHLY_USD: '1' })).toThrow(/at least DOCKET_AI_MONTHLY_USD/)
    expect(() => configureAiAllowance({ DOCKET_AI_TIER: 'gold' })).toThrow(/DOCKET_AI_TIER is free or full/)
  })

  it('says in plain words why enrichment and cognee are off on the free tier, and nothing on the full one', () => {
    configureAiAllowance({ DOCKET_AI_MONTHLY_USD: '0.50', DOCKET_AI_TIER: 'free' })
    expect(heavyAiRefusal('enrichment', 'free')).toBe(
      'Enrichment (and the consolidation that follows it) is off for free accounts: it runs AI in the background, more than the free allowance of $0.50 a month covers.',
    )
    expect(heavyAiRefusal('cognee', 'free')).toMatch(/^cognee is off for free accounts/)
    expect(heavyAiRefusal('enrichment', 'full')).toBeNull()
    expect(heavyAiRefusal('cognee', 'full')).toBeNull()
  })
})
