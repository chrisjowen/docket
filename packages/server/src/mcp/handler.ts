import { createMcpServer, type CanonicalSource, type ToolDefinition, type ToolRegistry } from '@chrisjowen/docket'

import { checkScope, effectiveScopes, unionScopes, type Refusal } from '../auth/effective.js'
import type { Scope } from '../auth/scopes.js'
import type {
  AuditEventInput,
  AuditOutcome,
  AuditSink,
  Authenticator,
  Authorizer,
  Limiter,
  Located,
  McpMessage,
  McpResource,
  ModelGate,
  Principal,
  ReceivedMessage,
  ResourceResolver,
  StoreContext,
  StoreRunner
} from '../ports.js'
import { readDocuments } from '../postgres/documents.js'
import { publishedOntology, workspaceResolvedConfig } from '../postgres/source.js'
import type { Writer } from '../write/inputs.js'
import { isObject } from './args.js'
import type { ServerTool, ToolContext, ToolOptions } from './context.js'
import type { QueryClient } from './query.js'
import { SERVER_INSTRUCTIONS, registryFor, scopeOf, serverTools } from './tools/index.js'

/**
 * A workspace's MCP endpoint as one function, `Request` in and `Response`
 * out, with no web framework: Streamable HTTP as `docket open` speaks it -
 * one JSON-RPC message per POST, JSON answers, no sessions - behind the
 * request pipeline: a bearer credential only, never in the URL; the
 * workspace from the host's routing; the credential's scopes cut to its
 * owner's role on every call; a deployment's rate limits; and one audit event
 * per request, which a write records in its own transaction, so the change
 * and its event commit together. A deployment supplies the ports.
 */

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']
export const MAX_BODY_BYTES = 1024 * 1024

/**
 * CORS for the MCP endpoint, so a browser-based client (the MCP Inspector)
 * can connect. It authenticates by bearer only, never by cookie, so any
 * origin may call it; the response says which headers it may read.
 */
export const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id',
  'access-control-expose-headers': 'www-authenticate, mcp-protocol-version, retry-after',
  'access-control-max-age': '600'
}

/** The token of `Authorization: Bearer <token>`, or null. */
export function bearerOf(request: Request): string | null {
  return /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? null
}

/** Query parameter names a credential goes by: `access_token`, `token`, `api_key`, `client_secret`, `password`. */
const CREDENTIAL_PARAM = /token|secret|api[-_]?key|password/i

/**
 * Whether a URL carries a credential: a parameter named like one, or a value
 * with a token prefix the deployment issues. Such a request is refused, since
 * the URL ends up in proxy and browser logs.
 */
export function credentialInUrl(url: URL, tokenPrefixes: readonly string[] = ['dkt_live_', 'dkt_pat_', 'dkt_sys_', 'dmk_']): boolean {
  for (const [name, value] of url.searchParams) {
    if (CREDENTIAL_PARAM.test(name) || tokenPrefixes.some((prefix) => value.includes(prefix))) return true
  }
  return false
}

/** The protected resource metadata document's URL for an MCP URL: the well-known prefix inserted before its path (RFC 9728 §3.1). */
export function protectedResourceMetadataUrl(resourceUrl: string): string {
  const url = new URL(resourceUrl)
  return new URL(`/.well-known/oauth-protected-resource${url.pathname}`, url.origin).toString()
}

/** The `WWW-Authenticate` challenge for a refused request (RFC 6750 §3), pointing at the resource's metadata. */
export function bearerChallenge(resourceUrl: string, refusal?: { error: 'invalid_token' | 'insufficient_scope' | 'invalid_request'; description?: string; scope?: string }): string {
  const quote = (value: string) => `"${value.replace(/["\\]/g, '')}"`
  const parts = [`resource_metadata=${quote(protectedResourceMetadataUrl(resourceUrl))}`]
  if (refusal) {
    parts.push(`error=${quote(refusal.error)}`)
    if (refusal.description) parts.push(`error_description=${quote(refusal.description)}`)
  }
  parts.push(`scope=${quote(refusal?.scope ?? 'docket:read')}`)
  return `Bearer ${parts.join(', ')}`
}

/** What the handler is given for one request: where it is for, and the deployment's ports. */
export interface McpHandlerOptions<P extends Principal = Principal, R extends McpResource = McpResource> {
  /** The MCP resource's canonical URL, which challenges point at. */
  resourceUrl: string
  /**
   * The workspace the request's path names; null when there is none, which
   * refuses the credential. Or, at an endpoint that chooses its workspace
   * from the message (an account's or a person's), a resolver: the body is
   * then read and parsed first, and the resolver finds the principal and
   * where the call lands in place of `authenticator.resolve`.
   */
  resource: R | null | ResourceResolver<P>
  authenticator: Authenticator<P, R>
  authorizer: Authorizer<P>
  /** Where the principal's audit events go. */
  audit(principal: P): AuditSink
  /** The principal's workspace store. */
  store(principal: P): StoreRunner
  /**
   * The tools the request may call, made for its context: the eleven over
   * the store (`serverTools`) by default. A deployment that keeps its
   * documents elsewhere - a self-hosted server over a project's files -
   * offers its own, with the same names, schemas and scopes.
   */
  tools?(context: ToolContext, principal: P): ServerTool[]
  /** The principal's workspace documents, as the MCP server reads them: the store's by default. */
  source?(principal: P): CanonicalSource
  /** Where the principal's searches and questions are answered. */
  query(principal: P): QueryClient
  /** The principal's workspace pages, linked from results. */
  links(principal: P): { viewer: string; ontologyHistory: string }
  /**
   * How evidence names the principal's writes; the principal's actor when
   * absent. Asked only when a write tool runs. It may also name the person
   * the writer acts for (`principal`), in place of `principal.actsFor`, so
   * that lookup waits for a write too.
   */
  writerLabel?(principal: P): Promise<string | { label: string; principal?: string }>
  /** The deployment's rate limits: a response to send instead, which it has audited itself. */
  limiter?: Limiter<P>
  /** Runs before every model call a tool makes. */
  modelGate?: ModelGate<P>
  /**
   * Refused credentials, before any lookup: `blocked` answers instead when
   * the client has been refused too often, and `record` counts and logs each
   * refusal.
   */
  refusedCredentials?: {
    blocked(): Promise<Response | null> | Response | null
    record(action: string, outcome: AuditOutcome): Promise<void>
  }
  /** Token prefixes refused in the URL, besides credential-named parameters. */
  tokenPrefixes?: readonly string[]
  requestId: string
  ip?: string | null
  userAgent?: string | null
  /** When the request started (`performance.now()`), for the audit event's latency. */
  startedAt?: number
  /** `initialize`'s instructions: `SERVER_INSTRUCTIONS` by default; a function words them for where the call landed. */
  instructions?: string | ((located: Located<P>) => string)
  /** `initialize`'s `serverInfo`: docket's by default. */
  serverInfo?: ServerInfo | ((located: Located<P>) => ServerInfo)
  /** How the tools' answers differ from docket's own, for the principal: none by default. */
  toolOptions?(principal: P): ToolOptions
  /** The tools offered where the call landed, from those its scopes reach: those, unchanged, by default. */
  registry?(offered: ToolRegistry, located: Located<P>): ToolRegistry
  /** What an `unchosen` call reads: by default, a source that asks the caller to name a workspace. */
  unchosenSource?(located: Extract<Located<P>, { kind: 'unchosen' }>): CanonicalSource
  /** The one tool an `empty` account lists: `docket_list` by default. */
  emptyListTool?: ToolDefinition
  /**
   * When the `mcp-protocol-version` header is checked: `after-scopes`, once
   * the rate limit and the credential's scopes have passed (the default), or
   * `before-limit`, first, so an unsupported version is answered 400 even
   * when the caller is rate limited.
   */
  protocolCheck?: 'after-scopes' | 'before-limit'
  /** How refusals and an empty account's answers are worded: docket's own when absent. */
  wording?: McpWording
  /** The MCP app's built page, as docket's `createMcpServer` takes it. */
  appFile?: string
  /** Headers added to every response; CORS by default. */
  headers?: Record<string, string>
  /** Told about a failure the client is answered a generic error for. */
  onError?(cause: unknown): void
}

/** An MCP server's `serverInfo`. */
export interface ServerInfo {
  name: string
  title?: string
  version: string
}

/** Words an MCP endpoint answers with that a deployment may choose. */
export interface McpWording {
  /** Why a credential that no longer grants anything here is refused (401). */
  grantsNothing?: string
  /** Why a credential that reaches nothing here is refused (401): "This token is not valid for this workspace." by default. */
  denied?: string
  /** What an empty account's list tool answers: "There are no dockets in this account yet." by default. */
  emptyAccount?: string
  /** What an empty account answers any other tool call: "There are no dockets in this account yet. Create one before using docket tools." by default. */
  emptyAccountCall?: string
}

export const DENIED = 'This token is not valid for this workspace.'
export const EMPTY_ACCOUNT = 'There are no dockets in this account yet.'
export const EMPTY_ACCOUNT_CALL = 'There are no dockets in this account yet. Create one before using docket tools.'

/** The list tool an empty account offers: it lists nothing. */
export const EMPTY_LIST_TOOL: ToolDefinition = {
  name: 'docket_list',
  title: 'List dockets',
  description: 'Lists the dockets in this account that you may use. This account is empty.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true }
}

type Message = ReceivedMessage
type Body = { message: Message } | { invalid: 'too-large' | 'not-json' | 'batch' }
type JsonRpcResponse = { jsonrpc: '2.0'; id: unknown; result?: Record<string, unknown>; error?: { code: number; message: string } }

/** A request's JSON-RPC id, as a refusal echoes it: a string or a number, else null. */
const jsonRpcId = (id: unknown): McpMessage['id'] => (typeof id === 'string' || typeof id === 'number' ? id : null)

/** How a JSON-RPC answer reads in the audit log. */
function outcomeOf(response: JsonRpcResponse | null): AuditOutcome {
  if (!response) return 'ok'
  if (response.error) return response.error.code === -32602 || response.error.code === -32600 ? 'invalid' : 'error'
  return response.result?.isError === true ? 'error' : 'ok'
}

/**
 * The request body as text, or null once it passes `MAX_BODY_BYTES`: a
 * declared length over it is never read, and a stream is read in chunks and
 * cancelled once it passes it, never buffered beyond.
 */
async function readBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return null
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  // As `Request.text()` decodes: UTF-8, a byte order mark dropped.
  return new TextDecoder().decode(Buffer.concat(chunks))
}

function parseBody(text: string | null): Body {
  if (text === null) return { invalid: 'too-large' }
  try {
    const parsed = JSON.parse(text) as unknown
    return Array.isArray(parsed) ? { invalid: 'batch' } : { message: parsed as Message }
  } catch {
    return { invalid: 'not-json' }
  }
}

const isResolver = <P extends Principal, R extends McpResource>(resource: R | null | ResourceResolver<P>): resource is ResourceResolver<P> =>
  resource !== null && typeof (resource as Partial<ResourceResolver<P>>).locate === 'function'

/** No workspace was named among several: nothing is read until the call names one. */
const nameAWorkspace = (candidates: readonly string[]) => new Error(`Name a workspace: this account has ${candidates.join(', ')}.`)

/** What an unchosen call's tools reach in place of a workspace's store, query service, model gate, role and writer: refusals, so nothing is read or written. */
function unchosenRunners(candidates: readonly string[]): Pick<ToolContext, 'store' | 'query' | 'beforeModelCall' | 'role' | 'writer'> {
  const refuse = async (): Promise<never> => {
    throw nameAWorkspace(candidates)
  }
  return { store: { run: refuse }, query: { search: refuse, ask: refuse }, beforeModelCall: refuse, role: refuse, writer: refuse }
}

function unchosenSourceOf(located: { principal: Principal; candidates: readonly string[] }): CanonicalSource {
  const refuse = () => nameAWorkspace(located.candidates)
  return {
    resolved: workspaceResolvedConfig(located.principal.workspaceId),
    async ontology() {
      throw refuse()
    },
    async *documents() {
      throw refuse()
    }
  }
}

let docketServerInfo: Promise<ServerInfo> | undefined
/** The `serverInfo` docket's own MCP server answers with: an empty account's, by default. */
function defaultServerInfo(): Promise<ServerInfo> {
  docketServerInfo ??= (async () => {
    const server = createMcpServer({ source: unchosenSourceOf({ principal: { subject: '', workspaceId: '', scopes: [], actor: '' }, candidates: [] }), tools: {} })
    const answered = (await server.handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} })) as JsonRpcResponse | null
    return answered?.result?.serverInfo as ServerInfo
  })()
  return docketServerInfo
}

/** The workspace's canonical documents, each read in a store transaction of its own. */
function storeSource(store: StoreRunner, workspaceId: string): CanonicalSource {
  return {
    resolved: workspaceResolvedConfig(workspaceId),
    async ontology() {
      const head = await store.run((ctx) => publishedOntology(ctx, workspaceId))
      if (!head) throw new Error('This workspace has no published ontology yet.')
      return { text: head.text, revision: head.revision }
    },
    async people() {
      return store.run(async (ctx) => ctx.people ?? null)
    },
    async *documents() {
      for (const document of await store.run((ctx) => readDocuments(ctx, workspaceId))) {
        if (document.raw === undefined) yield { path: document.path, error: document.error ?? 'unreadable' }
        else yield { path: document.path, raw: document.raw, hash: document.hash }
      }
    }
  }
}

/** Answers one MCP request: a POST of one JSON-RPC message, as the pipeline above. */
export async function handleMcp<P extends Principal, R extends McpResource>(request: Request, options: McpHandlerOptions<P, R>): Promise<Response> {
  const headers = options.headers ?? CORS_HEADERS
  const startedAt = options.startedAt ?? performance.now()
  const latency = () => Math.round(performance.now() - startedAt)
  const respond = (status: number, body: unknown, extra: Record<string, string> = {}) =>
    new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: { ...headers, ...(body === null ? {} : { 'content-type': 'application/json' }), ...extra }
    })
  const refusal = (refused: Refusal | { status: 400 | 401; error: 'invalid_request' | 'invalid_token'; description?: string } | null) => {
    if (!refused) {
      return respond(401, { error: 'invalid_token', error_description: 'Send Authorization: Bearer <token>.' }, { 'www-authenticate': bearerChallenge(options.resourceUrl) })
    }
    const scope = 'scope' in refused ? refused.scope : undefined
    return respond(
      refused.status,
      { error: refused.error, ...(refused.description ? { error_description: refused.description } : {}) },
      {
        'www-authenticate': bearerChallenge(options.resourceUrl, {
          error: refused.error,
          ...(refused.description ? { description: refused.description } : {}),
          ...(scope ? { scope } : {})
        })
      }
    )
  }

  const blocked = await options.refusedCredentials?.blocked()
  if (blocked) {
    for (const [name, value] of Object.entries(headers)) blocked.headers.set(name, value)
    return blocked
  }
  // Tokens in query strings are refused: they end up in logs.
  if (credentialInUrl(new URL(request.url), options.tokenPrefixes)) {
    await options.refusedCredentials?.record('mcp.auth', 'invalid')
    return refusal({ status: 400, error: 'invalid_request', description: 'Send the token in the Authorization header, never in the URL.' })
  }
  const bearer = bearerOf(request)
  if (!bearer) return refusal(null)
  const denied = async () => {
    await options.refusedCredentials?.record('mcp.auth', 'denied')
    return refusal({ status: 401, error: 'invalid_token', description: options.wording?.denied ?? DENIED })
  }
  // A credential that is live nowhere is refused before its body is read.
  if (options.authenticator.isLive && !(await options.authenticator.isLive(bearer))) return denied()

  // An endpoint that chooses its workspace from the message reads it first; one named by its path, once the credential resolved.
  const resolver = isResolver<P, R>(options.resource) ? options.resource : null
  let body: Body | undefined
  let located: Located<P> | null = null
  let principal: P | null
  if (resolver) {
    body = parseBody(await readBody(request))
    located = await resolver.locate(bearer, 'message' in body && isObject(body.message) ? body.message : null)
    principal = located?.principal ?? null
  } else {
    const resource = options.resource as R | null
    principal = resource ? await options.authenticator.resolve(bearer, resource) : null
  }
  if (!principal) return denied()
  const caller: P = principal
  const at: Located<P> = located ?? { kind: 'chosen', principal: caller }

  const sink = options.audit(caller)
  // Only a workspace the call runs against is named in the log: not an empty account's, nor an unchosen call's anchor.
  const auditedWorkspace = at.kind === 'chosen' ? caller.workspaceId : null
  const auditEvent = (fields: Pick<AuditEventInput, 'action' | 'outcome'> & Partial<AuditEventInput>): AuditEventInput => ({
    workspaceId: auditedWorkspace,
    actor: caller.actor,
    ip: options.ip ?? null,
    userAgent: options.userAgent ?? null,
    requestId: options.requestId,
    latencyMs: latency(),
    ...fields
  })
  const record = (fields: Pick<AuditEventInput, 'action' | 'outcome'> & Partial<AuditEventInput>) => sink.record(null, auditEvent(fields))
  const unchosen = at.kind === 'unchosen' ? unchosenRunners(at.candidates) : null
  const store = at.kind === 'empty' ? null : (unchosen?.store ?? options.store(caller))

  // The body is read before the rate limit, which needs the method and tool, and the id its tool error answers.
  body ??= parseBody(await readBody(request))
  const message = 'message' in body && isObject(body.message) ? body.message : null
  const method = message && typeof message.method === 'string' ? message.method : 'invalid'
  const params = message && isObject(message.params) ? message.params : {}
  const toolName = method === 'tools/call' && typeof params.name === 'string' ? params.name : null
  const action = `mcp.${method}${toolName ? ` ${toolName}` : ''}`.slice(0, 200)
  const args = method === 'tools/call' ? (params.arguments ?? {}) : params
  // The resource a call names (docket_get and the write tools take an id), for the audit log.
  const target = toolName && isObject(params.arguments) && typeof params.arguments.id === 'string' ? [params.arguments.id.slice(0, 200)] : []
  const checkMessage: McpMessage = { jsonrpc: '2.0', id: jsonRpcId(message?.id), method, params }
  const limit = async (): Promise<Response | null> => {
    const limited = await (located ? options.limiter?.check(caller, checkMessage, { located }) : options.limiter?.check(caller, checkMessage))
    if (limited) for (const [name, value] of Object.entries(headers)) limited.headers.set(name, value)
    return limited ?? null
  }
  const protocol = async (): Promise<Response | null> => {
    const version = request.headers.get('mcp-protocol-version')
    if (!version || PROTOCOL_VERSIONS.includes(version)) return null
    await record({ action: 'mcp.protocol', outcome: 'invalid' })
    return respond(400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: `Unsupported MCP-Protocol-Version ${version}; this server speaks ${PROTOCOL_VERSIONS.join(', ')}.` }
    })
  }
  const protocolFirst = options.protocolCheck === 'before-limit'
  const instructionsFor = () => (typeof options.instructions === 'function' ? options.instructions(at) : (options.instructions ?? SERVER_INSTRUCTIONS))
  const serverInfoFor = () => (typeof options.serverInfo === 'function' ? options.serverInfo(at) : options.serverInfo)

  if (protocolFirst) {
    const unsupported = await protocol()
    if (unsupported) return unsupported
  }

  // An account with no workspace yet answers without tools, a store or a source.
  if (at.kind === 'empty' || !store) {
    const limited = await limit()
    if (limited) return limited
    if (!protocolFirst) {
      const unsupported = await protocol()
      if (unsupported) return unsupported
    }
    const response = await emptyAnswer(body, message, method, params, toolName, {
      listTool: options.emptyListTool ?? EMPTY_LIST_TOOL,
      listed: options.wording?.emptyAccount ?? EMPTY_ACCOUNT,
      refused: options.wording?.emptyAccountCall ?? EMPTY_ACCOUNT_CALL,
      instructions: instructionsFor(),
      serverInfo: serverInfoFor() ?? (await defaultServerInfo())
    })
    await record({ action, outcome: outcomeOf(response) })
    return response ? respond(200, response) : respond(202, null)
  }

  // A write tool records this request's audit event in its own transaction; otherwise the request is audited at the end.
  let audited = false
  let writer: Promise<Writer> | null = null
  const links = options.links(caller)
  const context: ToolContext = {
    ...options.toolOptions?.(caller),
    workspaceId: caller.workspaceId,
    viewer: links.viewer,
    ontologyHistory: links.ontologyHistory,
    store,
    query: unchosen?.query ?? options.query(caller),
    beforeModelCall: unchosen?.beforeModelCall ?? (async () => options.modelGate?.beforeModelCall(caller)),
    actor: caller.actor,
    userId: caller.subject,
    ...(caller.actsFor !== undefined ? { actsFor: caller.actsFor } : {}),
    writer:
      unchosen?.writer ??
      (() =>
        (writer ??= (options.writerLabel ? options.writerLabel(caller) : Promise.resolve(caller.actor)).then((labelled) => {
          const label = typeof labelled === 'string' ? labelled : labelled.label
          const person = (typeof labelled === 'string' ? undefined : labelled.principal) ?? caller.actsFor
          return {
            workspaceId: caller.workspaceId,
            actor: caller.actor,
            label,
            channel: 'mcp' as const,
            requestId: options.requestId,
            ...(person !== undefined ? { principal: person } : {})
          }
        }))),
    role: unchosen?.role ?? (() => options.authorizer.role(caller)),
    audited: async <T>(fn: (ctx: StoreContext) => Promise<{ value: T; outcome: AuditOutcome; target: string[] }>) => {
      const value = await store.run(async (ctx) => {
        const done = await fn(ctx)
        await sink.record(ctx, auditEvent({ action, outcome: done.outcome, args, target: done.target }))
        return done.value
      })
      audited = true
      return value
    }
  }
  const tools = options.tools ? options.tools(context, caller) : serverTools(context)

  const limited = await limit()
  if (limited) return limited

  // ontology:write is effective only while the workspace's setting names the owner's role: read on every call.
  // A call that names no workspace among several is offered what any of them allows.
  const effective: Scope[] =
    at.kind === 'unchosen' ? await unionScopes(caller, at.candidates, options.authorizer) : await effectiveScopes(caller, options.authorizer)
  if (effective.length === 0) {
    await record({ action: 'mcp.auth', outcome: 'denied' })
    return refusal(checkScope(effective, 'docket:read', options.wording))
  }

  if (!protocolFirst) {
    const unsupported = await protocol()
    if (unsupported) return unsupported
  }

  if ('invalid' in body) {
    await record({ action: 'mcp.request', outcome: 'invalid' })
    if (body.invalid === 'too-large') return respond(413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'The request is too large.' } })
    if (body.invalid === 'not-json') return respond(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'The body is not JSON.' } })
    return respond(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Send one JSON-RPC message per POST.' } })
  }

  // A tool the credential's effective scopes do not reach is refused as the MCP authorization spec says: 403 insufficient_scope.
  const needed = toolName ? scopeOf(tools, toolName) : null
  const refused = needed ? checkScope(effective, needed, options.wording) : null
  if (refused) {
    await record({ action, outcome: 'denied', args, target })
    return refusal(refused)
  }

  const source =
    at.kind === 'unchosen'
      ? (options.unchosenSource?.(at) ?? unchosenSourceOf(at))
      : options.source
        ? options.source(caller)
        : storeSource(store, caller.workspaceId)
  const offered = registryFor(tools, effective)
  const registry = options.registry ? options.registry(offered, at) : offered
  // A deployment's own tools link their results to its viewer through the MCP server's context.
  const server = createMcpServer({ source, tools: registry, appFile: options.appFile, ...(options.tools ? { viewer: links.viewer } : {}) })
  let response: JsonRpcResponse | null
  try {
    response = (await server.handle(body.message)) as JsonRpcResponse | null
  } catch (cause) {
    options.onError?.(cause)
    response = { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32603, message: 'The server failed to answer.' } }
  }
  if (method === 'initialize' && response?.result) {
    const serverInfo = serverInfoFor()
    response = {
      ...response,
      result: {
        ...response.result,
        instructions: instructionsFor(),
        ...(serverInfo ? { serverInfo } : {})
      }
    }
  }
  if (!audited) await record({ action, outcome: outcomeOf(response), args, target })
  // A notification or a response sent to the server: accepted, nothing to say (Streamable HTTP).
  if (!response) return respond(202, null)
  return respond(200, response)
}

/**
 * What an account with no workspace yet answers: enough for a client to
 * initialize and find that out without creating one. A body that is not one
 * JSON-RPC message is answered as a JSON-RPC error.
 */
async function emptyAnswer(
  body: Body,
  message: Message | null,
  method: string,
  params: Record<string, unknown>,
  toolName: string | null,
  answer: { listTool: ToolDefinition; listed: string; refused: string; instructions: string; serverInfo: ServerInfo }
): Promise<JsonRpcResponse | null> {
  const id = message?.id ?? null
  if ('invalid' in body) {
    return {
      jsonrpc: '2.0',
      id: null,
      error: {
        code: body.invalid === 'not-json' ? -32700 : -32600,
        message: body.invalid === 'not-json' ? 'The body is not JSON.' : body.invalid === 'too-large' ? 'The request is too large.' : 'Send one JSON-RPC message per POST.'
      }
    }
  }
  if (method === 'initialize') {
    const asked = typeof params.protocolVersion === 'string' && PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0]
    return { jsonrpc: '2.0', id, result: { protocolVersion: asked, capabilities: { tools: { listChanged: false } }, serverInfo: answer.serverInfo, instructions: answer.instructions } }
  }
  if (method.startsWith('notifications/')) return null
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: [answer.listTool] } }
  if (method === 'tools/call' && toolName === answer.listTool.name) {
    const args = isObject(params.arguments) ? params.arguments : {}
    return Object.keys(args).length
      ? { jsonrpc: '2.0', id, error: { code: -32602, message: `${answer.listTool.name} takes no arguments.` } }
      : { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: answer.listed }], structuredContent: { dockets: [] } } }
  }
  if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [] } }
  if (method === 'tools/call') return { jsonrpc: '2.0', id, error: { code: -32602, message: answer.refused } }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
}
