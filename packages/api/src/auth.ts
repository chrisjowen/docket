import { z } from 'zod'

import { op } from './define.js'

/**
 * Signing in, for the web UI's sign-in screens (§8.1): which ways in this
 * server offers, and a password or a local preview's one-click sign-in.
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
  /** Whether the operator lists people who sign in with a password. */
  password: z.boolean(),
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
] as const
