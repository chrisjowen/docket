import { describe, expect, it } from 'vitest'

import { API_VERSION, OPERATIONS, compatible, matchOperation, openApiDocument, operation, pathOf, type Operation } from './index.js'

const all = OPERATIONS as readonly Operation[]

describe('the /api/v1 operations', () => {
  it('have unique ids and unique method and path pairs', () => {
    expect(new Set(all.map((each) => each.id)).size).toBe(all.length)
    expect(new Set(all.map((each) => `${each.method} ${each.path}`)).size).toBe(all.length)
  })

  it('name every path parameter in their params schema, and only those', () => {
    for (const each of all) {
      const named = [...each.path.matchAll(/\{(\w+)\}/g)].map((found) => found[1])
      expect(Object.keys(each.params?.shape ?? {}).sort(), each.id).toEqual(named.sort())
    }
  })

  it('are read-only exactly when they are GETs, and a body only on writes', () => {
    for (const each of all) {
      expect(each.readOnly, each.id).toBe(each.method === 'GET')
      if (each.method === 'GET' || each.method === 'DELETE') expect(each.body, each.id).toBeUndefined()
      // No body: 204, unless the answer is a stream.
      expect(each.status === 204, each.id).toBe(each.response === null && !each.stream)
    }
  })

  it('never mint a token over MCP, and only management calls become MCP tools', () => {
    for (const each of all.filter((candidate) => candidate.mcpTool)) {
      expect(each.mcpTool).toMatch(/^admin_/)
      expect(each.id).not.toMatch(/tokens/)
    }
  })

  it('keep minting a personal token, making an account and the operator console to a browser session', () => {
    expect(operation('me.tokens.create').auth).toEqual(['session'])
    expect(operation('accounts.create').auth).toEqual(['session'])
    expect(operation('operator.accounts.list').auth).toEqual(['session'])
    expect(operation('operator.accounts.update')).toMatchObject({ auth: ['session'], needs: { capability: 'operator' } })
    expect(operation('operator.accounts.update').mcpTool).toBeUndefined()
  })

  it('return an invite link only where one is made, never in a list', () => {
    const link = { link: 'https://docket.example/invite/dki_x' }
    expect(operation('invites.create').response?.safeParse({}).success).toBe(false)
    expect(Object.keys((operation('invites.create').response as unknown as { shape: object }).shape)).toContain('link')
    expect(Object.keys((operation('invites.resend').response as unknown as { shape: object }).shape)).toContain('link')
    const listed = (operation('invites.list').response as unknown as { shape: { invites: { element: { shape: object } } } }).shape.invites.element.shape
    expect(Object.keys(listed)).not.toContain(Object.keys(link)[0])
  })

  it('match a request to its operation, its path parameters, or the methods the path takes', () => {
    expect(matchOperation('GET', '/api/v1/accounts/acme/grants')).toMatchObject({ operation: { id: 'grants.list' }, params: { acct: 'acme' } })
    expect(matchOperation('DELETE', '/api/v1/accounts/acme/system-accounts/s1/tokens/tok_1')).toMatchObject({
      operation: { id: 'system-accounts.tokens.revoke' },
      params: { acct: 'acme', id: 's1', token: 'tok_1' },
    })
    expect(matchOperation('POST', '/api/v1/accounts/acme/usage')).toEqual({ allowed: ['GET'] })
    expect(matchOperation('GET', '/api/v1/nowhere')).toBeNull()
    // A literal segment wins over a parameter, whichever the definition lists first.
    expect(matchOperation('GET', '/api/v1/accounts/acme/system-accounts/overview')).toMatchObject({ operation: { id: 'system-accounts.overview' } })
    expect(matchOperation('GET', '/api/v1/accounts/acme/system-accounts/s1')).toMatchObject({ operation: { id: 'system-accounts.get' }, params: { id: 's1' } })
    expect(pathOf(operation('dockets.get'), { acct: 'acme', docket: 'pay ments' })).toBe('/api/v1/accounts/acme/dockets/pay%20ments')
  })

  it('validate bodies and queries with their schemas', () => {
    expect(operation('grants.create').body?.safeParse({ who: 'sam', place: 'docket:payments', role: 'writer', add: ['publish'] }).success).toBe(true)
    expect(operation('grants.create').body?.safeParse({ who: 'sam', place: 'docket:Pay', role: 'writer' }).success).toBe(false)
    expect(operation('grants.create').body?.safeParse({ who: 'sam', place: 'account', role: 'writer', add: ['fly'] }).success).toBe(false)
    expect(operation('audit.list').query?.safeParse({ limit: '20' })).toMatchObject({ success: true, data: { limit: 20 } })
  })

  it("match the web UI's own reads beside the operations they sit under", () => {
    expect(matchOperation('GET', '/api/v1/accounts/acme/navigation')).toMatchObject({ operation: { id: 'accounts.navigation' } })
    expect(matchOperation('GET', '/api/v1/accounts/acme/access/who')).toMatchObject({ operation: { id: 'access.who' } })
    expect(matchOperation('GET', '/api/v1/accounts/acme/access')).toMatchObject({ operation: { id: 'access.explain' } })
    expect(matchOperation('GET', '/api/v1/accounts/acme/dockets/payments/summary')).toMatchObject({ operation: { id: 'dockets.summary' }, params: { docket: 'payments' } })
    expect(operation('accounts.search').query?.safeParse({ q: 'orders', ws: 'payments,platform' }).success).toBe(true)
  })

  it("read and change each place's settings, a space's and a docket's also as admin_update_settings, and take a provider key only off MCP", () => {
    expect(matchOperation('PATCH', '/api/v1/accounts/acme/settings')).toMatchObject({ operation: { id: 'accounts.settings.update' } })
    expect(matchOperation('GET', '/api/v1/accounts/acme/spaces/eng/settings')).toMatchObject({ operation: { id: 'spaces.settings.get' }, params: { space: 'eng' } })
    expect(matchOperation('PATCH', '/api/v1/accounts/acme/dockets/payments/settings')).toMatchObject({ operation: { id: 'dockets.settings.update' }, params: { docket: 'payments' } })
    expect(all.filter((each) => each.mcpTool === 'admin_update_settings').map((each) => each.id).sort()).toEqual(['dockets.settings.update', 'spaces.settings.update'])
    for (const id of ['accounts.settings.update', 'spaces.settings.update', 'dockets.settings.update', 'spaces.update'] as const) {
      expect(operation(id).needs.capability, id).toBe('settings')
    }
    // A key travels only on the space's own PATCH, which no MCP tool makes.
    const keyed = all.filter((each) => each.body && 'ai_key' in each.body.shape)
    expect(keyed.map((each) => each.id)).toEqual(['spaces.update'])
    expect(keyed.every((each) => !each.mcpTool)).toBe(true)
    // A setting sent to a place that has none is refused, never quietly dropped.
    expect(operation('dockets.settings.update').body?.safeParse({ slice_usd: 1 }).success).toBe(false)
    expect(operation('spaces.settings.update').body?.safeParse({ enrichment: { enabled: true } }).success).toBe(false)
    expect(operation('spaces.settings.update').body?.safeParse({ models: { synthesis: null }, allowed: { cypher: ['a/b'] }, slice_usd: 4 }).success).toBe(true)
    expect(operation('dockets.settings.update').body?.safeParse({ cognee: { floor: 2 } }).success).toBe(false)
    expect(operation('spaces.update').body?.safeParse({ ai_key: { provider: 'mistral', key: 'x' } }).success).toBe(false)
  })

  it('fit a client to a server of the same major version and no older minor', () => {
    expect(API_VERSION).toMatch(/^\d+\.\d+$/)
    expect(compatible('1.0', '1.1')).toBe(true)
    expect(compatible('1.1', '1.1')).toBe(true)
    expect(compatible('1.2', '1.1')).toBe(false)
    expect(compatible('1.0', '2.0')).toBe(false)
    expect(openApiDocument().info.version).toBe(API_VERSION)
  })

  it('generate an OpenAPI document with each operation’s credentials, capability and errors', () => {
    const document = openApiDocument('https://docket.example')
    const grants = document.paths['/api/v1/accounts/{acct}/grants'] as Record<string, Record<string, unknown>>
    expect(grants.post).toMatchObject({
      operationId: 'grants.create',
      security: [{ session: [] }, { bearer: [] }, { oauth: [] }],
      'x-docket-needs': { capability: 'access', on: 'place' },
      'x-docket-read-only': false,
      'x-docket-mcp-tool': 'admin_set_access',
    })
    expect(Object.keys(grants.post?.responses as object)).toEqual(expect.arrayContaining(['201', '400', '401', '403', '404', '409']))
    expect(JSON.parse(JSON.stringify(document))).toEqual(document)
  })
})
