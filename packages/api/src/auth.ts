import { z } from 'zod'

import { op } from './define.js'

/**
 * Signing in, for the web UI's sign-in screens (§8.1): which ways in this
 * server offers, a password or a local preview's one-click sign-in, and the
 * beta waitlist a GitHub sign-in off the list lands on. They take no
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
  /** Whether the operator lists people who sign in with a password. */
  password: z.boolean(),
  /** A local preview's one-click demo login; null in every deployment. */
  demo_login: z.string().nullable(),
})

/** The beta waitlist entry a GitHub sign-in off the list made in this browser, within the hour. */
export const PendingWaitlist = z.object({
  /** The GitHub login it signed in as; null when this browser has none pending. */
  login: z.string().nullable(),
  on_list: z.boolean(),
  /** Whether it already said who its team is. */
  described: z.boolean(),
  email: z.string().nullable(),
  team_name: z.string().nullable(),
  team_size: z.string().nullable(),
})

const PUBLIC = { capability: 'anyone', text: 'Anyone: no credential' } as const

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
    summary: 'Signs a person the operator lists in with their password, setting the session cookie. An unknown login and a wrong password get the same answer.',
    auth: [],
    errors: ['invalid_request', 'csrf', 'forbidden', 'not_found', 'rate_limited', 'server_error'],
    body: z.object({ login: z.string().max(200), password: z.string().max(1000) }),
    needs: PUBLIC,
    response: null,
    status: 204,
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
  op({
    id: 'auth.waitlist.get',
    method: 'GET',
    path: '/api/v1/auth/waitlist',
    tag: 'Signing in',
    summary: 'The waitlist entry the GitHub account this browser just signed in as joined, off the beta list: "invite-only for now".',
    auth: [],
    errors: ['rate_limited', 'server_error'],
    needs: PUBLIC,
    response: PendingWaitlist,
    status: 200,
  }),
  op({
    id: 'auth.waitlist.describe',
    method: 'PUT',
    path: '/api/v1/auth/waitlist',
    tag: 'Signing in',
    summary: 'Says who the waitlisted person’s team is, from the browser that signed in within the hour.',
    auth: [],
    errors: ['invalid_request', 'csrf', 'forbidden', 'rate_limited', 'server_error'],
    body: z.object({
      email: z.string().max(320),
      team_name: z.string().max(200),
      team_size: z.string().max(40),
      note: z.string().max(2000).optional(),
    }),
    needs: PUBLIC,
    response: null,
    status: 204,
  }),
] as const
