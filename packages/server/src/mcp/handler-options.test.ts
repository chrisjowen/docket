import type { CanonicalSource, Tool } from '@chrisjowen/docket'
import { describe, expect, it, vi } from 'vitest'

import { GRANTS_NOTHING } from '../auth/effective.js'
import type { Role } from '../auth/roles.js'
import type { Scope } from '../auth/scopes.js'
import type { AuditEventInput, AuditSink, Authorizer, Located, Principal, ReceivedMessage, ResourceResolver, StoreContext, StoreRunner } from '../ports.js'
import type { ServerTool, ToolContext } from './context.js'
import { DENIED, EMPTY_ACCOUNT, EMPTY_ACCOUNT_CALL, EMPTY_LIST_TOOL, MAX_BODY_BYTES, PROTOCOL_VERSIONS, handleMcp, type McpHandlerOptions } from './handler.js'
import type { QueryClient } from './query.js'
import { SERVER_INSTRUCTIONS } from './tools/index.js'

/*
 * The handler's options for a deployment that grants per workspace and
 * chooses the workspace from the message (Docket Cloud's account and personal
 * endpoints). Every option absent is 0.14.0's behaviour: handler.test.ts and
 * handler-0.14.test.ts hold that.
 */

const RESOURCE = { url: 'https://docket.test/mcp/platform', workspaceId: 'ws1' }
const ALL: Scope[] = ['docket:read', 'docket:write', 'ontology:read', 'ontology:propose', 'ontology:write']

const principal = (scopes: Scope[] = ALL, workspaceId = 'ws1'): Principal => ({ subject: 'u-alice', workspaceId, scopes, actor: 'token:alice', actsFor: 'alice' })

/** A read tool and a write tool that record the context they ran with. */
function fakeTools(seen: { contexts: ToolContext[]; roles: (Role | null)[] }) {
  return (context: ToolContext): ServerTool[] => {
    seen.contexts.push(context)
    const read: Tool = {
      definition: { name: 'docket_search', description: 'Search.', inputSchema: { type: 'object' } },
      call: async () => ({ content: [{ type: 'text', text: 'found' }] })
    }
    const write: Tool = {
      definition: { name: 'docket_remember', description: 'Remember.', inputSchema: { type: 'object' } },
      call: async () => {
        seen.roles.push(await context.role())
        return { content: [{ type: 'text', text: 'remembered' }] }
      }
    }
    return [
      { scope: 'docket:read', tool: read },
      { scope: 'docket:write', tool: write }
    ]
  }
}

function setup(overrides: Partial<McpHandlerOptions> = {}, role: Role | null = 'viewer') {
  const events: { ctx: StoreContext | null; event: AuditEventInput }[] = []
  const sink: AuditSink = { record: vi.fn(async (ctx, event) => void events.push({ ctx, event })) }
  const refused = { blocked: vi.fn(() => null), record: vi.fn(async () => undefined) }
  const resolve = vi.fn(async (bearer: string) => (bearer === 'token-valid' ? principal() : null))
  const seen = { contexts: [] as ToolContext[], roles: [] as (Role | null)[] }
  const authorizer = { role: vi.fn(async () => role), ontologyWriters: vi.fn(async () => ['owner'] as Role[]) }
  const options: McpHandlerOptions = {
    resourceUrl: RESOURCE.url,
    resource: RESOURCE,
    authenticator: { resolve },
    authorizer,
    audit: () => sink,
    store: () => ({ run: vi.fn() }),
    query: () => ({ search: vi.fn(), ask: vi.fn() }),
    links: () => ({ viewer: 'https://docket.test/w/platform/graph', ontologyHistory: 'https://docket.test/w/platform/ontology/history' }),
    tools: fakeTools(seen),
    refusedCredentials: refused,
    requestId: 'req-1',
    ...overrides
  }
  const post = (body: unknown, init: { token?: string; headers?: Record<string, string> } = {}) =>
    handleMcp(
      new Request(RESOURCE.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${init.token ?? 'token-valid'}`, ...init.headers },
        body: typeof body === 'string' ? body : JSON.stringify(body)
      }),
      options
    )
  return { post, events, refused, resolve, seen, authorizer, options }
}

const rpc = (method: string, params?: unknown) => ({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) })
const toolNames = async (response: Response) => ((await response.json()) as { result: { tools: { name: string }[] } }).result.tools.map((tool) => tool.name)

describe('allowedScopes (G1)', () => {
  it('replaces the role’s scopes: role and ontologyWriters are not read for scopes, and a viewer granted Write writes', async () => {
    const { post, seen } = setup()
    const authorizer = {
      role: vi.fn(async (): Promise<Role | null> => 'viewer'),
      ontologyWriters: vi.fn(async (): Promise<Role[]> => ['owner']),
      allowedScopes: vi.fn(async () => ['docket:read', 'docket:write'] as Scope[])
    }
    const listed = await setup({ authorizer }).post(rpc('tools/list'))
    expect(await toolNames(listed)).toEqual(['docket_search', 'docket_remember'])
    expect(authorizer.role).not.toHaveBeenCalled()

    const run = setup({ authorizer })
    const written = await run.post(rpc('tools/call', { name: 'docket_remember', arguments: {} }))
    expect(written.status).toBe(200)
    expect(((await written.json()) as { result: { content: { text: string }[] } }).result.content[0]?.text).toBe('remembered')
    // role() is read once, by the tool through ToolContext.role(), and still answers the org role.
    expect(run.seen.roles).toEqual(['viewer'])
    expect(authorizer.role).toHaveBeenCalledTimes(1)
    expect(authorizer.ontologyWriters).not.toHaveBeenCalled()
    expect(authorizer.allowedScopes).toHaveBeenCalledTimes(2)

    // Without it, the same viewer is held to its role.
    expect((await post(rpc('tools/call', { name: 'docket_remember', arguments: {} }))).status).toBe(403)
    expect(seen.roles).toEqual([])
  })

  it('intersects with the credential’s scopes', async () => {
    const allowedScopes = vi.fn(async () => ALL)
    const { post, authorizer } = setup({ authenticator: { resolve: async () => principal(['docket:read']) } })
    const narrowed = setup({ authenticator: { resolve: async () => principal(['docket:read']) }, authorizer: { ...authorizer, allowedScopes } })
    expect(await toolNames(await narrowed.post(rpc('tools/list')))).toEqual(['docket_search'])
    expect((await narrowed.post(rpc('tools/call', { name: 'docket_remember', arguments: {} }))).status).toBe(403)
    expect((await post(rpc('tools/list'))).status).toBe(200)
  })

  it('refuses an empty grant with 401, in the deployment’s words when it has them', async () => {
    const allowedScopes = vi.fn(async () => [] as Scope[])
    const { post, events, authorizer } = setup({}, 'owner')
    const refused = setup({ authorizer: { ...authorizer, allowedScopes } }, 'owner')
    const response = await refused.post(rpc('tools/list'))
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'invalid_token', error_description: GRANTS_NOTHING })
    expect(refused.events.map(({ event }) => [event.action, event.outcome])).toEqual([['mcp.auth', 'denied']])

    const worded = setup({ authorizer: { ...authorizer, allowedScopes }, wording: { grantsNothing: 'This credential no longer grants anything in this workspace.' } })
    expect(await (await worded.post(rpc('tools/list'))).json()).toEqual({ error: 'invalid_token', error_description: 'This credential no longer grants anything in this workspace.' })
    expect((await post(rpc('tools/list'))).status).toBe(200)
    expect(events).toHaveLength(1)
  })

  it('is asked on every request, never cached: a lowered grant narrows the live credential from its next call', async () => {
    let grant: Scope[] = ['docket:read', 'docket:write']
    const allowedScopes = vi.fn(async (p: Principal) => (p.workspaceId === 'ws1' ? grant : []))
    const { authorizer } = setup()
    const run = setup({ authorizer: { ...authorizer, allowedScopes } })
    expect((await run.post(rpc('tools/call', { name: 'docket_remember', arguments: {} }))).status).toBe(200)
    grant = ['docket:read']
    expect((await run.post(rpc('tools/call', { name: 'docket_remember', arguments: {} }))).status).toBe(403)
    grant = []
    expect((await run.post(rpc('tools/list'))).status).toBe(401)
    expect(allowedScopes).toHaveBeenCalledTimes(3)
  })
})

describe('refusal wording (G2)', () => {
  it('words a credential that reaches nothing here as the deployment says, docket’s words by default', async () => {
    const { post } = setup()
    expect(await (await post(rpc('tools/list'), { token: 'token-other' })).json()).toEqual({ error: 'invalid_token', error_description: DENIED })
    const worded = setup({ wording: { denied: 'This token is not valid for this account or its dockets.' } })
    const response = await worded.post(rpc('tools/list'), { token: 'token-other' })
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'invalid_token', error_description: 'This token is not valid for this account or its dockets.' })
    expect(response.headers.get('www-authenticate')).toContain('error_description="This token is not valid for this account or its dockets."')
  })
})

describe('the request pipeline (G3)', () => {
  /** A chunked body: `chunks` pieces of `size` bytes, counting what was pulled and whether it was cancelled. */
  function streamed(chunks: number, size: number) {
    const state = { pulled: 0, cancelled: false }
    const chunk = new TextEncoder().encode('x'.repeat(size))
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (state.pulled >= chunks * size) return controller.close()
        state.pulled += size
        controller.enqueue(chunk)
      },
      cancel() {
        state.cancelled = true
      }
    }, { highWaterMark: 0 })
    return { body, state }
  }

  it('stops reading a chunked body past 1 MiB, cancels it and answers 413', async () => {
    const { options, events } = setup()
    const { body, state } = streamed(64, 64 * 1024)
    const response = await handleMcp(
      new Request(RESOURCE.url, { method: 'POST', headers: { authorization: 'Bearer token-valid' }, body, duplex: 'half' } as RequestInit),
      options
    )
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'The request is too large.' } })
    expect(state.cancelled).toBe(true)
    expect(state.pulled).toBeLessThan(2 * MAX_BODY_BYTES)
    expect(events.map(({ event }) => [event.action, event.outcome])).toEqual([['mcp.request', 'invalid']])
  })

  it('answers a declared length over 1 MiB with 413 without reading the body', async () => {
    const { options } = setup()
    const { body, state } = streamed(1, 16)
    const response = await handleMcp(
      new Request(RESOURCE.url, { method: 'POST', headers: { authorization: 'Bearer token-valid', 'content-length': String(MAX_BODY_BYTES + 1) }, body, duplex: 'half' } as RequestInit),
      options
    )
    expect(response.status).toBe(413)
    expect(state.pulled).toBe(0)
  })

  it('never reads the body of a credential that is live nowhere', async () => {
    const isLive = vi.fn(async (bearer: string) => bearer === 'token-valid')
    const { options, refused, resolve } = setup({ authenticator: { resolve: async () => principal(), isLive }, wording: { denied: 'Not here.' } })
    const { body, state } = streamed(1, 16)
    const response = await handleMcp(new Request(RESOURCE.url, { method: 'POST', headers: { authorization: 'Bearer token-dead' }, body, duplex: 'half' } as RequestInit), options)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'invalid_token', error_description: 'Not here.' })
    expect(state.pulled).toBe(0)
    expect(refused.record).toHaveBeenCalledWith('mcp.auth', 'denied')
    expect(resolve).not.toHaveBeenCalled()
    expect(isLive).toHaveBeenCalledWith('token-dead')
  })

  it('checks the protocol version before the rate limit with before-limit, and after the scopes by default', async () => {
    const limited = () => new Response('slow down', { status: 429 })
    const late = setup({ limiter: { check: vi.fn(async () => limited()) } })
    expect((await late.post(rpc('tools/list'), { headers: { 'mcp-protocol-version': '1999-01-01' } })).status).toBe(429)

    const early = setup({ limiter: { check: vi.fn(async () => limited()) }, protocolCheck: 'before-limit' })
    const response = await early.post(rpc('tools/list'), { headers: { 'mcp-protocol-version': '1999-01-01' } })
    expect(response.status).toBe(400)
    expect(early.events.map(({ event }) => [event.action, event.outcome])).toEqual([['mcp.protocol', 'invalid']])
    expect(early.options.limiter?.check).not.toHaveBeenCalled()

    // before-limit also puts it before the effective scopes: an unsupported version from a credential that grants nothing.
    const { authorizer } = setup()
    const nothing = setup({ protocolCheck: 'before-limit', authorizer: { ...authorizer, allowedScopes: async () => [] } })
    expect((await nothing.post(rpc('tools/list'), { headers: { 'mcp-protocol-version': '1999-01-01' } })).status).toBe(400)
    const after = setup({ authorizer: { ...authorizer, allowedScopes: async () => [] } })
    expect((await after.post(rpc('tools/list'), { headers: { 'mcp-protocol-version': '1999-01-01' } })).status).toBe(401)
  })
})

describe('choosing the workspace from the message (G4)', () => {
  /** A resolver over an account with workspaces a and b, choosing by the call's `docket` argument. */
  function account(workspaces: string[], seen: { messages: unknown[] } = { messages: [] }): ResourceResolver {
    return {
      locate: vi.fn(async (bearer: string, message: ReceivedMessage | null): Promise<Located | null> => {
        seen.messages.push(message)
        if (bearer !== 'token-valid') return null
        const p = principal(ALL, workspaces[0] ?? 'none')
        if (workspaces.length === 0) return { kind: 'empty', principal: p }
        const params = (message?.params ?? {}) as { arguments?: { docket?: string } }
        const named = params.arguments?.docket
        if (named && workspaces.includes(named)) return { kind: 'chosen', principal: { ...p, workspaceId: named } }
        return { kind: 'unchosen', principal: p, candidates: workspaces }
      })
    }
  }
  const grants = (byWorkspace: Record<string, Scope[]>): Authorizer => ({ role: async () => 'viewer', allowedScopes: async (p) => byWorkspace[p.workspaceId] ?? [] })

  it('hands the resolver the parsed message, and never asks the authenticator', async () => {
    const seen = { messages: [] as unknown[] }
    const run = setup({ resource: account(['a', 'b'], seen), authorizer: grants({ a: ['docket:read'], b: ['docket:read'] }) })
    await run.post(rpc('tools/call', { name: 'docket_search', arguments: { docket: 'b', query: 'x' } }))
    expect(seen.messages).toEqual([rpc('tools/call', { name: 'docket_search', arguments: { docket: 'b', query: 'x' } })])
    expect(run.resolve).not.toHaveBeenCalled()
    await run.post('not json')
    expect(seen.messages[1]).toBeNull()
  })

  it('runs a chosen call against its workspace, audited there', async () => {
    const run = setup({ resource: account(['a', 'b']), authorizer: grants({ a: ['docket:read'], b: ['docket:read', 'docket:write'] }) })
    const response = await run.post(rpc('tools/call', { name: 'docket_remember', arguments: { docket: 'b' } }))
    expect(response.status).toBe(200)
    expect(run.seen.contexts.map((context) => context.workspaceId)).toEqual(['b'])
    expect(run.events.map(({ event }) => event.workspaceId)).toEqual(['b'])
  })

  it('offers an unchosen call the union of its candidates’ scopes, reads nothing, and audits no workspace', async () => {
    const byWorkspace: Record<string, Scope[]> = { a: ['docket:read'], b: ['docket:read', 'docket:write'] }
    const allowedScopes = vi.fn(async (p: Principal) => byWorkspace[p.workspaceId] ?? [])
    const located: Located[] = []
    const run = setup({
      resource: account(['a', 'b']),
      authorizer: { role: async () => 'viewer', allowedScopes },
      registry: (offered, at) => {
        located.push(at)
        return offered
      }
    })
    expect(await toolNames(await run.post(rpc('tools/list')))).toEqual(['docket_search', 'docket_remember'])
    expect(allowedScopes.mock.calls.map(([p]) => p.workspaceId)).toEqual(['a', 'b'])
    expect(located.map((at) => at.kind)).toEqual(['unchosen'])
    expect(run.events.map(({ event }) => [event.action, event.workspaceId])).toEqual([['mcp.tools/list', null]])

    // Its source refuses: the call must name a workspace before anything is read.
    const reader: Tool = {
      definition: { name: 'docket_ontology', description: 'Read the ontology.', inputSchema: { type: 'object' } },
      call: async (_raw, context) => ({ content: [{ type: 'text', text: (await (await context.source()).ontology()).text }] })
    }
    const sourced = setup({ resource: account(['a', 'b']), authorizer: grants({ a: ['docket:read'] }), tools: () => [{ scope: 'docket:read', tool: reader }] })
    const refused = (await (await sourced.post(rpc('tools/call', { name: 'docket_ontology', arguments: {} }))).json()) as { error: { message: string } }
    expect(refused.error.message).toBe('Name a workspace: this account has a, b.')

    const sources: string[] = []
    const custom = setup({
      resource: account(['a', 'b']),
      authorizer: grants({ a: ['docket:read'] }),
      unchosenSource: (at) => {
        sources.push(at.candidates.join(','))
        return { resolved: { project: { root: '/', name: 'x' } } } as unknown as CanonicalSource
      }
    })
    await custom.post(rpc('tools/list'))
    expect(sources).toEqual(['a,b'])
  })

  it('runs docket’s own tools against no workspace for an unchosen call, and against the chosen one otherwise', async () => {
    const store = { run: vi.fn(async () => ({ diagnostics: [], written: true })) }
    const query = { search: vi.fn(async () => ({ results: [], warnings: [] })), ask: vi.fn() }
    const storeFor = vi.fn((_p: Principal) => store as unknown as StoreRunner)
    const queryFor = vi.fn((_p: Principal) => query as unknown as QueryClient)
    const byWorkspace: Record<string, Scope[]> = { a: ['docket:read'], b: ['docket:read', 'docket:write', 'ontology:read', 'ontology:write'] }
    const role = vi.fn(async (): Promise<Role | null> => 'owner')
    const modelGate = { beforeModelCall: vi.fn(async () => undefined) }
    const writerLabel = vi.fn(async () => 'Alice')
    const docket = (resource: ResourceResolver) =>
      setup({
        resource,
        authorizer: { role, allowedScopes: async (p) => byWorkspace[p.workspaceId] ?? [] },
        store: storeFor,
        query: queryFor,
        modelGate,
        writerLabel,
        tools: undefined
      })
    const run = docket(account(['a', 'b']))
    const remember = { id: 'service.x', type: 'Service', title: 'X', evidence: [{ source: 'manual', note: 'seen' }] }
    const answers = [
      await run.post(rpc('tools/call', { name: 'docket_remember', arguments: remember })),
      await run.post(rpc('tools/call', { name: 'docket_search', arguments: { query: 'x' } })),
      await run.post(rpc('tools/call', { name: 'docket_ask', arguments: { question: 'what is x?' } })),
      await run.post(rpc('tools/call', { name: 'docket_publish_ontology_change', arguments: { yaml: 'types: {}' } }))
    ]
    for (const answer of answers) {
      const body = (await answer.json()) as { error?: { message: string }; result?: { content: { text: string }[] } }
      expect(body.error?.message ?? body.result?.content[0]?.text).toBe('Name a workspace: this account has a, b.')
    }
    expect(storeFor).not.toHaveBeenCalled()
    expect(queryFor).not.toHaveBeenCalled()
    expect(store.run).not.toHaveBeenCalled()
    expect(query.search).not.toHaveBeenCalled()
    expect(query.ask).not.toHaveBeenCalled()
    expect(modelGate.beforeModelCall).not.toHaveBeenCalled()
    expect(role).not.toHaveBeenCalled()
    expect(writerLabel).not.toHaveBeenCalled()

    const chooseB: ResourceResolver = { locate: async () => ({ kind: 'chosen', principal: principal(ALL, 'b') }) }
    await docket(chooseB).post(rpc('tools/call', { name: 'docket_remember', arguments: remember }))
    expect(storeFor.mock.calls.map(([p]) => p.workspaceId)).toEqual(['b'])
    expect(store.run).toHaveBeenCalledTimes(1)
  })

  it('words instructions and server info for where the call landed', async () => {
    const run = setup({
      resource: account(['a', 'b']),
      authorizer: grants({ a: ['docket:read'], b: ['docket:read'] }),
      instructions: (at) => `instructions for ${at.kind}`,
      serverInfo: (at) => ({ name: `server-${at.kind}`, version: '1' })
    })
    const body = (await (await run.post(rpc('initialize', { protocolVersion: '2025-06-18' }))).json()) as { result: Record<string, unknown> }
    expect(body.result.instructions).toBe('instructions for unchosen')
    expect(body.result.serverInfo).toEqual({ name: 'server-unchosen', version: '1' })
  })

  it('refuses a credential the resolver finds nothing for, in the deployment’s words', async () => {
    const run = setup({ resource: account(['a']), wording: { denied: 'This token is not for your personal account. Sign in again.' } })
    const response = await run.post(rpc('tools/list'), { token: 'token-other' })
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'invalid_token', error_description: 'This token is not for your personal account. Sign in again.' })
    expect(run.refused.record).toHaveBeenCalledWith('mcp.auth', 'denied')
  })

  describe('an empty account', () => {
    const empty = (overrides: Partial<McpHandlerOptions> = {}) => {
      const store = vi.fn(() => ({ run: vi.fn() }))
      const tools = vi.fn(() => [])
      const run = setup({ resource: account([]), authorizer: grants({}), store, tools, ...overrides })
      return { ...run, store, tools }
    }
    const json = async (response: Response) => ({ status: response.status, body: (await response.json()) as unknown })

    it('answers initialize, tools/list, its list tool and resources/list without tools, a store or a source', async () => {
      const run = empty({ serverInfo: { name: 'docket-cloud', title: 'Docket Cloud', version: '0.1.0' }, instructions: 'Account instructions.' })
      expect(await json(await run.post(rpc('initialize', { protocolVersion: '2025-06-18' })))).toEqual({
        status: 200,
        body: {
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'docket-cloud', title: 'Docket Cloud', version: '0.1.0' },
            instructions: 'Account instructions.'
          }
        }
      })
      expect(((await json(await run.post(rpc('initialize', { protocolVersion: '1999-01-01' })))).body as { result: { protocolVersion: string } }).result.protocolVersion).toBe(PROTOCOL_VERSIONS[0])
      expect(await json(await run.post(rpc('tools/list')))).toEqual({
        status: 200,
        body: {
          jsonrpc: '2.0',
          id: 1,
          result: {
            tools: [
              {
                name: 'docket_list',
                title: 'List dockets',
                description: 'Lists the dockets in this account that you may use. This account is empty.',
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                annotations: { readOnlyHint: true }
              }
            ]
          }
        }
      })
      expect(await json(await run.post(rpc('tools/call', { name: 'docket_list' })))).toEqual({
        status: 200,
        body: { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'There are no dockets in this account yet.' }], structuredContent: { dockets: [] } } }
      })
      expect(await json(await run.post(rpc('tools/call', { name: 'docket_list', arguments: { docket: 'a' } })))).toEqual({
        status: 200,
        body: { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'docket_list takes no arguments.' } }
      })
      expect(await json(await run.post(rpc('resources/list')))).toEqual({ status: 200, body: { jsonrpc: '2.0', id: 1, result: { resources: [] } } })
      expect(await json(await run.post(rpc('tools/call', { name: 'docket_search', arguments: { query: 'x' } })))).toEqual({
        status: 200,
        body: { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'There are no dockets in this account yet. Create one before using docket tools.' } }
      })
      expect(await json(await run.post(rpc('prompts/list')))).toEqual({ status: 200, body: { jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found: prompts/list' } } })
      const notified = await run.post({ jsonrpc: '2.0', method: 'notifications/initialized' })
      expect([notified.status, await notified.text()]).toEqual([202, ''])
      expect(await json(await run.post('not json'))).toEqual({ status: 200, body: { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'The body is not JSON.' } } })

      expect(run.store).not.toHaveBeenCalled()
      expect(run.tools).not.toHaveBeenCalled()
      expect(run.events.map(({ event }) => [event.action, event.outcome, event.workspaceId])).toEqual([
        ['mcp.initialize', 'ok', null],
        ['mcp.initialize', 'ok', null],
        ['mcp.tools/list', 'ok', null],
        ['mcp.tools/call docket_list', 'ok', null],
        ['mcp.tools/call docket_list', 'invalid', null],
        ['mcp.resources/list', 'ok', null],
        ['mcp.tools/call docket_search', 'invalid', null],
        ['mcp.prompts/list', 'error', null],
        ['mcp.notifications/initialized', 'ok', null],
        ['mcp.invalid', 'error', null]
      ])
      expect(run.events.every(({ event }) => event.args === undefined && event.target === undefined)).toBe(true)
    })

    it('answers with docket’s server info and instructions by default, and the deployment’s list tool and words when given', async () => {
      const plain = empty()
      const body = ((await (await plain.post(rpc('initialize', {}))).json()) as { result: { serverInfo: { name: string }; instructions: string } }).result
      expect(body.serverInfo.name).toBe('docket')
      expect(body.instructions).toBe(SERVER_INSTRUCTIONS)
      expect(EMPTY_LIST_TOOL.name).toBe('docket_list')

      const worded = empty({
        emptyListTool: { ...EMPTY_LIST_TOOL, name: 'workspace_list' },
        wording: { emptyAccount: 'No workspaces yet.', emptyAccountCall: 'Create a workspace first.' }
      })
      expect(await toolNames(await worded.post(rpc('tools/list')))).toEqual(['workspace_list'])
      expect(((await (await worded.post(rpc('tools/call', { name: 'workspace_list' }))).json()) as { result: { content: { text: string }[] } }).result.content[0]?.text).toBe('No workspaces yet.')
      expect(((await (await worded.post(rpc('tools/call', { name: 'workspace_list', arguments: { x: 1 } }))).json()) as { error: { message: string } }).error.message).toBe('workspace_list takes no arguments.')
      expect(((await (await worded.post(rpc('tools/call', { name: 'docket_list' }))).json()) as { error: { message: string } }).error.message).toBe('Create a workspace first.')
      expect([EMPTY_ACCOUNT, EMPTY_ACCOUNT_CALL]).toEqual(['There are no dockets in this account yet.', 'There are no dockets in this account yet. Create one before using docket tools.'])
    })

    it('checks the protocol version, then the rate limit, telling the limiter where the call landed', async () => {
      const check = vi.fn(async () => new Response('slow down', { status: 429 }))
      const run = empty({ limiter: { check }, protocolCheck: 'before-limit' })
      const unsupported = await run.post(rpc('tools/list'), { headers: { 'mcp-protocol-version': '1999-01-01' } })
      expect(unsupported.status).toBe(400)
      expect(check).not.toHaveBeenCalled()
      expect(run.events.map(({ event }) => [event.action, event.outcome, event.workspaceId])).toEqual([['mcp.protocol', 'invalid', null]])
      const limited = await run.post(rpc('tools/call', { name: 'docket_remember', arguments: {} }))
      expect(limited.status).toBe(429)
      expect(limited.headers.get('access-control-allow-origin')).toBe('*')
      expect(check).toHaveBeenCalledWith(expect.objectContaining({ actor: 'token:alice' }), expect.objectContaining({ method: 'tools/call' }), {
        located: expect.objectContaining({ kind: 'empty' })
      })
    })
  })
})

describe('the writer label (G11)', () => {
  it('may name the person the writer acts for, looked up only when a write runs', async () => {
    const writerLabel = vi.fn(async () => ({ label: 'Alice (token alice)', principal: 'alice.hong' }))
    const run = setup({ writerLabel })
    await run.post(rpc('tools/list'))
    expect(writerLabel).not.toHaveBeenCalled()
    await run.post(rpc('tools/call', { name: 'docket_search', arguments: {} }))
    const context = run.seen.contexts.at(-1)!
    expect(await context.writer()).toEqual({ workspaceId: 'ws1', actor: 'token:alice', label: 'Alice (token alice)', channel: 'mcp', requestId: 'req-1', principal: 'alice.hong' })
    expect(writerLabel).toHaveBeenCalledTimes(1)

    const plain = setup({ writerLabel: async () => 'Alice' })
    await plain.post(rpc('tools/list'))
    expect(await plain.seen.contexts[0]!.writer()).toMatchObject({ label: 'Alice', principal: 'alice' })
    const unnamed = setup({ writerLabel: async () => ({ label: 'Alice' }) })
    await unnamed.post(rpc('tools/list'))
    expect(await unnamed.seen.contexts[0]!.writer()).toMatchObject({ label: 'Alice', principal: 'alice' })
  })
})

describe('tool options', () => {
  it('reach the tools’ context from the deployment, for the principal', async () => {
    const resourceViewer = (id: string) => `https://docket.test/w/platform/graph#${id}`
    const run = setup({ toolOptions: () => ({ resourceViewer, pendingView: 'summary', pendingWhenSuperseded: true, auditProposalTargets: 'both', wording: { searchBehind: 'the cloud is still projecting the latest writes.' } }) })
    await run.post(rpc('tools/list'))
    expect(run.seen.contexts[0]).toMatchObject({ pendingView: 'summary', pendingWhenSuperseded: true, auditProposalTargets: 'both', wording: { searchBehind: 'the cloud is still projecting the latest writes.' }, workspaceId: 'ws1' })
    expect(run.seen.contexts[0]!.resourceViewer?.('service.x')).toBe('https://docket.test/w/platform/graph#service.x')
  })
})
