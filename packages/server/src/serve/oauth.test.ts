import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { startTestServe, type TestServe } from '../../test/serve.js'
import { SESSION_COOKIE } from './http.js'
import { listConnections, oauthFileOf, pkceMatches, redirectMatches, redirectUriAllowed, revokeConnection, workspaceOfResource } from './oauth.js'
import { createToken, revokeToken } from './tokens.js'

/*
 * `docket serve`'s OAuth sign-in end to end, as an MCP client that connects
 * only with OAuth does it: discover, register, send a person to allow it,
 * trade the code for tokens with PKCE, call MCP, refresh, and be cut off when
 * its connection or its token is revoked.
 */

const REDIRECT = 'http://127.0.0.1:33418/callback'

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

describe('OAuth rules', () => {
  it('registers https redirects anywhere and http ones only on this machine, matching a loopback one on any port', () => {
    expect(redirectUriAllowed('https://claude.ai/api/mcp/auth_callback')).toBe(true)
    expect(redirectUriAllowed('http://localhost:5000/cb')).toBe(true)
    expect(redirectUriAllowed('http://evil.example/cb')).toBe(false)
    expect(redirectUriAllowed('https://a.example/cb#frag')).toBe(false)
    expect(redirectUriAllowed('https://user:pw@a.example/cb')).toBe(false)
    expect(redirectUriAllowed('javascript:alert(1)')).toBe(false)
    expect(redirectMatches([REDIRECT], 'http://127.0.0.1:9999/callback')).toBe(true)
    expect(redirectMatches([REDIRECT], 'http://127.0.0.1:9999/other')).toBe(false)
    expect(redirectMatches(['https://claude.ai/cb'], 'https://claude.ai/cb2')).toBe(false)
  })

  it('checks PKCE S256 and reads the workspace from an MCP address', () => {
    const { verifier, challenge } = pkce()
    expect(pkceMatches(verifier, challenge)).toBe(true)
    expect(pkceMatches(`${verifier}x`, challenge)).toBe(false)
    expect(workspaceOfResource('https://d.example', ['a', 'b'], 'https://d.example/mcp/b')).toBe('b')
    expect(workspaceOfResource('https://d.example', ['a', 'b'], 'https://d.example/mcp/org/a')).toBe('a')
    expect(workspaceOfResource('https://d.example', ['a', 'b'], 'https://d.example/mcp')).toBeNull()
    expect(workspaceOfResource('https://d.example', ['a'], 'https://d.example/mcp')).toBe('a')
    expect(workspaceOfResource('https://d.example', ['a'], 'https://other.example/mcp/a')).toBeNull()
  })
})

describe("a headless docket serve's OAuth sign-in", () => {
  it('serves the authorization server it advertises, with the page turned off', async () => {
    const headless = await startTestServe('files', { env: { DOCKET_SERVE_UI: 'false' } })
    try {
      const base = headless.running.url
      const resource = (await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp/${headless.config.workspaces[0]?.slug}`)).json()) as { authorization_servers: string[] }
      const issuer = resource.authorization_servers[0] as string
      const metadata = await fetch(`${issuer}/.well-known/oauth-authorization-server`)
      expect(metadata.status).toBe(200)
      expect(((await metadata.json()) as { issuer: string }).issuer).toBe(issuer)
      const registered = await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT] }) })
      expect(registered.status).toBe(201)
      expect((await fetch(`${base}/login`)).status).toBe(404)
    } finally {
      await headless.close()
    }
  })
})

describe("docket serve's OAuth sign-in", () => {
  let serve: TestServe
  let base: string
  let slug: string
  beforeAll(async () => {
    serve = await startTestServe('files')
    base = serve.running.url
    slug = serve.config.workspaces[0]?.slug as string
  })
  afterAll(() => serve?.close())

  const register = async () => {
    const response = await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT] }) })
    expect(response.status).toBe(201)
    return ((await response.json()) as { client_id: string }).client_id
  }

  /** Starts a sign-in: the consent page, and the pending request's id it carries. */
  const begin = async (clientId: string, challenge: string, cookie?: string, extra: Record<string, string> = {}) => {
    const params = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: serve.mcpUrl, ...extra })
    const response = await fetch(`${base}/oauth/authorize?${params}`, { headers: cookie ? { cookie } : {}, redirect: 'manual' })
    const html = await response.text()
    return { response, html, request: /name="request" value="([^"]+)"/.exec(html)?.[1] ?? '' }
  }

  const answer = (form: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(`${base}/oauth/authorize`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, ...headers }, body: new URLSearchParams(form), redirect: 'manual' })

  const exchange = (form: Record<string, string>) => fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) })

  /** A whole sign-in as `token`: the tokens the client is given. */
  const connect = async (token: string, readOnly = false) => {
    const clientId = await register()
    const { verifier, challenge } = pkce()
    const { request } = await begin(clientId, challenge)
    const allowed = await answer({ request, decision: 'allow', token, ...(readOnly ? { read_only: 'on' } : {}) })
    expect(allowed.status).toBe(303)
    const code = new URL(allowed.headers.get('location') as string).searchParams.get('code') as string
    const issued = await exchange({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier, resource: serve.mcpUrl })
    expect(issued.status).toBe(200)
    return { clientId, ...((await issued.json()) as { access_token: string; refresh_token: string; scope: string; expires_in: number }) }
  }

  it('is discoverable from the MCP endpoint, as MCP clients look for it', async () => {
    const challenge = await fetch(serve.mcpUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })
    expect(challenge.status).toBe(401)
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge.headers.get('www-authenticate') ?? '')?.[1] as string
    const resource = (await (await fetch(metadataUrl)).json()) as { resource: string; authorization_servers: string[] }
    expect(resource).toMatchObject({ resource: serve.mcpUrl, authorization_servers: [base] })
    const server = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>
    expect(server).toMatchObject({
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none']
    })
  })

  it('lets a person allow a client with a token, and the client then calls MCP as that token - refreshing, and stopping once revoked', async () => {
    const { clientId, access_token, refresh_token, scope, expires_in } = await connect(serve.tokens.editor)
    expect(expires_in).toBe(3600)
    expect(scope.split(' ')).toContain('docket:write')
    expect((await serve.rpc(access_token, 'tools/list')).status).toBe(200)
    const written = await serve.call(access_token, 'docket_remember', { id: 'service.oauthed', type: 'service', title: 'OAuthed', evidence: [{ source: 'human' }] })
    expect(written.result?.isError, written.text).toBeUndefined()
    // The write is labelled with the client and the token it acts as, as docs/self-hosting.md says.
    const stored = await readFile(join(serve.project, '.docket/resources/services/oauthed.md'), 'utf8')
    expect(stored).toMatch(/observedBy: '?Claude as editor-\w+ via docket serve'?$/m)

    // Only hashes are kept.
    const kept = await readFile(oauthFileOf(serve.config), 'utf8')
    expect(kept).not.toContain(access_token)
    expect(kept).not.toContain(refresh_token)

    // A refresh token is used once.
    const refreshed = await exchange({ grant_type: 'refresh_token', refresh_token, client_id: clientId })
    expect(refreshed.status).toBe(200)
    const next = (await refreshed.json()) as { access_token: string; refresh_token: string }
    expect((await exchange({ grant_type: 'refresh_token', refresh_token, client_id: clientId })).status).toBe(400)
    expect((await serve.rpc(access_token, 'tools/list')).status).toBe(401)
    expect((await serve.rpc(next.access_token, 'tools/list')).status).toBe(200)

    // Revoking the connection ends it.
    const [connection] = (await listConnections(serve.config)).filter((each) => each.client === clientId)
    expect(connection).toMatchObject({ name: 'Claude', workspace: slug })
    expect(await revokeConnection(serve.config, connection?.id as string)).toBe(true)
    expect((await serve.rpc(next.access_token, 'tools/list')).status).toBe(401)
    expect((await exchange({ grant_type: 'refresh_token', refresh_token: next.refresh_token, client_id: clientId })).status).toBe(400)
  })

  it('cuts a connection to its token: read only when the person chose it, and ended when the token is revoked', async () => {
    const { token, record } = await createToken(serve.config, { name: `writer-${randomBytes(3).toString('hex')}`, role: 'editor' })
    const reader = await connect(token, true)
    expect(reader.scope.split(' ').sort()).toEqual(['docket:read', 'ontology:read'])
    const refused = await serve.call(reader.access_token, 'docket_remember', { id: 'service.refused', type: 'service', title: 'Refused', evidence: [{ source: 'human' }] })
    expect(refused.status).toBe(403)

    const writer = await connect(token)
    expect((await serve.rpc(writer.access_token, 'tools/list')).status).toBe(200)
    await revokeToken(serve.config, record.name)
    expect((await serve.rpc(writer.access_token, 'tools/list')).status).toBe(401)
  })

  it('ends a browser session when its token is revoked, even once a new token takes the name', async () => {
    const name = `session-${randomBytes(3).toString('hex')}`
    const first = await createToken(serve.config, { name, role: 'editor' })
    const signed = await fetch(`${base}/login`, { method: 'POST', body: new URLSearchParams({ token: first.token }), redirect: 'manual' })
    const cookie = (signed.headers.get('set-cookie') ?? '').split(';')[0] as string
    expect((await fetch(`${base}/api/mcp`, { headers: { cookie } })).status).toBe(200)
    await revokeToken(serve.config, name)
    await createToken(serve.config, { name, role: 'owner' })
    expect((await fetch(`${base}/api/mcp`, { headers: { cookie } })).status).toBe(401)
    const { challenge } = pkce()
    const shown = await begin(await register(), challenge, cookie)
    expect((await answer({ request: shown.request, decision: 'allow' }, { cookie })).status).toBe(401)
  })

  it('does not hand a connection to a new token made under a revoked one\'s name', async () => {
    const name = `reused-${randomBytes(3).toString('hex')}`
    const first = await createToken(serve.config, { name, role: 'editor' })
    const connected = await connect(first.token)
    await revokeToken(serve.config, name)
    await createToken(serve.config, { name, role: 'owner' })
    expect((await serve.rpc(connected.access_token, 'tools/list')).status).toBe(401)
    expect((await exchange({ grant_type: 'refresh_token', refresh_token: connected.refresh_token, client_id: connected.clientId })).status).toBe(400)
    expect((await listConnections(serve.config)).filter((each) => each.client === connected.clientId)).toEqual([])
  })

  it('refuses a code twice, the wrong verifier, another client, and an unregistered redirect', async () => {
    const clientId = await register()
    const { verifier, challenge } = pkce()
    const { request } = await begin(clientId, challenge)
    const allowed = await answer({ request, decision: 'allow', token: serve.tokens.editor })
    const code = new URL(allowed.headers.get('location') as string).searchParams.get('code') as string
    expect((await exchange({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: pkce().verifier })).status).toBe(400)
    // The failed try used the code up.
    expect((await exchange({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier })).status).toBe(400)

    const other = await register()
    const second = await begin(clientId, challenge)
    const code2 = new URL((await answer({ request: second.request, decision: 'allow', token: serve.tokens.editor })).headers.get('location') as string).searchParams.get('code') as string
    expect((await exchange({ grant_type: 'authorization_code', code: code2, client_id: other, redirect_uri: REDIRECT, code_verifier: verifier })).status).toBe(400)

    const unregistered = await begin(clientId, challenge, undefined, { redirect_uri: 'https://evil.example/cb' })
    expect(unregistered.response.status).toBe(400)
    expect(unregistered.request).toBe('')
    expect((await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }) })).status).toBe(400)
  })

  it('sends a refusal and a bad request back to the client, with its state', async () => {
    const clientId = await register()
    const { challenge } = pkce()
    const { request } = await begin(clientId, challenge)
    const denied = new URL((await answer({ request, decision: 'deny' })).headers.get('location') as string)
    expect(Object.fromEntries(denied.searchParams)).toMatchObject({ error: 'access_denied', state: 'xyz', iss: base })
    const noPkce = await begin(clientId, challenge, undefined, { code_challenge_method: 'plain' })
    expect(noPkce.response.status).toBe(303)
    expect(new URL(noPkce.response.headers.get('location') as string).searchParams.get('error')).toBe('invalid_request')
  })

  it("takes a signed-in browser's answer only from that browser, on this server's own page, and refuses a token that does not open it", async () => {
    const signed = await fetch(`${base}/login`, { method: 'POST', body: new URLSearchParams({ token: serve.tokens.owner }), redirect: 'manual' })
    const cookie = (signed.headers.get('set-cookie') ?? '').split(';')[0] as string
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true)
    const clientId = await register()
    const { challenge } = pkce()

    const shown = await begin(clientId, challenge, cookie)
    expect(shown.html).toContain('You are signed in as')
    expect(shown.response.headers.get('x-frame-options')).toBe('DENY')
    // Another origin's page cannot answer for it.
    expect((await answer({ request: shown.request, decision: 'allow' }, { cookie, origin: 'https://evil.example' })).status).toBe(403)
    // Without its session, the request needs a token.
    expect((await answer({ request: shown.request, decision: 'allow' })).status).toBe(401)
    expect((await answer({ request: shown.request, decision: 'allow', token: 'dks_nope' })).status).toBe(401)
    const allowed = await answer({ request: shown.request, decision: 'allow' }, { cookie })
    expect(allowed.status).toBe(303)
    expect(new URL(allowed.headers.get('location') as string).searchParams.get('code')).toBeTruthy()
  })

  it("lists connections on the MCP page: every one to an owner, an editor's own to an editor", async () => {
    await connect(serve.tokens.editor)
    const page = async (token: string) => {
      const signed = await fetch(`${base}/login`, { method: 'POST', body: new URLSearchParams({ token }), redirect: 'manual' })
      const cookie = (signed.headers.get('set-cookie') ?? '').split(';')[0] as string
      return (await (await fetch(`${base}/api/mcp`, { headers: { cookie } })).json()) as { signIn: boolean; connections: { token: string }[] }
    }
    const owner = await page(serve.tokens.owner)
    expect(owner.signIn).toBe(true)
    expect(owner.connections.length).toBeGreaterThan(0)
    const editor = await page(serve.tokens.editor)
    expect(editor.connections.every((connection) => connection.token.startsWith('editor-'))).toBe(true)
    expect(JSON.stringify(owner)).not.toContain('sha256')
  })

  it('refuses an access token in a URL', async () => {
    const { access_token } = await connect(serve.tokens.editor)
    expect((await fetch(`${serve.mcpUrl}?access=${access_token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(400)
  })
})
