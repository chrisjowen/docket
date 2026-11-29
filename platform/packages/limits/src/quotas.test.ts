// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'

import { rateLimiter } from './limiter.js'
import { RATE_LIMITS, emailRequestLimits, passwordLimits } from './quotas.js'
import { memoryBucketStore } from './token-bucket.js'

describe('sign-in limits', () => {
  it('count a password attempt against its login from its client address, the login everywhere, and the address', () => {
    expect(passwordLimits('Jo.Bloggs').map((limit) => limit.key)).toEqual(['password:jo.bloggs', 'password-login:jo.bloggs'])
    expect(passwordLimits('email:Ada@example.com', '192.0.2.1')).toEqual([
      expect.objectContaining({ scope: 'login', key: 'password:email:ada@example.com:192.0.2.1', rule: RATE_LIMITS.passwordPerLogin }),
      expect.objectContaining({ scope: 'login', key: 'password-login:email:ada@example.com', rule: RATE_LIMITS.passwordPerLoginCeiling }),
      expect.objectContaining({ scope: 'address', key: 'password-address:192.0.2.1', rule: RATE_LIMITS.passwordPerAddress }),
    ])
  })

  it('never let wrong passwords from one address lock the login out from another, while bounding guesses from many', async () => {
    let now = 0
    const limiter = rateLimiter({ store: memoryBucketStore({ now: () => now }), now: () => now })
    const attempt = (address: string) => limiter.check(passwordLimits('email:ada@example.com', address))
    for (let i = 0; i < 10; i++) expect((await attempt('192.0.2.1')).allowed).toBe(true)
    expect(await attempt('192.0.2.1')).toMatchObject({ allowed: false, limit: { key: 'password:email:ada@example.com:192.0.2.1' } })
    expect((await attempt('198.51.100.2')).allowed).toBe(true)
    // From many addresses, the login's ceiling: 100, counting the 11 allowed above.
    let allowed = 11
    for (let i = 0; allowed < 100; i++) if ((await attempt(`203.0.113.${i}`)).allowed) allowed++
    expect(await attempt('203.0.113.250')).toMatchObject({ allowed: false, limit: { key: 'password-login:email:ada@example.com' } })
  })

  it('never let wrong passwords from two addresses lock the login out from a third', async () => {
    const now = 0
    const limiter = rateLimiter({ store: memoryBucketStore({ now: () => now }), now: () => now })
    const attempt = (address: string) => limiter.check(passwordLimits('email:ada@example.com', address))
    for (const address of ['192.0.2.1', '198.51.100.2']) {
      for (let i = 0; i < 10; i++) expect((await attempt(address)).allowed).toBe(true)
      expect((await attempt(address)).allowed).toBe(false)
    }
    expect((await attempt('203.0.113.3')).allowed).toBe(true)
  })

  it('count a sign-up or reset against the mailbox it emails, shared by both, and the address asking, by kind', () => {
    const signup = emailRequestLimits('signup', 'Ada@Example.com', '192.0.2.1')
    const reset = emailRequestLimits('reset', 'ada@example.com', '192.0.2.1')
    expect(signup[0]?.key).toBe('email:ada@example.com')
    expect(reset[0]?.key).toBe(signup[0]?.key)
    expect(signup[1]?.key).toBe('email-signup:192.0.2.1')
    expect(reset[1]?.key).toBe('email-reset:192.0.2.1')
    expect(emailRequestLimits('signup', 'ada@example.com', null)).toHaveLength(1)
  })

  it('let three emails go to one mailbox, then one every 20 minutes', async () => {
    let now = 0
    const limiter = rateLimiter({ store: memoryBucketStore({ now: () => now }), now: () => now })
    const send = () => limiter.check(emailRequestLimits('signup', 'ada@example.com', null))
    for (let i = 0; i < 3; i++) expect((await send()).allowed).toBe(true)
    const refused = await send()
    expect(refused).toMatchObject({ allowed: false, limit: { scope: 'email' } })
    now += 20 * 60 * 1000 + 1000
    expect((await send()).allowed).toBe(true)
    expect((await send()).allowed).toBe(false)
  })
})
