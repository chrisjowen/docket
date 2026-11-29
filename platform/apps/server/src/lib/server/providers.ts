// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs'

import { googleProvider, type OidcProviderConfig, type PasswordUser } from '@docket/platform-auth'
import { isSelfChosenLogin, signinAllowEntry, type SigninAllowEntry } from '@docket/platform-tenancy'

/*
 * The sign-in providers beside GitHub, from the environment `docket serve`
 * sets from docket-server.yaml (or a container sets itself):
 *
 * - `DOCKET_GOOGLE_CLIENT_ID` and `DOCKET_GOOGLE_CLIENT_SECRET` (or
 *   `DOCKET_GOOGLE_CLIENT_SECRET_FILE`): sign-in with Google, the OIDC
 *   provider `google`. `DOCKET_GOOGLE_ISSUER` stands a test's fake issuer on
 *   this machine in for Google's, outside production only.
 * - `DOCKET_OIDC_PROVIDERS`: a JSON list of OpenID Connect providers,
 *   `[{ name, label, issuer, clientId, clientSecret | clientSecretFile, scopes }]`.
 * - `DOCKET_PASSWORD_USERS`: a JSON list of password users,
 *   `[{ login, name, email, password | passwordFile }]`.
 * - `DOCKET_PASSWORD_SELF_SERVICE`: `true` lets anyone sign up with an email,
 *   choosing their password on the page an emailed link opens.
 * - `DOCKET_SIGNIN_ALLOW`: comma-separated emails, `@domain`s and non-GitHub
 *   logins that may sign in and create accounts (GitHub logins stay in
 *   `DOCKET_BETA_ALLOWLIST`), never a login email sign-up or Google gives.
 *
 * Anything malformed stops the server starting, with what is wrong.
 */

const NAME = /^[a-z][a-z0-9-]{0,19}$/
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

function jsonList(name: string, raw: string | undefined): Record<string, unknown>[] {
  if (!raw?.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`${name} is a JSON list`)
  }
  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === 'object' && entry !== null && !Array.isArray(entry))) {
    throw new Error(`${name} is a JSON list of objects`)
  }
  return parsed as Record<string, unknown>[]
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null)

/** A secret given inline or as a mounted file's path, read once here. */
function secretOf(name: string, entry: Record<string, unknown>, key: string): string {
  const inline = text(entry[key])
  const file = text(entry[`${key}File`])
  if (inline && file) throw new Error(`${name}: give ${key} or ${key}File, not both`)
  if (file) {
    const value = readFileSync(file, 'utf8').replace(/\r?\n$/, '')
    if (!value) throw new Error(`${name}: ${key}File ${file} is empty`)
    return value
  }
  if (!inline) throw new Error(`${name}: ${key} or ${key}File is needed`)
  return entry[key] as string
}

/** An issuer URL, https:// (plain http:// only for one on this machine, outside production); returns whether it is plain http. */
function issuerUrl(where: string, issuer: string | null, production: boolean): boolean {
  let url: URL
  try {
    url = new URL(issuer ?? '')
  } catch {
    throw new Error(`${where} is the provider's issuer URL`)
  }
  // Plain HTTP only for a provider on this machine, outside production: a local preview or a test.
  const allowHttp = !production && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.host.replace(/:\d+$/, ''))
  if (url.protocol !== 'https:' && !allowHttp) throw new Error(`${where} is https:// (plain http:// only for a provider on this machine, outside production)`)
  return allowHttp
}

/** Google sign-in, when its client id and secret are both set; null when neither is. */
export function googleFromEnv(env: Record<string, string | undefined>, input: { origin: string; production: boolean }): OidcProviderConfig | null {
  const clientId = text(env.DOCKET_GOOGLE_CLIENT_ID)
  const inline = text(env.DOCKET_GOOGLE_CLIENT_SECRET)
  const file = text(env.DOCKET_GOOGLE_CLIENT_SECRET_FILE)
  if (!clientId && !inline && !file) return null
  if (!clientId) throw new Error('DOCKET_GOOGLE_CLIENT_ID is needed beside the Google client secret')
  if (inline && file) throw new Error('Give DOCKET_GOOGLE_CLIENT_SECRET or DOCKET_GOOGLE_CLIENT_SECRET_FILE, not both')
  if (!inline && !file) throw new Error('DOCKET_GOOGLE_CLIENT_SECRET or DOCKET_GOOGLE_CLIENT_SECRET_FILE is needed beside DOCKET_GOOGLE_CLIENT_ID')
  const clientSecret = secretOf('Google sign-in', { clientSecret: inline, clientSecretFile: file }, 'clientSecret')
  const issuer = text(env.DOCKET_GOOGLE_ISSUER)
  if (issuer === null) return googleProvider({ clientId, clientSecret, origin: input.origin })
  if (input.production) throw new Error('DOCKET_GOOGLE_ISSUER is refused in production: Google sign-in is always accounts.google.com')
  const allowHttp = issuerUrl('DOCKET_GOOGLE_ISSUER', issuer, false)
  if (!LOOPBACK_HOSTS.has(new URL(issuer).host.replace(/:\d+$/, ''))) {
    throw new Error('DOCKET_GOOGLE_ISSUER is only a test issuer on this machine (localhost, 127.0.0.1 or [::1]): Google sign-in is accounts.google.com')
  }
  return googleProvider({ clientId, clientSecret, origin: input.origin, issuer, allowHttp })
}

/** `DOCKET_PASSWORD_SELF_SERVICE`: whether anyone may sign up with an email and a password. */
export function passwordSelfService(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase() ?? ''
  if (value === '' || value === 'false' || value === '0') return false
  if (value === 'true' || value === '1') return true
  throw new Error(`DOCKET_PASSWORD_SELF_SERVICE is true or false, not ${JSON.stringify(raw)}`)
}

/** The OIDC providers people may sign in with, by name; Google's (`googleFromEnv`) among them as `google` when given. */
export function oidcProviders(raw: string | undefined, input: { origin: string; production: boolean; google?: OidcProviderConfig | null }): Map<string, OidcProviderConfig> {
  const providers = new Map<string, OidcProviderConfig>()
  if (input.google) providers.set('google', input.google)
  for (const [index, entry] of jsonList('DOCKET_OIDC_PROVIDERS', raw).entries()) {
    const where = `DOCKET_OIDC_PROVIDERS[${index}]`
    const name = text(entry.name)
    if (!name || !NAME.test(name)) throw new Error(`${where}.name is a short lowercase name, like okta`)
    if (name === 'github') throw new Error(`${where}.name: github is GitHub sign-in's own`)
    if (name === 'google' && input.google) throw new Error(`${where}.name: google is Google sign-in's own (DOCKET_GOOGLE_CLIENT_ID)`)
    if (providers.has(name)) throw new Error(`${where}.name: ${name} is listed twice`)
    const issuer = text(entry.issuer)
    const allowHttp = issuerUrl(`${where}.issuer`, issuer, input.production)
    const clientId = text(entry.clientId)
    if (!clientId) throw new Error(`${where}.clientId is needed`)
    const scopes = entry.scopes === undefined ? ['profile', 'email'] : entry.scopes
    if (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === 'string' && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope))) {
      throw new Error(`${where}.scopes is a list of scope names`)
    }
    providers.set(name, {
      name,
      label: text(entry.label) ?? name,
      issuer: issuer as string,
      clientId,
      clientSecret: secretOf(where, entry, 'clientSecret'),
      redirectUri: new URL(`/auth/oidc/${name}/callback`, input.origin).toString(),
      scopes: scopes as string[],
      ...(allowHttp ? { allowHttp } : {}),
    })
  }
  return providers
}

/** The password users the operator lists. */
export function passwordUsers(raw: string | undefined): PasswordUser[] {
  return jsonList('DOCKET_PASSWORD_USERS', raw).map((entry, index) => {
    const where = `DOCKET_PASSWORD_USERS[${index}]`
    const login = text(entry.login)
    if (!login) throw new Error(`${where}.login is needed`)
    return { login, name: text(entry.name), email: text(entry.email), password: secretOf(where, entry, 'password') }
  })
}

/** The sign-in allowlist's entries beside GitHub logins. */
export function signinAllowList(raw: string | undefined): SigninAllowEntry[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const parsed = signinAllowEntry(entry)
      if (!parsed) throw new Error(`DOCKET_SIGNIN_ALLOW lists emails, @domains and non-GitHub logins, and ${JSON.stringify(entry)} is none of these`)
      if (parsed.kind === 'login' && isSelfChosenLogin(parsed.value)) {
        throw new Error(`DOCKET_SIGNIN_ALLOW lists ${parsed.value}, a login from email sign-up or Google, which anyone may choose for themselves: list that person's email instead`)
      }
      return parsed
    })
}
