// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'

import { rateLimiter } from './limiter.js'
import { RATE_LIMITS, emailRequestLimits, passwordLimits } from './quotas.js'
import { memoryBucketStore } from './token-bucket.js'

describe('sign-in limits', () => {
  it('count a password attempt against its login and, given one, its client address', () => {
    expect(passwordLimits('Jo.Bloggs').map((limit) => limit.key)).toEqual(['password:jo.bloggs'])
    expect(passwordLimits('email:ada@example.com', '192.0.2.1')).toEqual([
      expect.objectContaining({ scope: 'login', key: 'password:email:ada@example.com', rule: RATE_LIMITS.passwordPerLogin }),
      expect.objectContaining({ scope: 'address', key: 'password-address:192.0.2.1', rule: RATE_LIMITS.passwordPerAddress }),
    ])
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
