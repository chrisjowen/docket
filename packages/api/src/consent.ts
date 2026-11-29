import { z } from 'zod'

import { SESSION, op } from './define.js'

/**
 * The consent screen of the MCP OAuth flow (§8.2 step 4; tenancy v2 §3.4,
 * §4), for the web UI's screen to call: who is asking, the host the code
 * will be sent to, and the docket or the account; allowing it makes a named
 * connection that acts as the user, over the dockets they choose, perhaps
 * read-only. Only the browser that started the request reaches it - its
 * interaction cookie is checked - and only with its own session.
 */

const uid = z.object({ uid: z.string().min(1).max(200) })

/** The consent request, as its screen shows it (`oauth.consent.get`, in the page's own shape). */
export const ConsentView = z.object({
  client: z.object({
    name: z.string(),
    id: z.string(),
    metadataDocument: z.boolean(),
    metadataHost: z.string().nullable(),
    redirectHost: z.string().nullable(),
    redirectUri: z.string().nullable(),
    localApp: z.boolean(),
    device: z.boolean(),
    preRegistered: z.boolean(),
  }),
  /** The MCP address asked for: a docket's, or the account's. */
  resource: z.string().nullable(),
  /**
   * The bare address (`/mcp`, quick start): the signed-in person's personal account, whose Me docket comes first.
   * With no personal account yet, `target` is null: allowing makes the account (or `personal.ensure` first).
   */
  personal: z.boolean(),
  /** The connection's name to start from: the client's, and where this browser signs in from. */
  suggestedName: z.string(),
  /** What it would reach; null where the user cannot let a client in (no access to the docket, or to any). */
  target: z
    .object({
      orgName: z.string(),
      orgSlug: z.string(),
      /** The account's address: one for all its dockets, so the user chooses which. */
      account: z.boolean(),
      workspaceName: z.string().nullable(),
      workspaceSlug: z.string().nullable(),
      workspaceId: z.string().nullable(),
      role: z.string(),
      readOnlyHere: z.boolean(),
      dockets: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string(), spaceId: z.string(), space: z.string(), readOnly: z.boolean() })),
    })
    .nullable(),
})

const Continue = z.object({ continue_to: z.string().describe('Where the browser goes on to: back to the client, through the authorization server') })

export const CONSENT_OPERATIONS = [
  op({
    id: 'oauth.consent.get',
    method: 'GET',
    path: '/api/v1/oauth/consent/{uid}',
    tag: 'Connections',
    summary: 'An MCP client’s request to connect, as its consent screen shows it: for the browser that started it alone.',
    auth: SESSION,
    params: uid,
    needs: { capability: 'signed-in', text: 'Your own browser session, in the browser that started the request' },
    response: ConsentView,
    status: 200,
  }),
  op({
    id: 'oauth.consent.approve',
    method: 'POST',
    path: '/api/v1/oauth/consent/{uid}/approve',
    tag: 'Connections',
    summary:
      'Allows it: a named connection acting as you, over the docket asked for and those chosen (or every docket you reach), perhaps read-only. Answers where the browser goes on to.',
    auth: SESSION,
    params: uid,
    body: z.object({
      name: z.string().max(80).optional(),
      read_only: z.boolean().optional(),
      reach: z.enum(['all', 'chosen']).describe('all: every docket you reach, now and later; chosen: the one asked for and `dockets`'),
      dockets: z.array(z.string().max(100)).max(200).optional().describe('Docket ids, of those you reach'),
    }),
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket asked for (at the account’s address, on one of its dockets)' },
    response: Continue,
    status: 200,
  }),
  op({
    id: 'oauth.consent.deny',
    method: 'POST',
    path: '/api/v1/oauth/consent/{uid}/deny',
    tag: 'Connections',
    summary: 'Denies it. Answers where the browser goes on to.',
    auth: SESSION,
    params: uid,
    needs: { capability: 'signed-in', text: 'Your own browser session, in the browser that started the request' },
    response: Continue,
    status: 200,
  }),
] as const
