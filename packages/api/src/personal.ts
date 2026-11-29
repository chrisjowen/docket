import { z } from 'zod'

import { SESSION, op } from './define.js'

/**
 * Your personal account (quick start): one account of your own, made on your
 * first sign-in with a docket called Me, which the bare MCP address (`/mcp`)
 * reaches once an AI client signs in to it. Reading it (`personal.get`) makes
 * nothing; making it (`personal.ensure`) answers the one you have when there is
 * one. Both take your own browser session.
 */

const PersonalDocket = z.object({ slug: z.string(), name: z.string(), number: z.string().nullable() })

export const PersonalView = z.object({
  /** Your personal account, or null until it is made. */
  account: z.object({ slug: z.string(), name: z.string() }).nullable(),
  /** Its Me docket, or null when there is no account or Me was deleted. */
  docket: PersonalDocket.nullable(),
  /** The one MCP address every assistant uses: it finds your personal account when the assistant signs in. */
  mcp_url: z.string(),
  /** The setup instructions an assistant follows: this server's `/AGENTS.md`. */
  agents_md_url: z.string(),
  /** Whether you may have one made: anyone while sign-up is open; on an invite-only server, only the people on its list. */
  may_create: z.boolean(),
})

export const PERSONAL_OPERATIONS = [
  op({
    id: 'personal.get',
    method: 'GET',
    path: '/api/v1/me/personal',
    tag: 'Me',
    summary: 'Your personal account and its Me docket, if you have them, and the one MCP address that reaches them.',
    auth: SESSION,
    needs: { capability: 'signed-in', text: 'Your own browser session' },
    response: PersonalView,
    status: 200,
  }),
  op({
    id: 'personal.ensure',
    method: 'POST',
    path: '/api/v1/me/personal',
    tag: 'Me',
    summary:
      'Makes your personal account, named for you, with a docket called Me from the personal-knowledge template; or answers the one you have. It is not counted against the accounts one person may own.',
    auth: SESSION,
    body: z.object({}),
    needs: { capability: 'allowlisted', text: 'Allowed to create accounts: anyone while sign-up is open' },
    response: PersonalView.extend({ created: z.boolean() }),
    status: 200,
  }),
] as const
