// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'

import { personalSlugBase } from './personal.js'

describe('a personal account’s address', () => {
  it('is the GitHub (or local) login when the person has a handle', () => {
    expect(personalSlugBase({ login: 'sam-rivera', emails: ['sam@example.com'], handle: true })).toBe('sam-rivera')
    expect(personalSlugBase({ login: 'Octo_Cat', emails: [], handle: true })).toBe('octo-cat')
  })

  it('comes from the email name for an identity with no handle (OIDC: jo.okta)', () => {
    expect(personalSlugBase({ login: 'jo.okta', emails: ['Jo.Bloggs+news@corp.example'], handle: false })).toBe('jo-bloggs-news')
    expect(personalSlugBase({ login: 'jo.okta', emails: [], handle: false })).toBe('jo')
  })

  it('is always a valid, unreserved address', () => {
    expect(personalSlugBase({ login: 'x', emails: [], handle: true })).toBe('x-docket')
    expect(personalSlugBase({ login: 'admin', emails: [], handle: true })).toBe('admin-docket')
    expect(personalSlugBase({ login: '___', emails: [], handle: true })).toBe('my-docket')
    expect(personalSlugBase({ login: 'a'.repeat(60), emails: [], handle: true })).toHaveLength(34)
  })
})
