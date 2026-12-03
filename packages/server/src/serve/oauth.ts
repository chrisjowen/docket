import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { withLockFile } from '@chrisjowen/docket/host'
import { parse, stringify } from 'yaml'

import { SCOPES, isScope, type Scope } from '../auth/scopes.js'
import type { ServeConfig, TokenRecord } from './config.js'
import { readTokensFile, type ServeResource, type TokenPrincipal } from './tokens.js'

/*
 * `docket serve`'s OAuth sign-in for MCP clients that connect only with
 * OAuth (Claude's custom connectors and other MCP hosts): an authorization
 * server as the MCP authorization spec asks - its metadata (RFC 8414), open
 * client registration (RFC 7591), the authorization code grant with PKCE
 * (S256 only) bound to one workspace's MCP URL (RFC 8707), and rotating
 * refresh tokens. A server with no accounts signs a person in with one of its
 * own tokens: a connection acts as that token, never beyond it - its scopes
 * are cut to the token's on every call, its role is the token's, and revoking
 * the token ends the connection. Only hashes are kept, in the data
 * directory's `oauth.yaml`.
 */

/** What an access token begins with, so one pasted into a URL is recognised and refused. */
export const OAUTH_ACCESS_PREFIX = 'dka_'
/** What a refresh token begins with. */
export const OAUTH_REFRESH_PREFIX = 'dkr_'

const ACCESS_MS = 60 * 60 * 1000
const REFRESH_MS = 30 * 24 * 60 * 60 * 1000
const CODE_MS = 60 * 1000
/** Registration is open, as MCP clients expect: this many clients at most, so it cannot fill the disk. */
const MAX_CLIENTS = 500
/** Scopes a read-only connection keeps. */
const READ_SCOPES: readonly Scope[] = ['docket:read', 'ontology:read']

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex')
const secret = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`
const sameHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))

/** A registered MCP client. */
export interface OAuthClient {
  id: string
  name: string
  redirectUris: string[]
  createdAt: string
}

/** One client's sign-in, acting as one token in one workspace. */
export interface OAuthConnection {
  id: string
  /** The client's id, and its name as it registered. */
  client: string
  name: string
  /** The token it acts as: its name, and its record's SHA-256, so a token made again under that name is another. */
  token: string
  tokenSha256: string
  /** The workspace it reaches, by slug. */
  workspace: string
  scopes: Scope[]
  access: { sha256: string; expiresAt: string }
  refresh: { sha256: string; expiresAt: string }
  createdAt: string
  refreshedAt?: string
}

/** A connection as it is listed: never a hash. */
export type ListedConnection = Omit<OAuthConnection, 'access' | 'refresh' | 'tokenSha256'> & { expiresAt: string }

interface OAuthFile {
  clients: OAuthClient[]
  connections: OAuthConnection[]
}

const HEADER = `# docket serve's OAuth clients and connections: SHA-256 hashes only, never a token.
# List and revoke connections with \`docket serve connection list|revoke\`.
`

/** Where the OAuth clients and connections are kept. */
export const oauthFileOf = (config: Pick<ServeConfig, 'dataDir'>): string => join(config.dataDir, 'oauth.yaml')

async function readOAuthFile(file: string): Promise<OAuthFile> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return { clients: [], connections: [] }
    throw cause
  }
  const data = (parse(text) ?? {}) as Partial<OAuthFile>
  return { clients: Array.isArray(data.clients) ? data.clients : [], connections: Array.isArray(data.connections) ? data.connections : [] }
}

async function writeOAuthFile(file: string, data: OAuthFile): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(temporary, `${HEADER}${stringify(data, { lineWidth: 0 })}`, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, file)
  } catch (cause) {
    await rm(temporary, { force: true })
    throw cause
  }
}

/** Reads, changes and writes the file under its lock; expired connections are dropped on the way. */
async function change<T>(file: string, edit: (data: OAuthFile) => T | Promise<T>): Promise<T> {
  return withLockFile(`${file}.lock`, async () => {
    const data = await readOAuthFile(file)
    const now = Date.now()
    data.connections = data.connections.filter((connection) => Date.parse(connection.refresh.expiresAt) > now)
    const result = await edit(data)
    await writeOAuthFile(file, data)
    return result
  })
}

const listed = ({ access: _access, refresh, tokenSha256: _tokenSha256, ...connection }: OAuthConnection): ListedConnection => ({ ...connection, expiresAt: refresh.expiresAt })

/** Whether `record` is the very token a connection acts as, not only one by its name. */
const actsAs = (connection: Pick<OAuthConnection, 'token' | 'tokenSha256'>, record: TokenRecord | null | undefined): record is TokenRecord =>
  !!record && record.name === connection.token && record.sha256 === connection.tokenSha256

/** Every connection still able to refresh, as a token that is still there. */
export async function listConnections(config: Pick<ServeConfig, 'dataDir' | 'auth'>): Promise<ListedConnection[]> {
  const now = Date.now()
  const records = [...config.auth.tokens, ...(await readTokensFile(config.auth.tokensFile))]
  return (await readOAuthFile(oauthFileOf(config))).connections
    .filter((connection) => Date.parse(connection.refresh.expiresAt) > now && actsAs(connection, records.find((record) => record.name === connection.token)))
    .map(listed)
}

/** Ends a connection: its access and refresh tokens are refused from the next call. False when there is none by that id. */
export async function revokeConnection(config: Pick<ServeConfig, 'dataDir'>, id: string): Promise<boolean> {
  return change(oauthFileOf(config), (data) => {
    const kept = data.connections.filter((connection) => connection.id !== id)
    const found = kept.length !== data.connections.length
    data.connections = kept
    return found
  })
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** A redirect URI a client may register: https anywhere, or http on this machine (RFC 8252 §7.3); never a fragment or credentials. */
export function redirectUriAllowed(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.hash || url.username || url.password) return false
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))
}

/** Whether `given` is one of the client's redirect URIs: exactly, or on this machine on another port (RFC 8252 §7.3). */
export function redirectMatches(registered: readonly string[], given: string): boolean {
  if (registered.includes(given)) return true
  let url: URL
  try {
    url = new URL(given)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) return false
  return registered.some((each) => {
    const known = new URL(each)
    return known.protocol === 'http:' && known.hostname === url.hostname && known.pathname === url.pathname && known.search === url.search
  })
}

/** The PKCE check (RFC 7636 §4.6), S256 only. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false
  const computed = createHash('sha256').update(verifier, 'ascii').digest('base64url')
  return computed.length === challenge.length && timingSafeEqual(Buffer.from(computed), Buffer.from(challenge))
}

/** A checked authorization request, waiting for the person's consent. */
export interface AuthorizeRequest {
  client: OAuthClient
  redirectUri: string
  state: string | null
  challenge: string
  /** The workspace its `resource` names; null when it names none and the person picks. */
  workspace: string | null
  scopes: Scope[]
}

/** An OAuth error, as the token and registration endpoints answer it (RFC 6749 §5.2). */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    description: string,
    readonly status = 400
  ) {
    super(description)
  }
}

export interface OAuthServerOptions {
  config: Pick<ServeConfig, 'dataDir'>
  /** The URL clients reach the server at, without a trailing slash: the issuer. */
  baseUrl: string
  /** The workspaces served, by slug. */
  slugs: readonly string[]
  /** The token a name is now; null once it is revoked. */
  byName(name: string): Promise<TokenRecord | null>
}

/** The workspace an MCP URL is for, as `/mcp`, `/mcp/<workspace>` or `/mcp/<org>/<workspace>` name it; null when it is not one of the server's. */
export const workspaceOfResource = (baseUrl: string, slugs: readonly string[], resource: string): string | null => {
  const prefix = `${baseUrl}/mcp`
  if (resource === prefix || resource === `${prefix}/`) return slugs.length === 1 ? (slugs[0] as string) : null
  if (!resource.startsWith(`${prefix}/`)) return null
  const parts = resource.slice(prefix.length + 1).replace(/\/$/, '').split('/')
  const slug = parts.length === 1 || parts.length === 2 ? (parts.at(-1) as string) : null
  return slug !== null && slugs.includes(slug) ? slug : null
}

/** The authorization server: registration, codes and tokens, and resolving an access token to its principal. */
export function oauthServer(options: OAuthServerOptions) {
  const { baseUrl, slugs } = options
  const file = oauthFileOf(options.config)
  const codes = new Map<string, { request: AuthorizeRequest; token: string; tokenSha256: string; workspace: string; scopes: Scope[]; expires: number }>()

  let cached: { mtimeMs: number; data: OAuthFile } | null = null
  const current = async (): Promise<OAuthFile> => {
    let mtimeMs = -1
    try {
      mtimeMs = (await stat(file)).mtimeMs
    } catch {
      mtimeMs = -1
    }
    if (!cached || cached.mtimeMs !== mtimeMs) cached = { mtimeMs, data: mtimeMs < 0 ? { clients: [], connections: [] } : await readOAuthFile(file) }
    return cached.data
  }

  const issue = (connection: Omit<OAuthConnection, 'access' | 'refresh'>, now: number) => {
    const access = secret(OAUTH_ACCESS_PREFIX)
    const refresh = secret(OAUTH_REFRESH_PREFIX)
    const stored: OAuthConnection = {
      ...connection,
      access: { sha256: sha256(access), expiresAt: new Date(now + ACCESS_MS).toISOString() },
      refresh: { sha256: sha256(refresh), expiresAt: new Date(now + REFRESH_MS).toISOString() }
    }
    const answer = { access_token: access, token_type: 'Bearer', expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: connection.scopes.join(' ') }
    return { stored, answer }
  }

  return {
    /** The authorization server's metadata (RFC 8414). */
    metadata: () => ({
      issuer: baseUrl,
      authorization_endpoint: `${baseUrl}/oauth/authorize`,
      token_endpoint: `${baseUrl}/oauth/token`,
      registration_endpoint: `${baseUrl}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: SCOPES,
      authorization_response_iss_parameter_supported: true,
      service_documentation: 'https://github.com/chrisjowen/docket/blob/main/docs/self-hosting.md'
    }),

    /** Client registration (RFC 7591): public clients only, each redirect URI https or on this machine. */
    async register(body: unknown): Promise<Record<string, unknown>> {
      const input = (typeof body === 'object' && body !== null ? body : {}) as { client_name?: unknown; redirect_uris?: unknown; token_endpoint_auth_method?: unknown }
      const uris = input.redirect_uris
      if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every((uri) => typeof uri === 'string' && uri.length <= 2000 && redirectUriAllowed(uri))) {
        throw new OAuthError('invalid_redirect_uri', 'redirect_uris is a list of up to ten https URLs, or http URLs on this machine.')
      }
      if (input.token_endpoint_auth_method !== undefined && input.token_endpoint_auth_method !== 'none') {
        throw new OAuthError('invalid_client_metadata', 'Only public clients are registered here: token_endpoint_auth_method is none.')
      }
      const name = typeof input.client_name === 'string' && input.client_name.trim() ? input.client_name.trim().slice(0, 100) : 'An MCP client'
      const client: OAuthClient = { id: `dkc_${randomBytes(16).toString('base64url')}`, name, redirectUris: uris as string[], createdAt: new Date().toISOString() }
      await change(file, (data) => {
        if (data.clients.length >= MAX_CLIENTS) throw new OAuthError('invalid_client_metadata', 'This server has registered as many clients as it keeps.', 503)
        data.clients.push(client)
      })
      return {
        client_id: client.id,
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000)
      }
    },

    /**
     * Checks an authorization request. Until the client and its redirect URI
     * are known good, a problem is shown to the person (`redirect` null);
     * after, it goes back to the client (RFC 6749 §4.1.2.1).
     */
    async authorizeRequest(params: URLSearchParams): Promise<{ ok: AuthorizeRequest } | { error: string; description: string; redirect: string | null }> {
      const clientId = params.get('client_id') ?? ''
      const client = (await current()).clients.find((each) => each.id === clientId)
      if (!client) return { error: 'invalid_client', description: 'This client is not registered here. Remove the connector and add it again.', redirect: null }
      const redirectUri = params.get('redirect_uri') ?? (client.redirectUris.length === 1 ? (client.redirectUris[0] as string) : '')
      if (!redirectMatches(client.redirectUris, redirectUri)) return { error: 'invalid_request', description: 'The redirect URI is not one this client registered.', redirect: null }
      const back = (error: string, description: string) => {
        const url = new URL(redirectUri)
        url.searchParams.set('error', error)
        url.searchParams.set('error_description', description)
        if (params.get('state')) url.searchParams.set('state', params.get('state') as string)
        url.searchParams.set('iss', baseUrl)
        return { error, description, redirect: url.toString() }
      }
      if (params.get('response_type') !== 'code') return back('unsupported_response_type', 'Only the authorization code flow is offered.')
      const challenge = params.get('code_challenge') ?? ''
      if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return back('invalid_request', 'PKCE with code_challenge_method S256 is required.')
      const resource = params.get('resource')
      const workspace = resource ? workspaceOfResource(baseUrl, slugs, resource) : slugs.length === 1 ? (slugs[0] as string) : null
      if (resource && workspace === null) return back('invalid_target', `${resource} is not an MCP address this server serves.`)
      const asked = (params.get('scope') ?? '').split(' ').filter(Boolean)
      const scopes = asked.length ? asked.filter(isScope) : [...SCOPES]
      if (asked.length && scopes.length === 0) return back('invalid_scope', `Ask for any of ${SCOPES.join(', ')}.`)
      return { ok: { client, redirectUri, state: params.get('state'), challenge, workspace, scopes } }
    },

    /**
     * The person agreed: a one-minute code for the client, acting as `token`
     * in `workspace` with at most the token's scopes, read only if they chose.
     */
    grant(request: AuthorizeRequest, token: TokenRecord, workspace: string, readOnly: boolean): string {
      const scopes = request.scopes.filter((scope) => token.scopes.includes(scope) && (!readOnly || READ_SCOPES.includes(scope)))
      const code = randomBytes(32).toString('base64url')
      const now = Date.now()
      for (const [key, entry] of codes) if (entry.expires < now) codes.delete(key)
      codes.set(sha256(code), { request, token: token.name, tokenSha256: token.sha256, workspace, scopes, expires: now + CODE_MS })
      const url = new URL(request.redirectUri)
      url.searchParams.set('code', code)
      if (request.state) url.searchParams.set('state', request.state)
      url.searchParams.set('iss', baseUrl)
      return url.toString()
    },

    /** Where the person is sent when they refuse. */
    refused(request: AuthorizeRequest): string {
      const url = new URL(request.redirectUri)
      url.searchParams.set('error', 'access_denied')
      url.searchParams.set('error_description', 'The connection was not allowed.')
      if (request.state) url.searchParams.set('state', request.state)
      url.searchParams.set('iss', baseUrl)
      return url.toString()
    },

    /** The token endpoint: a code for the first tokens, a refresh token for the next (rotated on every use). */
    async token(form: URLSearchParams): Promise<Record<string, unknown>> {
      const grantType = form.get('grant_type')
      const clientId = form.get('client_id') ?? ''
      const now = Date.now()
      if (grantType === 'authorization_code') {
        const code = form.get('code') ?? ''
        const key = sha256(code)
        const entry = codes.get(key)
        // A code is used once, whatever the outcome.
        codes.delete(key)
        if (!entry || entry.expires < now) throw new OAuthError('invalid_grant', 'The code is unknown, used or expired.')
        if (entry.request.client.id !== clientId) throw new OAuthError('invalid_grant', 'The code was issued to another client.')
        const redirectUri = form.get('redirect_uri')
        if (redirectUri !== null && redirectUri !== entry.request.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri differs from the authorization request’s.')
        if (!pkceMatches(form.get('code_verifier') ?? '', entry.request.challenge)) throw new OAuthError('invalid_grant', 'code_verifier does not match the code_challenge.')
        const resource = form.get('resource')
        if (resource && workspaceOfResource(baseUrl, slugs, resource) !== entry.workspace) throw new OAuthError('invalid_target', 'The resource is not the one the code was issued for.')
        if (!actsAs(entry, await options.byName(entry.token))) throw new OAuthError('invalid_grant', 'The token the connection acts as has been revoked.')
        const { stored, answer } = issue(
          { id: `dkn_${randomBytes(12).toString('base64url')}`, client: clientId, name: entry.request.client.name, token: entry.token, tokenSha256: entry.tokenSha256, workspace: entry.workspace, scopes: entry.scopes, createdAt: new Date(now).toISOString() },
          now
        )
        await change(file, (data) => void data.connections.push(stored))
        return answer
      }
      if (grantType === 'refresh_token') {
        const hash = sha256(form.get('refresh_token') ?? '')
        return change(file, async (data) => {
          const index = data.connections.findIndex((connection) => sameHash(connection.refresh.sha256, hash))
          const connection = data.connections[index]
          if (!connection || connection.client !== clientId) throw new OAuthError('invalid_grant', 'The refresh token is unknown, used or expired.')
          if (!actsAs(connection, await options.byName(connection.token))) throw new OAuthError('invalid_grant', 'The token the connection acts as has been revoked.')
          const { access: _access, refresh: _refresh, ...kept } = connection
          const { stored, answer } = issue({ ...kept, refreshedAt: new Date(now).toISOString() }, now)
          data.connections[index] = stored
          return answer
        })
      }
      throw new OAuthError('unsupported_grant_type', 'grant_type is authorization_code or refresh_token.')
    },

    /** The principal an access token is for `resource`: as its token, now - null once either is expired or revoked. */
    async resolve(bearer: string, resource: ServeResource): Promise<TokenPrincipal | null> {
      if (!bearer.startsWith(OAUTH_ACCESS_PREFIX)) return null
      const hash = sha256(bearer)
      let found: OAuthConnection | null = null
      // Every connection is compared, so how long a lookup takes says nothing about which one matched.
      for (const connection of (await current()).connections) {
        if (sameHash(connection.access.sha256, hash) && found === null) found = connection
      }
      if (!found || Date.parse(found.access.expiresAt) <= Date.now() || found.workspace !== resource.slug) return null
      const record = await options.byName(found.token)
      if (!actsAs(found, record) || !(record.workspaces.includes('*') || record.workspaces.includes(resource.slug))) return null
      return {
        subject: `token:${record.name}`,
        workspaceId: resource.workspaceId,
        scopes: found.scopes.filter((scope) => record.scopes.includes(scope)),
        actor: `token:${record.name}`,
        ...(record.actsFor !== undefined ? { actsFor: record.actsFor } : {}),
        expiresAt: new Date(found.access.expiresAt),
        token: record.name,
        slug: resource.slug,
        connection: found.name
      }
    }
  }
}

export type OAuthServer = ReturnType<typeof oauthServer>
