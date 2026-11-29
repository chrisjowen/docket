// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'
import { SESSION_COOKIE, createSession, passwordSignIn, sessionCookieOptions } from '@docket/platform-auth'
import { passwordLimits, rateLimitMessage } from '@docket/platform-limits'
import { AI_ALLOWANCE } from '@docket/platform-ai'
import { LIMITS, mayEnter, normaliseOtherLogin, upsertGitHubUser } from '@docket/platform-tenancy'
import type { RequestEvent } from '@sveltejs/kit'

import { auditInput, clientAddress } from '../request'
import { getRuntime } from '../runtime'
import { inviteLinkOf } from '../signin'
import { ApiFailure } from './caller'
import type { Answer } from './context'

/**
 * Signing in (§8.1), as operations that take no credential: the web UI's
 * sign-in screens call them. A sign-in answers by setting the session
 * cookie, as the server's sign-in page did; each is recorded in the
 * platform's audit log (no account yet), refused or not. The dispatcher has
 * already refused a change from any origin but the server's own, and the
 * hooks limit sign-in requests per address (§19).
 */

export interface PublicCall {
  event: RequestEvent
  params: Record<string, string>
  query: Record<string, unknown>
  body: Record<string, unknown>
}

export type PublicHandler = (call: PublicCall) => Promise<Answer>

/** Starts the session: its cookie on the answer, as the sign-in page set it. */
function signedIn(event: RequestEvent, session: { id: string; expiresAt: Date }): Answer {
  event.cookies.set(SESSION_COOKIE, session.id, sessionCookieOptions({ secure: getRuntime().secureCookies, expiresAt: session.expiresAt }))
  return { status: 204, body: null }
}

export const PUBLIC_HANDLERS: Record<string, PublicHandler> = {
  'auth.methods': async () => {
    const { github, oidc, password, demo, signupOpen } = getRuntime()
    return {
      body: {
        github: github !== null,
        oidc: [...oidc.values()].map((provider) => ({ name: provider.name, label: provider.label })),
        password,
        // Only a local preview has one (DOCKET_DEMO_LOGIN).
        demo_login: demo?.login ?? null,
        signup: signupOpen ? 'open' : 'invite-only',
        limits: {
          seats: LIMITS.membersPerOrg,
          dockets: LIMITS.workspacesPerOrg,
          documents_per_docket: LIMITS.documentsPerWorkspace,
          ai_monthly_usd: AI_ALLOWANCE.monthlyUsd,
          ai_tier: AI_ALLOWANCE.tier,
        },
      },
    }
  },

  /** Password sign-in, for the people the operator lists. An unknown login and a wrong password get the same answer. */
  'auth.password': async ({ event, body }) => {
    const { password, router, limiter } = getRuntime()
    if (!password) throw new ApiFailure('not_found', 'There is no password sign-in here.')
    const login = normaliseOtherLogin(String(body.login ?? ''))
    const secret = String(body.password ?? '')
    if (!login || !secret) throw new ApiFailure('invalid_request', 'Enter your login and password.')
    const decision = await limiter.check(passwordLimits(login))
    if (!decision.allowed) {
      throw new ApiFailure('rate_limited', `Too many attempts for this login. ${rateLimitMessage(decision)}`, undefined, { 'retry-after': String(decision.retryAfterSeconds) })
    }
    const session = await router.withPlatform(async (tx) => {
      const user = await passwordSignIn(tx, { login, password: secret })
      if (!user) {
        await audit(tx, auditInput(event, { action: 'auth.signin', outcome: 'denied', orgId: null, target: [`password:${login}`] }))
        return null
      }
      const created = await createSession(tx, { userId: user.id, ip: clientAddress(event), userAgent: event.request.headers.get('user-agent') })
      await audit(tx, { ...auditInput(event, { action: 'auth.signin', outcome: 'ok', orgId: null, target: [`password:${login}`] }), actor: `user:${user.id}` })
      return created
    })
    event.locals.audited = true
    if (!session) throw new ApiFailure('forbidden', 'That login and password do not match.')
    return signedIn(event, session)
  },

  /** A local preview's one-click demo sign-in, as the GitHub user it names. Absent in every deployment. */
  'auth.demo': async ({ event, body }) => {
    const { demo, router, signupOpen } = getRuntime()
    if (!demo) throw new ApiFailure('not_found', 'There is no demo sign-in here.')
    const identity = { id: demo.githubId, login: demo.login, name: null, avatarUrl: null, emails: [] }
    const inviteLink = inviteLinkOf(typeof body.next === 'string' ? body.next : '/')
    const session = await router.withPlatform(async (tx) => {
      if (!(await mayEnter(tx, { provider: 'github', github: identity }, { inviteLink, open: signupOpen }))) return null
      const user = await upsertGitHubUser(tx, identity)
      const created = await createSession(tx, { userId: user.id, ip: clientAddress(event), userAgent: event.request.headers.get('user-agent') })
      await audit(tx, { ...auditInput(event, { action: 'auth.signin', outcome: 'ok', orgId: null, target: [`demo:${demo.login}`] }), actor: `user:${user.id}` })
      return created
    })
    event.locals.audited = true
    if (!session) throw new ApiFailure('forbidden', `This server is invite-only, and ${demo.login} is not on its list (DOCKET_BETA_ALLOWLIST).`)
    return signedIn(event, session)
  },
}
