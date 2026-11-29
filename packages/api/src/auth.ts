import { z } from 'zod'

import { op } from './define.js'

/**
 * Signing in, for the web UI's sign-in screens (§8.1): which ways in this
 * server offers, a password or a local preview's one-click sign-in, and,
 * where the operator turns it on, signing up with an email: its emailed link
 * opens a page where the mailbox owner chooses their password, and another
 * sets a new one.
 * Signing in is signing up while sign-up is open. They take no
 * credential (`auth: []`): a sign-in answers by setting the session cookie,
 * and each change must come from the server's own origin. Signing in with
 * GitHub or an OIDC provider stays a redirect through the server
 * (`/auth/github`, `/auth/oidc/{provider}`), as OAuth needs.
 */

const next = z.string().max(2000).optional().describe('Where the browser goes once signed in; an invite link (`/invite/dki_…`) lets its holder in')

export const SignInMethods = z.object({
  /** Whether GitHub sign-in is set up. */
  github: z.boolean(),
  /** The OIDC providers this server trusts, by name. */
  oidc: z.array(z.object({ name: z.string(), label: z.string() })),
  /** Whether the operator lists people who sign in with a login and a password. */
  password: z.boolean(),
  /** Whether anyone may sign up with an email, choosing their password on the page its emailed link opens; they then sign in with both (`auth.password`). */
  email_signup: z.boolean(),
  /** A local preview's one-click demo login; null in every deployment. */
  demo_login: z.string().nullable(),
  /** `open`: anyone a provider vouches for may sign in and create an account; `invite-only`: members, invitees and the server's list. */
  signup: z.enum(['open', 'invite-only']),
  /** What a new account may hold and spend: the server's limits, such as the free ones where its operator set them. */
  limits: z.object({
    seats: z.number().int(),
    dockets: z.number().int(),
    documents_per_docket: z.number().int(),
    /** Each account's monthly AI budget, in US dollars. */
    ai_monthly_usd: z.number(),
    /** `free`: the cheap model only, and no enrichment, consolidation or cognee. */
    ai_tier: z.enum(['free', 'full']),
  }),
})

const PUBLIC = { capability: 'anyone', text: 'Anyone: no credential' } as const
/** The secret of an emailed link (`?token=` on the page it opens). */
const emailToken = z.string().max(200)
const newPassword = z.string().max(1024).describe('At least 10 characters')
/** Where a confirmed or reset sign-in goes next. */
export const EmailEntered = z.object({ next: z.string() })

export const AUTH_OPERATIONS = [
  op({
    id: 'auth.methods',
    method: 'GET',
    path: '/api/v1/auth/methods',
    tag: 'Signing in',
    summary: 'The ways in this server offers: GitHub, its OIDC providers, a password, or a local preview’s demo login.',
    auth: [],
    errors: ['rate_limited', 'server_error'],
    needs: PUBLIC,
    response: SignInMethods,
    status: 200,
  }),
  op({
    id: 'auth.password',
    method: 'POST',
    path: '/api/v1/auth/password',
    tag: 'Signing in',
    summary:
      'Signs a person in with a password, setting the session cookie: by the login the operator gave them, or by the email they signed up with. An unknown login or email, an unconfirmed email and a wrong password get the same answer.',
    auth: [],
    errors: ['invalid_request', 'csrf', 'forbidden', 'not_found', 'rate_limited', 'server_error'],
    body: z.object({ login: z.string().max(254).describe('A login (`jo.bloggs`), or the email an account signed up with'), password: z.string().max(1024), next }),
    needs: PUBLIC,
    response: null,
    status: 204,
  }),
  op({
    id: 'auth.email.signup',
    method: 'POST',
    path: '/api/v1/auth/email/signup',
    tag: 'Signing in',
    summary:
      'Signs up with an email alone: emails a link that opens a page where the mailbox owner chooses their password (`auth.email.verify`). No password is taken here, so signing up with someone else’s email gives nobody theirs. The answer is the same whether or not the email already has an account (its owner is emailed about it instead).',
    auth: [],
    errors: ['invalid_request', 'csrf', 'not_found', 'rate_limited', 'server_error'],
    body: z.object({ email: z.string().max(254), next }),
    needs: PUBLIC,
    response: null,
    status: 204,
  }),
  op({
    id: 'auth.email.verify',
    method: 'POST',
    path: '/api/v1/auth/email/verify',
    tag: 'Signing in',
    summary:
      'Follows a sign-up’s emailed link with the password (and, optionally, the name) its reader chose on the page it opened: confirms the email, makes the account with that password, and signs in (setting the session cookie) where the server lets that email in. A link works once, for a day.',
    auth: [],
    errors: ['invalid_request', 'csrf', 'forbidden', 'not_found', 'rate_limited', 'server_error'],
    body: z.object({ token: emailToken, password: newPassword, name: z.string().max(200).optional() }),
    needs: PUBLIC,
    response: EmailEntered,
    status: 200,
  }),
  op({
    id: 'auth.email.reset.request',
    method: 'POST',
    path: '/api/v1/auth/email/reset-request',
    tag: 'Signing in',
    summary: 'Emails a link that sets a new password, to an email with an account. The answer is the same whether or not it has one.',
    auth: [],
    errors: ['invalid_request', 'csrf', 'not_found', 'rate_limited', 'server_error'],
    body: z.object({ email: z.string().max(254), next }),
    needs: PUBLIC,
    response: null,
    status: 204,
  }),
  op({
    id: 'auth.email.reset',
    method: 'POST',
    path: '/api/v1/auth/email/reset',
    tag: 'Signing in',
    summary:
      'Follows a password-reset link: sets the new password, ends every session the account had, revokes every API token it owns or created (service accounts' tokens included, which must be issued again) and OAuth grant it approved, and signs in (setting the session cookie) where the server lets that email in. A link works once, for an hour.',
    auth: [],
    errors: ['invalid_request', 'csrf', 'forbidden', 'not_found', 'rate_limited', 'server_error'],
    body: z.object({ token: emailToken, password: newPassword }),
    needs: PUBLIC,
    response: EmailEntered,
    status: 200,
  }),
  op({
    id: 'auth.demo',
    method: 'POST',
    path: '/api/v1/auth/demo',
    tag: 'Signing in',
    summary: "A local preview's one-click sign-in, as the GitHub user it names, setting the session cookie. Absent (404) in every deployment.",
    auth: [],
    errors: ['invalid_request', 'csrf', 'forbidden', 'not_found', 'rate_limited', 'server_error'],
    body: z.object({ next }),
    needs: PUBLIC,
    response: null,
    status: 204,
  }),
] as const
