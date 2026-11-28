import { z } from 'zod'

import { SESSION, op } from './define.js'

/**
 * Joining an account (tenancy v2 §6): the invites waiting for you, which
 * your home page lists, and an invite's own link, which anyone holding it
 * may open - signed out it says what it is for and sends them to sign in;
 * signed in they accept or decline it. Holding the link to an invite by
 * email lets its holder in, whatever GitHub knows them by; an invite to a
 * GitHub login is that login's alone. Answering takes your own session.
 */

const timestamp = z.iso.datetime({ offset: true })
const link = z.object({ link: z.string().regex(/^dki_[A-Za-z0-9_-]{32}$/, 'an invite link: dki_…') })
const PERSON = { capability: 'signed-in', text: 'Your own browser session' } as const

/** Where someone lands once they join: the docket, the space, or the account they were invited to. */
const Joined = z.object({ account: z.string(), landing: z.string().describe('Where they land, as a web UI address: from a link, the docket, space or account it was for; from your list, the account') })
const Declined = z.object({ account_name: z.string() })

export const JOINING_OPERATIONS = [
  op({
    id: 'me.invites.list',
    method: 'GET',
    path: '/api/v1/me/invites',
    tag: 'Me',
    summary: 'The open invites waiting for you, to your GitHub login or one of your email addresses: your home page’s list.',
    auth: SESSION,
    needs: PERSON,
    response: z.object({
      invites: z.array(
        z.object({
          id: z.string(),
          account: z.object({ name: z.string(), slug: z.string() }),
          /** What it gives: a role on the account, one space or one docket ("Writer on one docket"), or Owner. */
          role: z.string(),
          invited_by: z.string(),
          expires_at: timestamp,
        }),
      ),
    }),
    status: 200,
  }),
  op({
    id: 'me.invites.accept',
    method: 'POST',
    path: '/api/v1/me/invites/{id}/accept',
    tag: 'Me',
    summary: 'Accepts an invite waiting for you: you join the account, with what it gives.',
    auth: SESSION,
    params: z.object({ id: z.string().min(1).max(100) }),
    needs: PERSON,
    response: Joined,
    status: 200,
  }),
  op({
    id: 'me.invites.decline',
    method: 'POST',
    path: '/api/v1/me/invites/{id}/decline',
    tag: 'Me',
    summary: 'Declines an invite waiting for you.',
    auth: SESSION,
    params: z.object({ id: z.string().min(1).max(100) }),
    needs: PERSON,
    response: Declined,
    status: 200,
  }),
  op({
    id: 'invite-links.get',
    method: 'GET',
    path: '/api/v1/invite-links/{link}',
    tag: 'Signing in',
    summary: "An invite's link: who invited whom to what, and whether it is still open. Anyone holding it may read it; `mine` says whether the signed-in person may answer it.",
    auth: [],
    errors: ['not_found', 'rate_limited', 'server_error'],
    params: link,
    needs: { capability: 'anyone', text: 'Anyone holding the link' },
    response: z.object({
      signed_in: z.boolean(),
      invite: z.object({
        account_name: z.string(),
        gives: z.string(),
        invited_by: z.string(),
        to: z.string().nullable(),
        expires_at: timestamp,
        state: z.string(),
        mine: z.boolean(),
      }),
    }),
    status: 200,
  }),
  op({
    id: 'invite-links.accept',
    method: 'POST',
    path: '/api/v1/invite-links/{link}/accept',
    tag: 'Signing in',
    summary: 'Accepts the invite the link is for: you join the account. It works once, for 7 days.',
    auth: SESSION,
    params: link,
    needs: PERSON,
    response: Joined,
    status: 200,
  }),
  op({
    id: 'invite-links.decline',
    method: 'POST',
    path: '/api/v1/invite-links/{link}/decline',
    tag: 'Signing in',
    summary: 'Declines the invite the link is for.',
    auth: SESSION,
    params: link,
    needs: PERSON,
    response: Declined,
    status: 200,
  }),
] as const
