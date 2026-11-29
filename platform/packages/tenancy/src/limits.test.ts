// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DEFAULT_LIMITS, LIMITS, LIMIT_MESSAGES, configureLimits } from './limits.js'

describe('the limits every account is held to', () => {
  // The defaults, as an unconfigured server has them.
  beforeEach(() => configureLimits({}))
  afterEach(() => configureLimits({}))

  it('are the limits an upgraded server had unless the operator sets others: 5 dockets of up to 10,000 documents, 25 seats, 8 accounts', () => {
    expect(configureLimits({})).toMatchObject({ orgs: 8, accountsPerPerson: null, membersPerOrg: 25, workspacesPerOrg: 5, documentsPerWorkspace: 10_000 })
    expect(LIMITS).toEqual(DEFAULT_LIMITS)
    // The free limits, set by the operator.
    configureLimits({ DOCKET_ACCOUNT_SEATS: '3', DOCKET_ACCOUNT_DOCKETS: '1', DOCKET_DOCUMENTS_PER_DOCKET: '1000' })
    expect(LIMITS).toMatchObject({ orgs: 8, membersPerOrg: 3, workspacesPerOrg: 1, documentsPerWorkspace: 1000 })
    // A variable left unset or empty is the default again.
    configureLimits({ DOCKET_ACCOUNT_SEATS: '' })
    expect(LIMITS).toEqual(DEFAULT_LIMITS)
  })

  it('hold 200 accounts, one to each person, only where sign-up is open', () => {
    expect(configureLimits({ DOCKET_SIGNUP: 'open' })).toMatchObject({ orgs: 200, accountsPerPerson: 1, membersPerOrg: 25, workspacesPerOrg: 5 })
    expect(configureLimits({ DOCKET_SIGNUP: 'open', DOCKET_BETA_ORG_LIMIT: '50', DOCKET_ACCOUNTS_PER_PERSON: '2' })).toMatchObject({ orgs: 50, accountsPerPerson: 2 })
    expect(configureLimits({ DOCKET_SIGNUP: 'invite-only' })).toMatchObject({ orgs: 8, accountsPerPerson: null })
  })

  it('refuses a limit it cannot use, so the server does not start on it', () => {
    for (const value of ['0', '-3', '2.5', 'many']) {
      expect(() => configureLimits({ DOCKET_ACCOUNT_SEATS: value }), value).toThrow(/DOCKET_ACCOUNT_SEATS must be a whole number of 1 or more/)
    }
    expect(LIMITS).toEqual(DEFAULT_LIMITS)
  })

  it('says which limit was hit and what makes room, in plain words', () => {
    expect(LIMIT_MESSAGES.dockets(1)).toBe('This account is at its limit of 1 docket. Delete one to make room for another.')
    expect(LIMIT_MESSAGES.documents(1000)).toBe('This docket is at its limit of 1,000 documents. Retire some to make room for more.')
    expect(LIMIT_MESSAGES.owned(1)).toBe('Each person may own 1 account here, and you already own one. Delete one first, or ask someone to invite you to theirs instead.')
  })
})
