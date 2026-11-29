// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'
import { SESSION_COOKIE, createSession, exchangeCode, fetchIdentity, sessionCookieOptions } from '@docket/platform-auth'
import { mayEnter, resolveIdentity } from '@docket/platform-tenancy'
import { redirect } from '@sveltejs/kit'

import { completeLink, pendingLinkOf } from '$lib/server/github-link'
import { auditInput, clientAddress, recordStandalone } from '$lib/server/request'
import { getRuntime } from '$lib/server/runtime'
import { OAUTH_COOKIE, inviteLinkOf, safeNext } from '$lib/server/signin'

import type { RequestHandler } from './$types'

/**
 * GitHub's redirect back (§8.1), for sign-in and for linking an installation
 * of the GitHub App to an org. The state must match the cookie set when
 * sign-in started. With sign-up open, every GitHub identity gets a session
 * as the user every sign-in provider resolves to, and may create an account.
 * On an invite-only server (`DOCKET_SIGNUP=invite-only`) it takes an
 * identity on the beta list, with a verified email on the sign-in allowlist,
 * or holding an open invite (or its link, to sign in and accept it); anyone
 * else is sent back to sign-in, told the server is invite-only.
 */
export const GET: RequestHandler = async (event) => {
  const { cookies, url } = event
  const { github, router, secureCookies, signupOpen } = getRuntime()
  if (!github) redirect(303, '/signin?error=unconfigured')

  const raw = cookies.get(OAUTH_COOKIE)
  cookies.delete(OAUTH_COOKIE, { path: '/auth/github' })
  let started: { state?: unknown; verifier?: unknown; next?: unknown; link?: unknown } = {}
  try {
    started = raw ? JSON.parse(raw) : {}
  } catch {
    started = {}
  }
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  if (url.searchParams.get('error') === 'access_denied') redirect(303, '/signin?error=cancelled')
  if (!code || !state || typeof started.state !== 'string' || started.state !== state || typeof started.verifier !== 'string') {
    await recordStandalone(event, { action: 'auth.signin', outcome: 'invalid', orgId: null, target: ['github:state-mismatch'] })
    redirect(303, '/signin?error=expired')
  }

  // The second half of linking a GitHub App installation, not a sign-in (§14.1).
  const link = pendingLinkOf(started)
  if (link) return completeLink(event, link, code, started.verifier)

  let identity
  try {
    identity = await fetchIdentity(github, await exchangeCode(github, { code, verifier: started.verifier }))
  } catch (error) {
    console.error(`[${event.locals.requestId}] GitHub sign-in: ${error instanceof Error ? error.message : String(error)}`)
    await recordStandalone(event, { action: 'auth.signin', outcome: 'error', orgId: null, target: ['github'] })
    redirect(303, '/signin?error=github')
  }

  const signedIn = await router.withPlatform(async (tx) => {
    const inviteLink = inviteLinkOf(typeof started.next === 'string' ? started.next : null)
    if (!(await mayEnter(tx, { provider: 'github', github: identity }, { inviteLink, open: signupOpen }))) {
      await audit(tx, auditInput(event, { action: 'auth.signin', outcome: 'denied', orgId: null, target: [`github:${identity.login}`] }))
      return { kind: 'refused' as const }
    }
    const user = await resolveIdentity(tx, { provider: 'github', github: identity })
    const session = await createSession(tx, {
      userId: user.id,
      ip: clientAddress(event),
      userAgent: event.request.headers.get('user-agent'),
    })
    await audit(tx, {
      ...auditInput(event, { action: 'auth.signin', outcome: 'ok', orgId: null, target: [`github:${identity.login}`] }),
      actor: `user:${user.id}`,
    })
    return { kind: 'session' as const, session }
  })
  event.locals.audited = true

  if (signedIn.kind === 'refused') redirect(303, '/signin?error=not-invited')
  cookies.set(SESSION_COOKIE, signedIn.session.id, sessionCookieOptions({ secure: secureCookies, expiresAt: signedIn.session.expiresAt }))
  redirect(303, safeNext(typeof started.next === 'string' ? started.next : null))
}
