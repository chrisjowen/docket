// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'

import { GOOGLE_ISSUER, googleProvider } from './google.js'
import { newOidcAuthorization, oidcAuthorizeUrl } from './oidc.js'

describe('Google sign-in', () => {
  it('is OIDC against accounts.google.com as the provider google, from a client id and secret alone', () => {
    const google = googleProvider({ clientId: 'id.apps.googleusercontent.com', clientSecret: 'secret', origin: 'https://docket.example' })
    expect(google).toEqual({
      name: 'google',
      label: 'Google',
      issuer: GOOGLE_ISSUER,
      clientId: 'id.apps.googleusercontent.com',
      clientSecret: 'secret',
      redirectUri: 'https://docket.example/auth/oidc/google/callback',
      scopes: ['profile', 'email'],
    })
    expect(GOOGLE_ISSUER).toBe('https://accounts.google.com')
    const metadata = {
      issuer: GOOGLE_ISSUER,
      authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenEndpoint: 'https://oauth2.googleapis.com/token',
      userinfoEndpoint: null,
      jwksUri: 'https://www.googleapis.com/oauth2/v3/certs',
      tokenAuth: 'client_secret_basic' as const,
    }
    const url = new URL(oidcAuthorizeUrl(google, metadata, newOidcAuthorization()))
    expect(url.searchParams.get('scope')).toBe('openid profile email')
    expect(url.searchParams.get('redirect_uri')).toBe('https://docket.example/auth/oidc/google/callback')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  })

  it('takes another issuer in Google’s place for a test, over plain http only when allowed', () => {
    expect(googleProvider({ clientId: 'c', clientSecret: 's', origin: 'http://127.0.0.1:4470', issuer: 'http://127.0.0.1:4472', allowHttp: true })).toMatchObject({
      name: 'google',
      issuer: 'http://127.0.0.1:4472',
      allowHttp: true,
    })
    expect(googleProvider({ clientId: 'c', clientSecret: 's', origin: 'https://docket.example' })).not.toHaveProperty('allowHttp')
  })
})
