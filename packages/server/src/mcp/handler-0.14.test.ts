import { readFile, writeFile } from 'node:fs/promises'

import { describe, expect, it, vi } from 'vitest'

import type { Role } from '../auth/roles.js'
import type { Scope } from '../auth/scopes.js'
import type { AuditEventInput, Principal } from '../ports.js'
import { handleMcp, type McpHandlerOptions } from './handler.js'
import type { WorkspaceSearch } from './query.js'

/*
 * With every option 0.15 added absent, handleMcp answers byte for byte as
 * docket-server 0.14.0 did: each scenario's status, headers, body and audit
 * events, and what it asked of the deployment's ports, against a record
 * taken from 0.14.0's sources (`test/fixtures/mcp-handler-0.14.0.json`).
 *
 * To take the record again, run this file with RECORD_MCP_0_14=1 over
 * 0.14.0's `src` (`git show docket-server-v0.14.0:packages/server/src/...`).
 * Only 0.14.0's options are used here, so it compiles over either.
 */

const FIXTURE = new URL('../../test/fixtures/mcp-handler-0.14.0.json', import.meta.url)
const RESOURCE = { url: 'https://docket.test/mcp/platform', workspaceId: 'ws1' }

const behind = (): WorkspaceSearch => ({
  schema: 'docket-search.v1',
  query: 'orders',
  project: { name: 'Platform', root: 'platform' },
  matches: [{ id: 'service.orders', type: 'service', title: 'Orders', path: '.docket/resources/service/orders.md', confidence: 0.9, foundBy: ['neo4j'], foundIn: ['facts'], score: 0.8 }],
  nodes: [],
  links: [],
  paths: [],
  omitted: 0,
  types: [],
  sources: [{ name: 'neo4j', hits: 1 }],
  index: { synced: false, behind: 3 },
  viewer: null,
  warnings: []
})

interface Scenario {
  name: string
  body: unknown
  token?: string | null
  url?: string
  headers?: Record<string, string>
  scopes?: Scope[]
  role?: Role | null
  writers?: Role[]
  options?: Partial<McpHandlerOptions>
}

const rpc = (method: string, params?: unknown) => ({ jsonrpc: '2.0', id: 7, method, ...(params ? { params } : {}) })
const ALL: Scope[] = ['docket:read', 'docket:write', 'ontology:read', 'ontology:propose', 'ontology:write']

const SCENARIOS: Scenario[] = [
  { name: 'no bearer', body: rpc('tools/list'), token: null },
  { name: 'a token in the URL', body: rpc('tools/list'), url: `${RESOURCE.url}?access_token=token-valid` },
  { name: 'a token prefix in the URL', body: rpc('tools/list'), url: `${RESOURCE.url}?q=dkt_live_abc` },
  { name: 'an unknown token', body: rpc('tools/list'), token: 'token-other' },
  { name: 'no resource', body: rpc('tools/list'), options: { resource: null } },
  { name: 'blocked', body: rpc('tools/list'), options: { refusedCredentials: { blocked: () => new Response('slow down', { status: 429, headers: { 'retry-after': '9' } }), record: async () => undefined } } },
  { name: 'a subject with no role', body: rpc('tools/list'), role: null },
  { name: 'a viewer calling a write tool', body: rpc('tools/call', { name: 'docket_remember', arguments: { id: 'service.x' } }), role: 'viewer' },
  { name: 'a read-only credential listing tools', body: rpc('tools/list'), scopes: ['docket:read'] },
  { name: 'an editor listing tools', body: rpc('tools/list') },
  { name: 'an owner with ontology:write the setting allows', body: rpc('tools/list'), role: 'owner', writers: ['owner'] },
  { name: 'an owner with ontology:write the setting does not allow', body: rpc('tools/list'), role: 'owner', writers: ['editor'] },
  { name: 'initialize', body: rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }) },
  {
    name: 'initialize with instructions and server info',
    body: rpc('initialize', { protocolVersion: '1999-01-01' }),
    options: { instructions: 'Hello.', serverInfo: { name: 'host', title: 'Host', version: '2.0.0' } }
  },
  { name: 'not JSON', body: 'not json' },
  { name: 'a batch', body: [rpc('tools/list')] },
  { name: 'too large', body: { jsonrpc: '2.0', method: 'x', params: { pad: 'x'.repeat(1024 * 1024) } } },
  { name: 'an unsupported protocol version', body: rpc('tools/list'), headers: { 'mcp-protocol-version': '1999-01-01' } },
  { name: 'a supported protocol version', body: rpc('ping'), headers: { 'mcp-protocol-version': '2025-03-26' } },
  { name: 'a notification', body: { jsonrpc: '2.0', method: 'notifications/initialized' } },
  { name: 'an unknown method', body: rpc('prompts/list') },
  { name: 'an unknown tool', body: rpc('tools/call', { name: 'docket_nothing', arguments: {} }) },
  { name: 'a search while the index is behind', body: rpc('tools/call', { name: 'docket_search', arguments: { query: 'orders' } }) },
  { name: 'bad search arguments', body: rpc('tools/call', { name: 'docket_search', arguments: { query: '' } }) },
  {
    name: 'rate limited',
    body: rpc('tools/call', { name: 'docket_search', arguments: { query: 'x' } }),
    options: { limiter: { check: async () => new Response('{"limited":true}', { status: 429, headers: { 'retry-after': '3' } }) } }
  },
  { name: 'a resource list', body: rpc('resources/list') }
]

/** What a scenario answered and asked of the ports, with times taken out. */
async function run(scenario: Scenario) {
  const events: AuditEventInput[] = []
  const calls: unknown[][] = []
  const note =
    (name: string) =>
    (...args: unknown[]) =>
      void calls.push([name, ...args])
  const principal: Principal = { subject: 'u-alice', workspaceId: 'ws1', scopes: scenario.scopes ?? ALL, actor: 'token:alice', actsFor: 'alice' }
  const options: McpHandlerOptions = {
    resourceUrl: RESOURCE.url,
    resource: RESOURCE,
    authenticator: {
      resolve: async (bearer, resource) => {
        note('resolve')(bearer, resource)
        return bearer === 'token-valid' ? principal : null
      }
    },
    authorizer: {
      role: async (p) => {
        note('role')(p.subject)
        return scenario.role === undefined ? 'editor' : scenario.role
      },
      ontologyWriters: async (workspaceId) => {
        note('ontologyWriters')(workspaceId)
        return scenario.writers ?? []
      }
    },
    audit: (p) => {
      note('audit')(p.subject)
      return { record: async (ctx, event) => void events.push({ ...event, latencyMs: ctx === null ? -1 : -2 }) }
    },
    store: (p) => {
      note('store')(p.subject)
      return { run: vi.fn() }
    },
    query: (p) => {
      note('query')(p.subject)
      return {
        search: async (query) => {
          note('search')(query)
          return behind()
        },
        ask: vi.fn()
      }
    },
    links: (p) => {
      note('links')(p.subject)
      return { viewer: 'https://docket.test/w/platform/graph', ontologyHistory: 'https://docket.test/w/platform/ontology/history' }
    },
    refusedCredentials: { blocked: () => null, record: async (action, outcome) => note('refused')(action, outcome) },
    requestId: 'req-1',
    ip: '203.0.113.9',
    userAgent: 'test-client',
    ...scenario.options
  }
  if (scenario.options?.limiter) {
    const limiter = scenario.options.limiter
    options.limiter = {
      check: async (p, message) => {
        note('limit')(p.subject, message)
        return limiter.check(p, message)
      }
    }
  }
  const response = await handleMcp(
    new Request(scenario.url ?? RESOURCE.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(scenario.token === null ? {} : { authorization: `Bearer ${scenario.token ?? 'token-valid'}` }),
        ...scenario.headers
      },
      body: typeof scenario.body === 'string' ? scenario.body : JSON.stringify(scenario.body)
    }),
    options
  )
  return {
    status: response.status,
    headers: [...response.headers.entries()].sort(([a], [b]) => a.localeCompare(b)),
    body: await response.text(),
    events,
    calls
  }
}

describe('handleMcp with every 0.15 option absent', () => {
  it('answers each scenario byte for byte as 0.14.0 did', async () => {
    const answered: Record<string, Awaited<ReturnType<typeof run>>> = {}
    for (const scenario of SCENARIOS) answered[scenario.name] = await run(scenario)
    if (process.env.RECORD_MCP_0_14) {
      await writeFile(FIXTURE, `${JSON.stringify(answered, null, 2)}\n`)
      return
    }
    const recorded = JSON.parse(await readFile(FIXTURE, 'utf8')) as typeof answered
    expect(Object.keys(answered)).toEqual(Object.keys(recorded))
    for (const name of Object.keys(recorded)) expect({ name, ...answered[name] }).toEqual({ name, ...recorded[name] })
  })
})
