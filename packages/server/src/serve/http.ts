import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'

import type { OntologyAccess, UiMcpCredentials, UiMcpToken } from '@chrisjowen/docket/host'

import { effectiveScopes, checkScope } from '../auth/effective.js'
import { SCOPES, type Scope } from '../auth/scopes.js'
import { checkoutProblem } from '../docket.js'
import { CORS_HEADERS, MAX_BODY_BYTES, bearerChallenge, credentialInUrl, handleMcp } from '../mcp/handler.js'
import { WRITE_TOOL_NAMES } from '../mcp/tools/index.js'
import type { AuditOutcome } from '../ports.js'
import { fileAuditLog, type ServeBackend, type ServedWorkspace } from './backend.js'
import type { ServeConfig, TokenRecord } from './config.js'
import { consentPage, oauthProblemPage } from './oauth-page.js'
import { OAUTH_ACCESS_PREFIX, OAUTH_REFRESH_PREFIX, OAuthError, listConnections, oauthServer, type AuthorizeRequest } from './oauth.js'
import { TOKEN_PREFIX, listTokens, tokenAuth, type ServeResource, type TokenPrincipal } from './tokens.js'

/*
 * `docket serve`'s HTTP surface, over a backend:
 *
 *   GET  /healthz, /readyz                the process is up; its store answers
 *   POST /mcp/{workspace}                 the workspace's MCP endpoint (Streamable HTTP, JSON answers)
 *   POST /mcp                             the same, when the server serves one workspace
 *   POST /mcp/{org}/{workspace}           the same, at the path Docket Cloud's links use
 *   /api/w/{workspace}/{me,documents,documents/push}
 *   /api/o/{org}/w/{workspace}/...        the documents API `docket cloud link|push|pull|status` call
 *   POST /api/w/{workspace}/rebuild       an owner or admin rebuilds the workspace's projections
 *   /login, /logout, /, /api/...          docket open's page and reads, after signing in with a token
 *   GET  /.well-known/oauth-authorization-server, /oauth/register, /oauth/authorize, /oauth/token
 *                                         OAuth sign-in for MCP clients, each acting as one token (oauth.ts)
 *
 * Every credential is a bearer token in the Authorization header - never a
 * URL, which ends up in logs. The org in Docket Cloud's paths is ignored:
 * this server has one tenant.
 */

const VERSION = (() => {
  try {
    return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version
  } catch {
    return '0.0.0'
  }
})()

/** What `GET /healthz` names itself. */
export const SERVICE = 'docket-serve'

/** The session cookie the page signs in with: an opaque id, never the token. */
export const SESSION_COOKIE = 'docket_session'
const SESSION_MS = 12 * 60 * 60 * 1000

/** Refused credentials from one address before it is turned away for a minute. */
const REFUSALS_PER_MINUTE = 30

interface Session {
  token: string
  tokenSha256: string
  slug: string
  expires: number
}

export interface ServeHandlerOptions {
  config: ServeConfig
  backend: ServeBackend
  /** The URL clients reach the server at, without a trailing slash. */
  baseUrl: string
}

const json = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers })
  response.end(JSON.stringify(body))
}

const problem = (response: ServerResponse, status: number, error: string, description: string, headers: Record<string, string> = {}): void =>
  json(response, status, { error, error_description: description }, headers)

/** The request's body, up to the MCP endpoint's cap; null when it is larger. */
const bodyOf = (request: IncomingMessage): Promise<Buffer | null> =>
  new Promise((done, fail) => {
    const chunks: Buffer[] = []
    let size = 0
    let over = false
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) over = true
      else chunks.push(chunk)
    })
    request.on('error', fail)
    request.on('end', () => done(over ? null : Buffer.concat(chunks)))
  })

const cookieOf = (request: IncomingMessage, name: string): string | null => {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return rest.join('=')
  }
  return null
}

/** Whether a body is a call to one of the write tools. */
const writeCall = (body: Buffer | null): boolean => {
  try {
    const message = JSON.parse(body?.toString('utf8') ?? 'null') as { method?: unknown; params?: { name?: unknown } } | null
    return message?.method === 'tools/call' && (WRITE_TOOL_NAMES as readonly unknown[]).includes(message.params?.name)
  } catch {
    return false
  }
}

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** The sign-in page: a token, and which workspace to browse when there are several. */
function loginPage(workspaces: readonly ServedWorkspace[], error?: string): string {
  const choose =
    workspaces.length > 1
      ? `<label>Workspace <select name="workspace">${workspaces.map((each) => `<option>${escapeHtml(each.slug)}</option>`).join('')}</select></label>`
      : `<input type="hidden" name="workspace" value="${escapeHtml(workspaces[0]?.slug ?? '')}">`
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in · Docket</title><style>
body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f5f2;color:#1d1d1b}
form{background:#fff;padding:2rem;border-radius:12px;box-shadow:0 1px 3px #0002;display:grid;gap:1rem;width:min(26rem,calc(100vw - 2rem))}
h1{font-size:1.25rem;margin:0}label{display:grid;gap:.25rem;font-size:.9rem}input,select,button{font:inherit;padding:.5rem .75rem;border:1px solid #ccc;border-radius:8px}
button{background:#1d1d1b;color:#fff;border:0;cursor:pointer}.error{color:#a12a1a;margin:0}p{margin:0;color:#555;font-size:.9rem}
@media (prefers-color-scheme:dark){body{background:#161615;color:#eee}form{background:#22221f}input,select{background:#161615;color:#eee;border-color:#444}button{background:#eee;color:#161615}p{color:#aaa}}
</style></head><body><form method="post" action="/login"><h1>Sign in to Docket</h1>
<p>Paste a token from <code>docket serve token create</code>. It is checked here and never kept in the browser.</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
<label>Token <input name="token" type="password" autocomplete="off" required autofocus></label>${choose}
<button type="submit">Sign in</button></form></body></html>`
}

/** The request handler: one function for the whole server. */
export function serveHandler(options: ServeHandlerOptions): {
  handle(request: IncomingMessage, response: ServerResponse): Promise<void>
} {
  const { config, backend, baseUrl } = options
  const auth = tokenAuth(config)
  const audit = fileAuditLog(`${config.dataDir}/audit.jsonl`, (id) => backend.workspaces.find((each) => each.id === id)?.slug ?? id)
  const sessions = new Map<string, Session>()
  const oauth = oauthServer({ config, baseUrl, slugs: backend.workspaces.map((workspace) => workspace.slug), byName: auth.byName })
  /** What MCP accepts: a server token, or an access token an OAuth sign-in issued as one. */
  const mcpAuthenticator = {
    resolve: (bearer: string, resource: ServeResource) => (bearer.startsWith(OAUTH_ACCESS_PREFIX) ? oauth.resolve(bearer, resource) : auth.authenticator.resolve(bearer, resource))
  }
  /** Authorization requests waiting for a person's answer: the browser session they were shown to, if any. */
  const pending = new Map<string, { request: AuthorizeRequest; session: string | null; expires: number }>()
  const CREDENTIAL_PREFIXES = [TOKEN_PREFIX, OAUTH_ACCESS_PREFIX, OAUTH_REFRESH_PREFIX]
  const refusals = new Map<string, { count: number; since: number }>()
  /**
   * What the signed-in browser may do to the ontology on the Schema page: as
   * its token's scopes say (`ontology:propose` drafts, `ontology:write`
   * publishes), and nothing from a page on another origin.
   */
  const ontologyAccess = async (request: IncomingMessage): Promise<OntologyAccess | null> => {
    const session = await sessionOf(request)
    const workspace = session ? workspaceOf(session.slug) : undefined
    const record = session ? await auth.byName(session.token) : null
    if (!session || !workspace || !record) return null
    const origin = request.headers.origin
    const own = new URL(baseUrl).origin
    if (origin !== undefined && origin !== own && origin !== `${secure(request) ? 'https' : 'http'}://${request.headers.host ?? ''}`) return null
    const principal = { subject: `token:${record.name}`, workspaceId: workspace.id, scopes: record.scopes, actor: `token:${record.name}`, token: record.name, slug: session.slug }
    const scopes = await effectiveScopes(principal, auth.authorizer)
    return {
      propose: scopes.includes('ontology:propose'),
      publish: scopes.includes('ontology:write'),
      write: scopes.includes('docket:write'),
      // Accepting a proposal regardless is an owner's or admin's, as Docket Cloud's Decide proposals is.
      decide: scopes.includes('docket:write') && (record.role === 'owner' || record.role === 'admin'),
      writer: { actor: `token:${record.name}`, label: `${record.name} via docket serve`, ...(record.actsFor ? { principal: record.actsFor } : {}) }
    }
  }
  /**
   * What the MCP page shows of the server's tokens: the signed-in one, and -
   * for an owner's or admin's - every token that opens this workspace. Names,
   * roles and prefixes only; the tokens themselves are never kept.
   */
  const credentials = async (request: IncomingMessage): Promise<UiMcpCredentials | null> => {
    const session = await sessionOf(request)
    const record = session ? await auth.byName(session.token) : null
    if (!session || !record) return null
    const reaching = (await listTokens(config)).filter((token) => token.workspaces.includes('*') || token.workspaces.includes(session.slug))
    const listed = (token: TokenRecord & { inConfig: boolean }): UiMcpToken => ({
      name: token.name,
      prefix: token.prefix ?? null,
      role: token.role,
      scopes: [...token.scopes],
      workspaces: [...token.workspaces],
      actsFor: token.actsFor ?? null,
      createdAt: token.createdAt ?? null,
      inConfig: token.inConfig
    })
    const you = reaching.find((token) => token.name === record.name)
    const manages = record.role === 'owner' || record.role === 'admin'
    const connections = (await listConnections(config))
      .filter((connection) => connection.workspace === session.slug && (manages || connection.token === record.name))
      .map(({ id, name, token, scopes, createdAt, expiresAt }) => ({ id, name, token, scopes: [...scopes], createdAt, expiresAt }))
    return { you: you ? listed(you) : null, tokens: manages ? reaching.map(listed) : null, connections, signIn: true }
  }
  const views = new Map(backend.workspaces.map((workspace) => [workspace.slug, backend.readViews(workspace, { ontology: ontologyAccess, mcpPath: `/mcp/${workspace.slug}`, credentials })]))

  const workspaceOf = (slug: string | undefined): ServedWorkspace | null => backend.workspaces.find((each) => each.slug === slug) ?? null
  const resourceOf = (workspace: ServedWorkspace, url: string): ServeResource => ({ url, workspaceId: workspace.id, slug: workspace.slug })
  const addressOf = (request: IncomingMessage) => request.socket.remoteAddress ?? null
  const refused = (ip: string | null) => {
    const key = ip ?? 'unknown'
    const now = Date.now()
    const entry = refusals.get(key)
    return entry !== undefined && now - entry.since < 60_000 && entry.count >= REFUSALS_PER_MINUTE
  }
  const refuse = async (request: IncomingMessage, action: string, outcome: AuditOutcome) => {
    const key = addressOf(request) ?? 'unknown'
    const now = Date.now()
    for (const [address, entry] of refusals) if (now - entry.since >= 60_000) refusals.delete(address)
    const entry = refusals.get(key)
    refusals.set(key, entry && now - entry.since < 60_000 ? { count: entry.count + 1, since: entry.since } : { count: 1, since: now })
    await audit.line({
      at: new Date().toISOString(),
      workspace: null,
      actor: 'anonymous',
      action,
      outcome,
      target: [],
      latencyMs: 0,
      requestId: randomUUID(),
      ip: addressOf(request),
      userAgent: request.headers['user-agent'] ?? null
    })
  }

  async function mcp(request: IncomingMessage, response: ServerResponse, workspace: ServedWorkspace | null, resourceUrl: string): Promise<void> {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, CORS_HEADERS)
      response.end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { ...CORS_HEADERS, allow: 'POST, OPTIONS', 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'This MCP endpoint answers POST: one JSON-RPC message (Streamable HTTP), answered as JSON.' }))
      return
    }
    const body = await bodyOf(request)
    const headers = new Headers()
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === 'string') headers.set(name, value)
      else if (Array.isArray(value)) headers.set(name, value.join(', '))
    }
    const fetchRequest = new Request(new URL(request.url ?? '/', baseUrl), {
      method: 'POST',
      headers,
      // Over the cap: a body the handler measures as too large.
      body: body ?? Buffer.alloc(MAX_BODY_BYTES + 1, 32)
    })
    const parts = workspace ? backend.mcp(workspace) : null
    const answer = await handleMcp<TokenPrincipal, ServeResource>(fetchRequest, {
      resourceUrl,
      resource: workspace ? resourceOf(workspace, resourceUrl) : null,
      authenticator: mcpAuthenticator,
      authorizer: auth.authorizer,
      audit: () => audit,
      store: (principal) => (parts as NonNullable<typeof parts>).store(principal),
      query: (principal) => (parts as NonNullable<typeof parts>).query(principal),
      ...(parts?.tools ? { tools: parts.tools } : {}),
      ...(parts?.source ? { source: parts.source } : {}),
      ...(parts?.modelGate ? { modelGate: parts.modelGate } : {}),
      links: () => ({ viewer: `${baseUrl}/`, ontologyHistory: `${baseUrl}/` }),
      writerLabel: async (principal) => `${principal.connection ? `${principal.connection} as ${principal.token}` : principal.token} via docket serve`,
      refusedCredentials: {
        blocked: () => (refused(addressOf(request)) ? new Response(JSON.stringify({ error: 'rate_limited', error_description: 'Too many refused credentials from this address; try again in a minute.' }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '60' } }) : null),
        record: (action, outcome) => refuse(request, action, outcome)
      },
      tokenPrefixes: CREDENTIAL_PREFIXES,
      requestId: randomUUID(),
      ip: addressOf(request),
      userAgent: request.headers['user-agent'] ?? null,
      serverInfo: { name: SERVICE, title: 'Docket', version: VERSION },
      onError: (cause) => console.error(`docket serve: an MCP call failed: ${cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)}`)
    })
    // A write brings the projections up to date in the background.
    if (workspace && answer.status === 200 && writeCall(body)) backend.written(workspace)
    const out: Record<string, string> = {}
    answer.headers.forEach((value, name) => {
      out[name] = value
    })
    response.writeHead(answer.status, out)
    response.end(Buffer.from(await answer.arrayBuffer()))
  }

  /** The documents API's pipeline: a bearer for the workspace, its effective scopes, one audit line. */
  async function cli(request: IncomingMessage, response: ServerResponse, url: URL, workspace: ServedWorkspace | null, route: string): Promise<void> {
    const resourceUrl = `${baseUrl}/mcp/${workspace?.slug ?? ''}`
    const challenge = (refusal?: Parameters<typeof bearerChallenge>[1]) => ({ 'www-authenticate': bearerChallenge(resourceUrl, refusal) })
    if (refused(addressOf(request))) return problem(response, 429, 'rate_limited', 'Too many refused credentials from this address; try again in a minute.', { 'retry-after': '60' })
    if (credentialInUrl(url, CREDENTIAL_PREFIXES)) {
      await refuse(request, 'cli.auth', 'invalid')
      return problem(response, 400, 'invalid_request', 'Send the token in the Authorization header, never in the URL.')
    }
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.authorization ?? '')?.[1] ?? null
    if (!bearer) return problem(response, 401, 'invalid_token', 'Send Authorization: Bearer <token>.', challenge())
    const principal = workspace ? await auth.authenticator.resolve(bearer, resourceOf(workspace, resourceUrl)) : null
    if (!workspace || !principal) {
      await refuse(request, 'cli.auth', 'denied')
      if (!workspace && (await auth.lookup(bearer))) return problem(response, 404, 'not_found', 'There is no such workspace on this server.')
      return problem(response, 401, 'invalid_token', 'This token is not valid for this workspace.', challenge({ error: 'invalid_token', description: 'This token is not valid for this workspace.' }))
    }
    const started = performance.now()
    const requestId = randomUUID()
    const effective = await effectiveScopes(principal, auth.authorizer)
    const role = await auth.authorizer.role(principal)
    const action = `cli.${route.replace('/', '.')}`
    const done = (outcome: AuditOutcome, target: string[] = []) =>
      audit.record(null, { workspaceId: workspace.id, actor: principal.actor, action, outcome, target, latencyMs: Math.round(performance.now() - started), requestId, ip: addressOf(request), userAgent: request.headers['user-agent'] ?? null })
    if (effective.length === 0 || role === null) {
      await done('denied')
      return problem(response, 401, 'invalid_token', 'This token no longer grants anything on this server.', challenge({ error: 'invalid_token' }))
    }
    const needs = (scope: Scope): boolean => {
      const refusal = checkScope(effective, scope)
      if (!refusal) return true
      void done('denied')
      const scopeOf = 'scope' in refusal ? refusal.scope : undefined
      problem(response, refusal.status, refusal.error, refusal.description, challenge({ error: refusal.error, description: refusal.description, ...(scopeOf ? { scope: scopeOf } : {}) }))
      return false
    }
    const method = request.method ?? 'GET'
    const only = (allowed: string): boolean => {
      if (method === allowed) return true
      problem(response, 405, 'invalid_request', `${url.pathname} answers ${allowed}.`, { allow: allowed })
      return false
    }

    if (route === 'me') {
      if (!only('GET')) return
      await done('ok')
      return json(response, 200, {
        login: principal.token,
        org: 'self',
        workspace: workspace.slug,
        role,
        scopes: effective,
        token: { kind: 'api', id: principal.token, expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString() }
      })
    }

    if (route === 'documents') {
      if (!only('GET') || !needs('docket:read')) return
      const query = url.searchParams
      const origin = query.get('origin')
      if (origin !== 'cli' && origin !== 'cloud') return problem(response, 400, 'invalid_request', 'origin is cli or cloud.')
      const originRef = query.get('originRef')
      if ((origin === 'cli') !== (originRef !== null)) return problem(response, 400, 'invalid_request', 'originRef is the checkout, with origin=cli only.')
      const include = query.get('include')
      if (include !== null && (include !== 'raw' || origin !== 'cloud')) return problem(response, 400, 'invalid_request', 'include is raw with origin=cloud, or left out.')
      const cursor = query.get('cursor')
      const after = cursor === null ? undefined : Buffer.from(cursor, 'base64url').toString('utf8')
      if (cursor !== null && (after === '' || Buffer.from(after ?? '', 'utf8').toString('base64url') !== cursor)) {
        return problem(response, 400, 'invalid_request', 'cursor is the next value of the previous page.')
      }
      const page = await backend.documents(workspace, { origin, ...(originRef !== null ? { originRef } : {}), raw: include === 'raw', ...(after !== undefined ? { after } : {}), limit: 500 })
      await done('ok')
      return json(response, 200, { documents: page.documents, ...(page.next ? { next: Buffer.from(page.next, 'utf8').toString('base64url') } : {}) })
    }

    if (route === 'documents/push') {
      if (!only('POST') || !needs('docket:write')) return
      const raw = await bodyOf(request)
      let body: Record<string, unknown>
      try {
        const parsed: unknown = raw === null ? null : JSON.parse(raw.toString('utf8'))
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
        body = parsed as Record<string, unknown>
      } catch {
        return problem(response, raw === null ? 413 : 400, 'invalid_request', raw === null ? 'The push is too large: send it in smaller batches.' : 'Send a JSON object.')
      }
      const { checkout, dryRun, upsert = [], remove = [] } = body
      const checkoutIssue = checkoutProblem(checkout)
      if (checkoutIssue) return problem(response, 400, 'invalid_request', checkoutIssue)
      if (dryRun !== undefined && typeof dryRun !== 'boolean') return problem(response, 400, 'invalid_request', 'dryRun is true or false.')
      const isFile = (value: unknown): value is { path: string; raw: string } =>
        typeof value === 'object' && value !== null && typeof (value as { path?: unknown }).path === 'string' && typeof (value as { raw?: unknown }).raw === 'string'
      if (!Array.isArray(upsert) || !upsert.every(isFile)) return problem(response, 400, 'invalid_request', 'upsert is a list of { path, raw } strings.')
      if (!Array.isArray(remove) || !remove.every((path) => typeof path === 'string')) return problem(response, 400, 'invalid_request', 'remove is a list of paths.')
      const result = await backend.push(
        workspace,
        { actor: principal.actor, label: `${principal.token} via docket serve`, requestId },
        { checkout: checkout as string, upsert: upsert.map(({ path, raw: text }) => ({ path, raw: text })), remove: remove as string[] },
        dryRun === true
      )
      await done(result.ok ? 'ok' : 'invalid', [checkout as string])
      return json(response, 200, result)
    }

    if (route === 'rebuild') {
      if (!only('POST') || !needs('docket:write')) return
      if (role !== 'owner' && role !== 'admin') {
        await done('denied')
        return problem(response, 403, 'insufficient_role', 'Only an owner or admin token rebuilds the projections.')
      }
      await backend.rebuild(workspace)
      await done('ok')
      return json(response, 200, { rebuilt: workspace.slug })
    }

    return problem(response, 404, 'not_found', `No API at ${url.pathname}.`)
  }

  /** The signed-in browser's session, checked against its token's current scopes: a revoked or narrowed token ends it. */
  async function sessionOf(request: IncomingMessage): Promise<Session | null> {
    const id = cookieOf(request, SESSION_COOKIE)
    const session = id ? sessions.get(id) : undefined
    if (!id || !session) return null
    const workspace = workspaceOf(session.slug)
    const found = await auth.byName(session.token)
    const record = found?.sha256 === session.tokenSha256 ? found : null
    const principal = workspace && record ? { subject: `token:${record.name}`, workspaceId: workspace.id, scopes: record.scopes, actor: `token:${record.name}`, token: record.name, slug: session.slug } : null
    const effective = principal ? await effectiveScopes(principal, auth.authorizer) : []
    if (session.expires < Date.now() || !effective.includes('docket:read')) {
      sessions.delete(id)
      return null
    }
    return session
  }

  const secure = (request: IncomingMessage) => baseUrl.startsWith('https:') || request.headers['x-forwarded-proto'] === 'https'

  async function login(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(loginPage(backend.workspaces))
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'GET, POST' })
      response.end()
      return
    }
    const fail = (status: number, message: string) => {
      response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(loginPage(backend.workspaces, message))
    }
    if (refused(addressOf(request))) return fail(429, 'Too many refused tokens from this address; try again in a minute.')
    const raw = await bodyOf(request)
    const form = new URLSearchParams(raw?.toString('utf8') ?? '')
    const token = form.get('token')?.trim() ?? ''
    const workspace = workspaceOf(form.get('workspace') ?? backend.workspaces[0]?.slug)
    const principal = workspace && token ? await auth.authenticator.resolve(token, resourceOf(workspace, `${baseUrl}/mcp/${workspace.slug}`)) : null
    if (!workspace || !principal || !(await effectiveScopes(principal, auth.authorizer)).includes('docket:read')) {
      await refuse(request, 'ui.login', 'denied')
      return fail(401, 'That token does not open this workspace.')
    }
    const id = randomBytes(24).toString('base64url')
    for (const [sessionId, entry] of sessions) if (entry.expires < Date.now()) sessions.delete(sessionId)
    sessions.set(id, { token: principal.token, tokenSha256: createHash('sha256').update(token, 'utf8').digest('hex'), slug: workspace.slug, expires: Date.now() + SESSION_MS })
    await audit.record(null, { workspaceId: workspace.id, actor: principal.actor, action: 'ui.login', outcome: 'ok', target: [], latencyMs: 0, requestId: randomUUID(), ip: addressOf(request), userAgent: request.headers['user-agent'] ?? null })
    response.writeHead(303, {
      location: '/',
      'set-cookie': `${SESSION_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${secure(request) ? '; Secure' : ''}`
    })
    response.end()
  }

  /** `/oauth/register` and `/oauth/token`: JSON answers, open to any origin (CORS), as OAuth clients call them. */
  async function oauthEndpoint(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (request.method === 'OPTIONS') return void response.writeHead(204, CORS_HEADERS).end()
    if (request.method !== 'POST') return problem(response, 405, 'invalid_request', `${path} answers POST.`, { ...CORS_HEADERS, allow: 'POST, OPTIONS' })
    if (refused(addressOf(request))) return problem(response, 429, 'rate_limited', 'Too many refused requests from this address; try again in a minute.', { ...CORS_HEADERS, 'retry-after': '60' })
    const raw = (await bodyOf(request))?.toString('utf8')
    if (raw === undefined) return problem(response, 413, 'invalid_request', 'The request is too large.', CORS_HEADERS)
    const isJson = (request.headers['content-type'] ?? '').includes('application/json')
    try {
      if (path === '/oauth/register') {
        let body: unknown = null
        try {
          body = JSON.parse(raw)
        } catch {
          throw new OAuthError('invalid_client_metadata', 'Send the client metadata as JSON.')
        }
        return json(response, 201, await oauth.register(body), CORS_HEADERS)
      }
      const form = isJson ? new URLSearchParams(Object.entries(JSON.parse(raw || '{}') as Record<string, string>)) : new URLSearchParams(raw)
      const answer = await oauth.token(form)
      return json(response, 200, answer, { ...CORS_HEADERS, pragma: 'no-cache' })
    } catch (cause) {
      if (!(cause instanceof OAuthError)) {
        if (cause instanceof SyntaxError) return problem(response, 400, 'invalid_request', 'The body is not JSON.', CORS_HEADERS)
        throw cause
      }
      if (cause.error === 'invalid_grant') await refuse(request, 'oauth.token', 'denied')
      return problem(response, cause.status, cause.error, cause.message, CORS_HEADERS)
    }
  }

  /**
   * `/oauth/authorize`: the person allows or refuses an MCP client, signed in
   * already or with a token pasted here. The answer counts only from this
   * server's own page: a request shown to a signed-in browser is answered by
   * that same session, and a page on another origin is refused.
   */
  async function authorize(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const html = (status: number, body: string, headers: Record<string, string> = {}) => {
      response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'", ...headers })
      response.end(body)
    }
    const redirect = (location: string) => {
      response.writeHead(303, { location, 'cache-control': 'no-store' })
      response.end()
    }
    const now = Date.now()
    for (const [id, entry] of pending) if (entry.expires < now) pending.delete(id)
    const sessionId = cookieOf(request, SESSION_COOKIE)
    const session = await sessionOf(request)
    const signedIn = async () => {
      const record = session ? await auth.byName(session.token) : null
      return record ? { name: record.name, role: record.role } : null
    }
    const show = async (id: string, entry: { request: AuthorizeRequest }, error?: string, status = 200) =>
      html(
        status,
        consentPage({
          request: id,
          client: entry.request.client.name,
          redirectHost: new URL(entry.request.redirectUri).host,
          scopes: entry.request.scopes,
          workspace: entry.request.workspace,
          workspaces: backend.workspaces.map((workspace) => workspace.slug),
          signedIn: await signedIn(),
          error
        })
      )

    if (request.method === 'GET') {
      const checked = await oauth.authorizeRequest(url.searchParams)
      if ('error' in checked) return checked.redirect ? redirect(checked.redirect) : html(400, oauthProblemPage(checked.description))
      const id = randomBytes(24).toString('base64url')
      pending.set(id, { request: checked.ok, session: session ? sessionId : null, expires: now + 10 * 60 * 1000 })
      return show(id, { request: checked.ok })
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'GET, POST' })
      response.end()
      return
    }
    const origin = request.headers.origin
    if (origin !== undefined && origin !== new URL(baseUrl).origin && origin !== `${secure(request) ? 'https' : 'http'}://${request.headers.host ?? ''}`) {
      return html(403, oauthProblemPage('Answer on this server’s own page.'))
    }
    const form = new URLSearchParams((await bodyOf(request))?.toString('utf8') ?? '')
    const id = form.get('request') ?? ''
    const entry = pending.get(id)
    if (!entry) return html(400, oauthProblemPage('This sign-in has expired. Start connecting again from the client.'))
    if (form.get('decision') !== 'allow') {
      pending.delete(id)
      return redirect(oauth.refused(entry.request))
    }
    const slug = entry.request.workspace ?? form.get('workspace') ?? ''
    const workspace = workspaceOf(slug)
    if (!workspace) return show(id, entry, 'Pick a workspace this server serves.', 400)
    const pasted = form.get('token')?.trim() ?? ''
    let record = null
    if (pasted) {
      if (refused(addressOf(request))) return show(id, entry, 'Too many refused tokens from this address; try again in a minute.', 429)
      record = await auth.lookup(pasted)
    } else if (session && entry.session !== null && entry.session === sessionId) {
      record = await auth.byName(session.token)
    }
    // The token must open the workspace and still read it, as its role says now.
    const opens =
      record && (record.workspaces.includes('*') || record.workspaces.includes(workspace.slug))
        ? (await effectiveScopes({ subject: `token:${record.name}`, workspaceId: workspace.id, scopes: record.scopes, actor: `token:${record.name}`, token: record.name, slug: workspace.slug }, auth.authorizer)).includes('docket:read')
        : false
    if (!record || !opens) {
      await refuse(request, 'oauth.authorize', 'denied')
      return show(id, entry, pasted ? 'That token does not open this workspace.' : 'Sign in with a token to allow this connection.', 401)
    }
    pending.delete(id)
    await audit.record(null, { workspaceId: workspace.id, actor: `token:${record.name}`, action: 'oauth.authorize', outcome: 'ok', target: [entry.request.client.name], latencyMs: 0, requestId: randomUUID(), ip: addressOf(request), userAgent: request.headers['user-agent'] ?? null })
    return redirect(oauth.grant(entry.request, record, workspace.slug, form.get('read_only') === 'on'))
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', baseUrl)
    const path = url.pathname

    if (path === '/healthz') return json(response, 200, { status: 'ok', service: SERVICE, version: VERSION, store: backend.kind })
    if (path === '/readyz') {
      const ready = await backend.ready()
      return json(response, ready.ok ? 200 : 503, { status: ready.ok ? 'ready' : 'unavailable', detail: ready.detail })
    }

    const metadata = /^\/\.well-known\/oauth-protected-resource(\/mcp(?:\/.*)?)$/.exec(path)
    if (metadata) {
      return json(response, 200, {
        resource: `${baseUrl}${metadata[1]}`,
        authorization_servers: [baseUrl],
        bearer_methods_supported: ['header'],
        scopes_supported: SCOPES,
        resource_name: 'Docket (docket serve)',
        resource_documentation: 'https://github.com/chrisjowen/docket/blob/main/docs/self-hosting.md'
      })
    }

    const mcpPath = /^\/mcp(?:\/([^/]+))?(?:\/([^/]+))?\/?$/.exec(path)
    if (mcpPath) {
      const [, first, second] = mcpPath
      const slug = second ?? first
      const single = backend.workspaces.length === 1 ? backend.workspaces[0] : undefined
      const workspace = slug === undefined ? (single ?? null) : workspaceOf(slug)
      if (slug === undefined && !single && request.method === 'POST') {
        return problem(response, 404, 'not_found', `This server serves several workspaces: connect to /mcp/<workspace>, one of ${backend.workspaces.map((each) => each.slug).join(', ')}.`)
      }
      return mcp(request, response, workspace, workspace ? `${baseUrl}${slug === undefined ? '/mcp' : `/mcp/${workspace.slug}`}` : `${baseUrl}${path}`)
    }

    const api = /^\/api\/(?:o\/[^/]+\/)?w\/([^/]+)\/(me|documents|documents\/push|rebuild)\/?$/.exec(path)
    if (api) return cli(request, response, url, workspaceOf(api[1]), api[2] as string)

    if (path === '/.well-known/oauth-authorization-server') {
      if (request.method === 'OPTIONS') return void response.writeHead(204, CORS_HEADERS).end()
      return json(response, 200, oauth.metadata(), CORS_HEADERS)
    }
    if (path === '/oauth/register' || path === '/oauth/token') return oauthEndpoint(request, response, path)
    if (path === '/oauth/authorize') return authorize(request, response, url)

    if (!config.ui) return problem(response, 404, 'not_found', `No route at ${path}.`)
    if (path === '/login') return login(request, response)
    if (path === '/logout') {
      const id = cookieOf(request, SESSION_COOKIE)
      if (id) sessions.delete(id)
      response.writeHead(303, { location: '/login', 'set-cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` })
      response.end()
      return
    }
    // A token in the page's URL is refused like anywhere else.
    if (credentialInUrl(url, CREDENTIAL_PREFIXES)) return problem(response, 400, 'invalid_request', 'Never put a token in a URL.')
    const session = await sessionOf(request)
    if (!session) {
      if (path === '/api' || path.startsWith('/api/')) return problem(response, 401, 'invalid_token', 'Sign in at /login first.')
      // The page's own assets load before sign-in only through the sign-in page, which has none.
      response.writeHead(303, { location: '/login' })
      response.end()
      return
    }
    const page = views.get(session.slug)
    if (!page) return problem(response, 404, 'not_found', 'That workspace is no longer served here.')
    const method = request.method ?? 'GET'
    const audited = ['/api/ontology', '/api/proposals', '/api/documents', '/api/records'].find((base) => path === base || path.startsWith(`${base}/`))
    if (method === 'GET' || method === 'HEAD' || !audited) return page(request, response)
    const started = performance.now()
    let failed = true
    try {
      await page(request, response)
      failed = false
    } finally {
      const status = response.statusCode
      const outcome: AuditOutcome = failed || status >= 500 ? 'error' : status === 401 || status === 403 ? 'denied' : status >= 400 ? 'invalid' : 'ok'
      const workspace = workspaceOf(session.slug)
      await audit.record(null, {
        workspaceId: workspace?.id ?? null,
        actor: `token:${session.token}`,
        action: `ui.${audited.slice('/api/'.length)} ${method} ${path.slice(audited.length) || '/'}`,
        outcome,
        target: [],
        latencyMs: Math.round(performance.now() - started),
        requestId: randomUUID(),
        ip: addressOf(request),
        userAgent: request.headers['user-agent'] ?? null
      })
    }
  }

  return {
    async handle(request, response) {
      try {
        await handle(request, response)
      } catch (cause) {
        console.error(`docket serve: ${request.method} ${request.url} failed: ${cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)}`)
        if (!response.headersSent) problem(response, 500, 'server_error', 'The server failed to answer.')
        else response.destroy()
      }
    }
  }
}

