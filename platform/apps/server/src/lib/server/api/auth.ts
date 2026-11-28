// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'
import { SESSION_COOKIE, createSession, hashSecret, passwordSignIn, sessionCookieOptions } from '@docket/platform-auth'
import { passwordLimits, rateLimitMessage } from '@docket/platform-limits'
import { describeWaitlistEntry, mayEnter, normaliseOtherLogin, upsertGitHubUser, waitlistEntryOf } from '@docket/platform-tenancy'
import type { RequestEvent } from '@sveltejs/kit'

import { auditInput, clientAddress } from '../request'
import { getRuntime } from '../runtime'
import { PENDING_COOKIE, inviteLinkOf } from '../signin'
import { parseWaitlistForm } from '../waitlist'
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

type Pending = { github_id: string; github_login: string; email: string | null }

/** The GitHub identity this browser signed in as within the hour, which the beta refused. */
async function pendingOf(secret: string | undefined): Promise<Pending | null> {
  if (!secret) return null
  const { rows } = await getRuntime().router.withPlatform((tx) =>
    tx.query<Pending>(
      `SELECT github_id, github_login, email FROM platform.access_requests
        WHERE id_hash = $1 AND created_at > now() - interval '1 hour'`,
      [hashSecret(secret)],
    ),
  )
  return rows[0] ?? null
}

/** Starts the session: its cookie on the answer, as the sign-in page set it. */
function signedIn(event: RequestEvent, session: { id: string; expiresAt: Date }): Answer {
  event.cookies.set(SESSION_COOKIE, session.id, sessionCookieOptions({ secure: getRuntime().secureCookies, expiresAt: session.expiresAt }))
  return { status: 204, body: null }
}

export const PUBLIC_HANDLERS: Record<string, PublicHandler> = {
  'auth.methods': async () => {
    const { github, oidc, password, demo } = getRuntime()
    return {
      body: {
        github: github !== null,
        oidc: [...oidc.values()].map((provider) => ({ name: provider.name, label: provider.label })),
        password,
        // Only a local preview has one (DOCKET_DEMO_LOGIN).
        demo_login: demo?.login ?? null,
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
    const { demo, router } = getRuntime()
    if (!demo) throw new ApiFailure('not_found', 'There is no demo sign-in here.')
    const identity = { id: demo.githubId, login: demo.login, name: null, avatarUrl: null, emails: [] }
    const inviteLink = inviteLinkOf(typeof body.next === 'string' ? body.next : '/')
    const session = await router.withPlatform(async (tx) => {
      if (!(await mayEnter(tx, { provider: 'github', github: identity }, { inviteLink }))) return null
      const user = await upsertGitHubUser(tx, identity)
      const created = await createSession(tx, { userId: user.id, ip: clientAddress(event), userAgent: event.request.headers.get('user-agent') })
      await audit(tx, { ...auditInput(event, { action: 'auth.signin', outcome: 'ok', orgId: null, target: [`demo:${demo.login}`] }), actor: `user:${user.id}` })
      return created
    })
    event.locals.audited = true
    if (!session) throw new ApiFailure('forbidden', `${demo.login} is not on this preview's beta list (DOCKET_BETA_ALLOWLIST).`)
    return signedIn(event, session)
  },

  /** "Docket Cloud is invite-only for now" (§8.1): the waitlist entry signing in with GitHub made for this browser. */
  'auth.waitlist.get': async ({ event }) => {
    const pending = await pendingOf(event.cookies.get(PENDING_COOKIE))
    const entry = pending ? await getRuntime().router.withPlatform((tx) => waitlistEntryOf(tx, Number(pending.github_id))) : null
    return {
      body: {
        login: pending?.github_login ?? null,
        on_list: entry !== null,
        described: Boolean(entry?.teamName),
        email: entry?.email ?? pending?.email ?? null,
        team_name: entry?.teamName ?? null,
        team_size: entry?.teamSize ?? null,
      },
    }
  },

  /** Who the waitlisted person's team is: only from the browser that signed in, within the hour (its pending cookie). */
  'auth.waitlist.describe': async ({ event, body }) => {
    const expired = new ApiFailure('forbidden', 'This form expired. Sign in with GitHub again.')
    const pending = await pendingOf(event.cookies.get(PENDING_COOKIE))
    if (!pending) throw expired
    const form = new FormData()
    for (const [field, value] of [
      ['email', body.email],
      ['team', body.team_name],
      ['size', body.team_size],
      ['note', body.note],
    ] as const) {
      form.set(field, typeof value === 'string' ? value : '')
    }
    const parsed = parseWaitlistForm(form)
    if (!parsed.ok) {
      const at = { email: 'body.email', team: 'body.team_name', size: 'body.team_size', note: 'body.note' } as const
      throw new ApiFailure(
        'invalid_request',
        Object.values(parsed.problems).join(' '),
        Object.entries(parsed.problems).map(([field, message]) => ({ path: at[field as keyof typeof at], message: message ?? '' })),
      )
    }
    const { email, teamName, teamSize, note } = parsed.request
    const updated = await getRuntime().router.withPlatform(async (tx) => {
      const id = await describeWaitlistEntry(tx, Number(pending.github_id), { email, teamName, teamSize, note })
      if (!id) return false
      await audit(tx, auditInput(event, { action: 'waitlist.details', outcome: 'ok', orgId: null, target: [`waitlist:${id}`, `github:${pending.github_login}`] }))
      return true
    })
    if (!updated) throw expired
    event.locals.audited = true
    return { status: 204, body: null }
  },
}
