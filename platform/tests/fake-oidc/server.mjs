// SPDX-License-Identifier: AGPL-3.0-only
// A stand-in for an OpenID Connect provider such as Google (accounts.google.com), for
// end-to-end tests and local previews. It implements the authorization code flow with
// PKCE as Docket's OIDC sign-in uses it:
//
//   GET  /.well-known/openid-configuration   discovery
//   GET  /jwks                                its signing key
//   GET  /authorize                           a page to pick who signs in (any email)
//   GET  /authorize/as                        approve as that email, back to redirect_uri with a code
//   POST /token                               code + PKCE verifier + client secret -> an RS256 ID token
//   GET  /userinfo                            the person behind the access token
//
// `issuer` is the URL it says it is, which can be a path on a proxy in front of it (a
// local preview serves every fake on one port); its endpoints hang off that URL.
//
//   node tests/fake-oidc/server.mjs   (FAKE_OIDC_PORT, FAKE_OIDC_CLIENT_ID, FAKE_OIDC_CLIENT_SECRET)
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const escape = (text) =>
  String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')))
}

/** A stable subject per email, so a returning person is the same person, as Google's `sub` is. */
const subjectOf = (email) => createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 21)

/**
 * `title` is what the picker page calls the provider ("Fake Google"); `issuer` defaults to
 * the server's own address.
 */
export function startFakeOidc({ port = 0, issuer = null, clientId = 'fake-oidc-client', clientSecret = 'fake-oidc-secret', title = 'Fake Google' } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fake-1', alg: 'RS256', use: 'sig' }
  const codes = new Map()
  const tokens = new Map()
  const state = { issuer: issuer ?? '' }
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const idToken = (claims) => {
    const input = `${part({ alg: 'RS256', kid: jwk.kid, typ: 'JWT' })}.${part(claims)}`
    return `${input}.${sign('sha256', Buffer.from(input), privateKey).toString('base64url')}`
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://fake-oidc')
    const send = (status, body, type = 'application/json') => {
      response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
      response.end(type === 'application/json' ? JSON.stringify(body) : body)
    }
    const base = state.issuer

    if (request.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
      return send(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        userinfo_endpoint: `${base}/userinfo`,
        jwks_uri: `${base}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        code_challenge_methods_supported: ['S256'],
      })
    }
    if (request.method === 'GET' && url.pathname === '/jwks') return send(200, { keys: [jwk] })

    if (request.method === 'GET' && url.pathname === '/authorize') {
      const params = url.searchParams
      if (params.get('client_id') !== clientId) return send(400, 'unknown client_id', 'text/plain')
      if (params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256') return send(400, 'the code flow with PKCE (S256) only', 'text/plain')
      const hidden = ['redirect_uri', 'state', 'nonce', 'code_challenge']
        .map((name) => `<input type="hidden" name="${name}" value="${escape(params.get(name) ?? '')}">`)
        .join('')
      return send(
        200,
        `<!doctype html><meta name="viewport" content="width=device-width"><title>${escape(title)}</title>
        <style>body{font:15px system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem}input,button{font:inherit;padding:.4rem .6rem}label{display:block;margin:.6rem 0}</style>
        <h1>${escape(title)}</h1><p>Sign in to <b>Docket</b> as anyone: a stand-in for the real provider, for a local preview or a test. Scope: ${escape(params.get('scope') ?? '')}</p>
        <form method="get" action="${escape(base)}/authorize/as">${hidden}
          <label>Email <input name="email" type="email" required autofocus placeholder="sam@example.com"></label>
          <label>Name <input name="name"></label>
          <label><input name="verified" type="checkbox" value="1" checked> Email verified</label>
          <button type="submit">Continue</button>
        </form>`,
        'text/html; charset=utf-8',
      )
    }

    if (request.method === 'GET' && url.pathname === '/authorize/as') {
      const params = url.searchParams
      const email = (params.get('email') ?? '').trim().toLowerCase()
      const redirectUri = params.get('redirect_uri')
      if (!email || !redirectUri) return send(400, 'email and redirect_uri are required', 'text/plain')
      const code = randomBytes(12).toString('hex')
      codes.set(code, {
        email,
        name: params.get('name') || null,
        verified: params.get('verified') === '1',
        nonce: params.get('nonce'),
        challenge: params.get('code_challenge'),
        redirectUri,
      })
      const back = new URL(redirectUri)
      back.searchParams.set('code', code)
      back.searchParams.set('state', params.get('state') ?? '')
      response.writeHead(302, { location: back.toString() })
      return response.end()
    }

    if (request.method === 'POST' && url.pathname === '/token') {
      const body = await readBody(request)
      const basic = /^Basic (.+)$/.exec(request.headers.authorization ?? '')?.[1]
      const [id, secret] = basic
        ? Buffer.from(basic, 'base64').toString('utf8').split(':').map(decodeURIComponent)
        : [body.client_id, body.client_secret]
      if (id !== clientId || secret !== clientSecret) return send(401, { error: 'invalid_client' })
      const grant = codes.get(body.code)
      codes.delete(body.code)
      if (body.grant_type !== 'authorization_code' || !grant || grant.redirectUri !== body.redirect_uri) return send(400, { error: 'invalid_grant' })
      if (createHash('sha256').update(String(body.code_verifier ?? '')).digest('base64url') !== grant.challenge) return send(400, { error: 'invalid_grant', error_description: 'PKCE' })
      const now = Math.floor(Date.now() / 1000)
      const claims = {
        iss: base,
        aud: clientId,
        azp: clientId,
        sub: subjectOf(grant.email),
        email: grant.email,
        email_verified: grant.verified,
        ...(grant.name ? { name: grant.name } : {}),
        ...(grant.nonce ? { nonce: grant.nonce } : {}),
        iat: now,
        exp: now + 300,
      }
      const accessToken = `fake_${randomBytes(16).toString('hex')}`
      tokens.set(accessToken, claims)
      return send(200, { access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: idToken(claims) })
    }

    if (request.method === 'GET' && url.pathname === '/userinfo') {
      const claims = tokens.get((request.headers.authorization ?? '').replace(/^Bearer /, ''))
      if (!claims) return send(401, { error: 'invalid_token' })
      return send(200, { sub: claims.sub, email: claims.email, email_verified: claims.email_verified, ...(claims.name ? { name: claims.name } : {}) })
    }
    send(404, { error: 'not_found' })
  })

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      const url = `http://127.0.0.1:${address.port}`
      state.issuer ||= url
      resolve({ server, url, issuer: state.issuer })
    })
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { issuer } = await startFakeOidc({
    port: Number(process.env.FAKE_OIDC_PORT ?? 4472),
    issuer: process.env.FAKE_OIDC_ISSUER || null,
    clientId: process.env.FAKE_OIDC_CLIENT_ID,
    clientSecret: process.env.FAKE_OIDC_CLIENT_SECRET,
  })
  console.log(`fake OIDC provider at ${issuer}`)
}
