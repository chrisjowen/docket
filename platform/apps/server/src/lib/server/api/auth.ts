// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'
import {
  SESSION_COOKIE,
  checkNewPassword,
  createSession,
  emailSignIn,
  passwordSignIn,
  requestPasswordReset,
  resetPassword,
  sessionCookieOptions,
  signUpWithEmail,
  signupEmail as signupAddress,
  verifyEmail as followVerifyLink,
  type EmailEntry,
} from '@docket/platform-auth'
import { emailRequestLimits, passwordLimits, rateLimitMessage, type Limit } from '@docket/platform-limits'
import { AI_ALLOWANCE } from '@docket/platform-ai'
import { LIMITS, mayEnter, normaliseEmail, normaliseOtherLogin, upsertGitHubUser, type Tx } from '@docket/platform-tenancy'
import type { RequestEvent } from '@sveltejs/kit'

import { auditInput, clientAddress } from '../request'
import { getRuntime } from '../runtime'
import { inviteLinkOf, safeNext } from '../signin'
import type { Mail } from '../mail'
import { resetEmail, signupEmail, verifyEmail } from '../signin-mail'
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

/** Sends a sign-in email without waiting on it, so every sign-up and reset request answers alike, however delivery goes. */
function sendDetached(mail: Mail, what: string): void {
  getRuntime()
    .mailer.send(mail)
    .catch((cause) => console.error(`${what} email: ${cause instanceof Error ? cause.message : String(cause)}`))
}

/** Refuses a call over any of its limits with 429 and `Retry-After`. */
async function limited(limits: Limit[], message: string): Promise<void> {
  const decision = await getRuntime().limiter.check(limits)
  if (!decision.allowed) {
    throw new ApiFailure('rate_limited', `${message} ${rateLimitMessage(decision)}`, undefined, { 'retry-after': String(decision.retryAfterSeconds) })
  }
}

const NO_EMAIL_SIGNUP = 'There is no email sign-up here.'
const INVITE_ONLY = 'This server is invite-only, and this email is not invited to it. Ask someone in an account here to invite you.'

/**
 * Lets an email sign-in in where the server would (an open server, a member, an
 * invite or its link, the allowlist), starting its session; null when it would not.
 */
async function enter(tx: Tx, event: RequestEvent, entry: EmailEntry, next: string | null, action: string): Promise<{ id: string; expiresAt: Date } | null> {
  const target = [`email:${entry.identity.subject}`]
  if (!(await mayEnter(tx, entry.identity, { inviteLink: inviteLinkOf(next), open: getRuntime().signupOpen }))) {
    await audit(tx, { ...auditInput(event, { action, outcome: 'denied', orgId: null, target }), actor: `user:${entry.user.id}` })
    return null
  }
  const session = await createSession(tx, { userId: entry.user.id, ip: clientAddress(event), userAgent: event.request.headers.get('user-agent') })
  await audit(tx, { ...auditInput(event, { action, outcome: 'ok', orgId: null, target }), actor: `user:${entry.user.id}` })
  return session
}

/** Signing in with an email and a password: a self-service sign-up's, once its email is confirmed. */
async function emailPasswordSignIn(event: RequestEvent, email: string, password: string, next: string): Promise<Answer> {
  const { router } = getRuntime()
  await limited(passwordLimits(`email:${email}`, clientAddress(event)), 'Too many attempts for this email.')
  const outcome = await router.withPlatform(async (tx) => {
    const entry = await emailSignIn(tx, { email, password })
    if (!entry) {
      await audit(tx, auditInput(event, { action: 'auth.signin', outcome: 'denied', orgId: null, target: ['email'] }))
      return { kind: 'mismatch' as const }
    }
    const session = await enter(tx, event, entry, next, 'auth.signin')
    return session ? { kind: 'session' as const, session } : { kind: 'refused' as const }
  })
  event.locals.audited = true
  if (outcome.kind === 'mismatch') throw new ApiFailure('forbidden', 'That email and password do not match, or the email is not confirmed yet. Forgot your password? Reset it by email.')
  if (outcome.kind === 'refused') throw new ApiFailure('forbidden', INVITE_ONLY)
  return signedIn(event, outcome.session)
}

export const PUBLIC_HANDLERS: Record<string, PublicHandler> = {
  'auth.methods': async () => {
    const { github, oidc, password, emailSignup, demo, signupOpen } = getRuntime()
    return {
      body: {
        github: github !== null,
        oidc: [...oidc.values()].map((provider) => ({ name: provider.name, label: provider.label })),
        password,
        email_signup: emailSignup,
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

  /**
   * Password sign-in: by login, for the people the operator lists; by email, for those who signed up with one.
   * An unknown login or email and a wrong password get the same answer.
   */
  'auth.password': async ({ event, body }) => {
    const { password, emailSignup, router, limiter } = getRuntime()
    if (!password && !emailSignup) throw new ApiFailure('not_found', 'There is no password sign-in here.')
    const typed = String(body.login ?? '').trim()
    const secret = String(body.password ?? '')
    const next = safeNext(typeof body.next === 'string' ? body.next : null)
    if (emailSignup && typed.slice(1).includes('@')) {
      const email = normaliseEmail(typed)
      if (!email || !secret) throw new ApiFailure('invalid_request', 'Enter your email and password.')
      return emailPasswordSignIn(event, email, secret, next)
    }
    if (!password) throw new ApiFailure('invalid_request', 'Enter your email and password.')
    const login = normaliseOtherLogin(typed)
    if (!login || !secret) throw new ApiFailure('invalid_request', 'Enter your login and password.')
    const decision = await limiter.check(passwordLimits(login, clientAddress(event)))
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

  /**
   * Signing up with an email alone: a link whose page lets the mailbox owner choose their password goes to it, or,
   * when it already has an account, a note telling its owner so. Either way the answer is the same.
   */
  'auth.email.signup': async ({ event, body }) => {
    const { emailSignup, router, origin } = getRuntime()
    if (!emailSignup) throw new ApiFailure('not_found', NO_EMAIL_SIGNUP)
    const email = signupAddress(String(body.email ?? ''))
    await limited(emailRequestLimits('signup', email, clientAddress(event)), 'Too many sign-ups.')
    const started = await router.withPlatform(async (tx) => {
      const result = await signUpWithEmail(tx, { email, next: typeof body.next === 'string' ? safeNext(body.next) : null })
      await audit(tx, auditInput(event, { action: 'auth.signup', outcome: 'ok', orgId: null, target: ['email'] }))
      return result
    })
    event.locals.audited = true
    sendDetached(started.kind === 'verify' ? verifyEmail({ origin, to: email, token: started.token }) : signupEmail({ origin, to: email }), 'sign-up')
    return { status: 204, body: null }
  },

  /**
   * A sign-up's emailed link, with the password its reader chose on the page it opened: confirms the email, makes
   * the account with that password, and signs in where the server lets that email in.
   */
  'auth.email.verify': async ({ event, body }) => {
    const { emailSignup, router } = getRuntime()
    if (!emailSignup) throw new ApiFailure('not_found', NO_EMAIL_SIGNUP)
    const secret = String(body.password ?? '')
    checkNewPassword(secret)
    const outcome = await router.withPlatform(async (tx) => {
      const entry = await followVerifyLink(tx, {
        token: String(body.token ?? ''),
        password: secret,
        name: typeof body.name === 'string' ? body.name : null,
      })
      if (!entry) {
        await audit(tx, auditInput(event, { action: 'auth.verify', outcome: 'invalid', orgId: null, target: ['email'] }))
        return { kind: 'invalid' as const }
      }
      const next = safeNext(entry.next)
      const session = await enter(tx, event, entry, next, 'auth.verify')
      return session ? { kind: 'session' as const, session, next } : { kind: 'refused' as const }
    })
    event.locals.audited = true
    if (outcome.kind === 'invalid') throw new ApiFailure('invalid_request', 'That link has expired or was already used. If you confirmed your email already, sign in; otherwise sign up again.')
    if (outcome.kind === 'refused') throw new ApiFailure('forbidden', `Your email is confirmed and your password is set. ${INVITE_ONLY}`)
    signedIn(event, outcome.session)
    return { status: 200, body: { next: outcome.next } }
  },

  /** Asks for a password-reset link, emailed to an email with an account; the answer is the same either way. */
  'auth.email.reset.request': async ({ event, body }) => {
    const { emailSignup, router, origin } = getRuntime()
    if (!emailSignup) throw new ApiFailure('not_found', NO_EMAIL_SIGNUP)
    const email = signupAddress(String(body.email ?? ''))
    await limited(emailRequestLimits('reset', email, clientAddress(event)), 'Too many password resets.')
    const reset = await router.withPlatform(async (tx) => {
      const issued = await requestPasswordReset(tx, { email, next: typeof body.next === 'string' ? safeNext(body.next) : null })
      await audit(tx, auditInput(event, { action: 'auth.reset-request', outcome: 'ok', orgId: null, target: ['email'] }))
      return issued
    })
    event.locals.audited = true
    if (reset) sendDetached(resetEmail({ origin, to: email, token: reset.token }), 'password reset')
    return { status: 204, body: null }
  },

  /**
   * A password-reset link: sets the new password, ends every other session, revokes the user's API tokens and OAuth
   * grants, and signs in where the server lets that email in.
   */
  'auth.email.reset': async ({ event, body }) => {
    const { emailSignup, router } = getRuntime()
    if (!emailSignup) throw new ApiFailure('not_found', NO_EMAIL_SIGNUP)
    const secret = String(body.password ?? '')
    checkNewPassword(secret)
    const outcome = await router.withPlatform(async (tx) => {
      const entry = await resetPassword(tx, { token: String(body.token ?? ''), password: secret })
      if (!entry) {
        await audit(tx, auditInput(event, { action: 'auth.reset', outcome: 'invalid', orgId: null, target: ['email'] }))
        return { kind: 'invalid' as const }
      }
      const next = safeNext(entry.next)
      const session = await enter(tx, event, entry, next, 'auth.reset')
      return session ? { kind: 'session' as const, session, next } : { kind: 'refused' as const }
    })
    event.locals.audited = true
    if (outcome.kind === 'invalid') throw new ApiFailure('invalid_request', 'That link has expired or was already used. Ask for a new one.')
    if (outcome.kind === 'refused') throw new ApiFailure('forbidden', `Your new password is set. ${INVITE_ONLY}`)
    signedIn(event, outcome.session)
    return { status: 200, body: { next: outcome.next } }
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
