import { describe, expect, it } from 'vitest'

/**
 * `@chrisjowen/docket-server/auth` is the scope and role vocabulary on its
 * own, for code that runs in a browser. It is the root entry's vocabulary,
 * not a copy: every value it exports is the one the root entry exports.
 * Whether it bundles for the browser is test/auth-entry.e2e.test.ts.
 */

describe('the ./auth entry', () => {
  it('exports the vocabulary the root entry does, unchanged', async () => {
    const auth = await import('../src/auth/index.js')
    const root = await import('../src/index.js')
    for (const name of Object.keys(auth) as Array<keyof typeof auth>) {
      expect(root[name as keyof typeof root]).toBe(auth[name])
    }
    expect(Object.keys(auth).sort()).toEqual([
      'GRANTS_NOTHING',
      'ROLES',
      'SCOPES',
      'SCOPE_LABELS',
      'checkScope',
      'effectiveScopes',
      'impliedScopes',
      'isRole',
      'isScope',
      'parseScopeString',
      'roleScopes',
      'unionScopes'
    ])
  })
})
