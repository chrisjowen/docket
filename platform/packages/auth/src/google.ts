// SPDX-License-Identifier: AGPL-3.0-only
import type { OidcProviderConfig } from './oidc.js'

/**
 * Sign-in with Google, as a preset of OpenID Connect sign-in (§8.1): Google
 * is an OIDC provider at `https://accounts.google.com`, so all it needs is an
 * OAuth client's id and secret. It is the provider named `google`, so its
 * callback is `<origin>/auth/oidc/google/callback` and the logins it gives
 * end in `.google`. Google says whether each email is verified, and only a
 * verified one is kept.
 */
export const GOOGLE_ISSUER = 'https://accounts.google.com'

export function googleProvider(input: {
  clientId: string
  clientSecret: string
  origin: string
  /** Another issuer that behaves as Google does: a test's fake issuer on this machine. */
  issuer?: string
  allowHttp?: boolean
  fetch?: typeof fetch
}): OidcProviderConfig {
  return {
    name: 'google',
    label: 'Google',
    issuer: input.issuer ?? GOOGLE_ISSUER,
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    redirectUri: new URL('/auth/oidc/google/callback', input.origin).toString(),
    scopes: ['profile', 'email'],
    ...(input.allowHttp ? { allowHttp: true } : {}),
    ...(input.fetch ? { fetch: input.fetch } : {}),
  }
}
