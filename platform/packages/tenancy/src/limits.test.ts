// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { FREE_LIMITS, LIMITS, LIMIT_MESSAGES, configureLimits } from './limits.js'

describe('the limits every account is held to', () => {
  // The free limits, as an unconfigured server has them (the suite's setup raises them).
  beforeEach(() => configureLimits({}))
  afterEach(() => configureLimits({}))

  it('are the free limits unless the operator sets others: one docket of up to 1,000 documents, 3 seats, 200 accounts', () => {
    expect(configureLimits({})).toMatchObject({ orgs: 200, accountsPerPerson: 1, membersPerOrg: 3, workspacesPerOrg: 1, documentsPerWorkspace: 1000 })
    expect(LIMITS).toEqual(FREE_LIMITS)
    configureLimits({ DOCKET_BETA_ORG_LIMIT: '8', DOCKET_ACCOUNT_SEATS: '25', DOCKET_ACCOUNT_DOCKETS: '5', DOCKET_DOCUMENTS_PER_DOCKET: '10000' })
    expect(LIMITS).toMatchObject({ orgs: 8, membersPerOrg: 25, workspacesPerOrg: 5, documentsPerWorkspace: 10_000 })
    // A variable left unset or empty is the free limit again.
    configureLimits({ DOCKET_ACCOUNT_SEATS: '' })
    expect(LIMITS).toEqual(FREE_LIMITS)
  })

  it('refuses a limit it cannot use, so the server does not start on it', () => {
    for (const value of ['0', '-3', '2.5', 'many']) {
      expect(() => configureLimits({ DOCKET_ACCOUNT_SEATS: value }), value).toThrow(/DOCKET_ACCOUNT_SEATS must be a whole number of 1 or more/)
    }
    expect(LIMITS).toEqual(FREE_LIMITS)
  })

  it('says which limit was hit and what makes room, in plain words', () => {
    expect(LIMIT_MESSAGES.dockets(1)).toBe('This account is at its limit of 1 docket. Delete one to make room for another.')
    expect(LIMIT_MESSAGES.documents(1000)).toBe('This docket is at its limit of 1,000 documents. Retire some to make room for more.')
    expect(LIMIT_MESSAGES.owned(1)).toBe('Each person may own 1 account here, and you already own one. Delete one first, or ask someone to invite you to theirs instead.')
  })
})
