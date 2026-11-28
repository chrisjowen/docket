// SPDX-License-Identifier: AGPL-3.0-only
import { CAPABILITIES as WIRE_CAPABILITIES, OPERATIONS, type Operation } from '@docket/api'
import { CAPABILITIES } from '@docket/platform-tenancy'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../runtime', () => ({ getRuntime: () => ({}) }))
const { HANDLERS } = await import('./handlers')
const { PUBLIC_HANDLERS } = await import('./auth')
const { JOINING_PUBLIC_HANDLERS } = await import('./joining')

describe('the server against the published /api/v1 definition', () => {
  it('speaks the same capabilities as the resolver', () => {
    expect([...WIRE_CAPABILITIES]).toEqual([...CAPABILITIES])
  })

  it('answers every operation the definition lists, and nothing it does not', () => {
    const operations = OPERATIONS as readonly Operation[]
    // An operation that takes no credential (signing in) is answered before anyone is authenticated, by its own map.
    const credentialed = operations.filter((each) => each.auth.length > 0).map((each) => each.id).sort()
    const open = operations.filter((each) => each.auth.length === 0).map((each) => each.id).sort()
    expect(Object.keys(HANDLERS).sort()).toEqual(credentialed)
    expect(Object.keys({ ...PUBLIC_HANDLERS, ...JOINING_PUBLIC_HANDLERS }).sort()).toEqual(open)
  })
})
