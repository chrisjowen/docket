import { z } from 'zod'

import { acct, op, SESSION, withAcct } from './define.js'

/**
 * Ask - the casebook's and a docket's Chat tab: a member's questions to the
 * dockets they read, answered by the agent over each docket's tools and saved
 * as their chats, and the direct search over the same dockets. A chat is its
 * asker's alone.
 */

const timestamp = z.iso.datetime({ offset: true })
/** Described by the view that draws it, not here. */
const loose = z.record(z.string(), z.unknown())
const list = z.string().max(2000).optional().describe('Comma-separated')

/**
 * The Ask page (`chats.overview`): the dockets the caller may ask and the ones
 * chosen, their chats (only those asking `docket` alone, on its Chat tab), one
 * chat in full, and - in search mode - the direct search's results and filter
 * counts. `moved` names a chat that asks more than `docket`, which opens in the
 * casebook's Ask instead; `remember` is the scope the page keeps for next time.
 */
export const AskView = z.object({
  workspaces: z.array(z.object({ slug: z.string(), name: z.string() })),
  slots: loose,
  docket: z.object({ slug: z.string(), name: z.string() }).nullable(),
  selected: z.array(z.string()),
  mode: z.enum(['chat', 'search']),
  chats: z.array(z.object({ id: z.string(), title: z.string(), updatedAt: timestamp })),
  chat: z.object({ id: z.string(), title: z.string(), messages: z.array(z.object({ seq: z.number().int(), role: z.string(), body: loose, at: timestamp })) }).nullable(),
  search: loose,
  moved: z.string().nullable(),
  remember: z.string().nullable(),
})

/** One line of an answer as it is made: a turn of the model, a look-up starting or ending, then the chat or why there is none. */
export const AskEvent = z.union([
  z.object({ type: z.literal('turn'), turn: z.number().int() }),
  z.object({ type: z.literal('step'), index: z.number().int(), step: loose }),
  z.object({ type: z.literal('done'), chat: z.string() }),
  z.object({ type: z.literal('problem'), status: z.number().int(), problem: z.string() }),
])

export const ASK_OPERATIONS = [
  op({
    id: 'chats.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/ask',
    tag: 'Ask',
    summary: 'The Ask page: the dockets you may ask, your chats and one in full, or the direct search over the chosen dockets.',
    params: acct,
    auth: SESSION,
    query: z.object({
      docket: z.string().max(40).optional().describe("A docket's Chat tab: asks it alone"),
      chat: z.string().max(80).optional(),
      ws: list.describe('The dockets the address names, by slug'),
      remembered: z.string().max(2000).optional().describe('The scope the page kept from last time'),
      mode: z.enum(['chat', 'search']).optional(),
      q: z.string().max(2000).optional(),
      type: list,
      tag: list,
      view: z.enum(['list', 'graph']).optional(),
    }),
    needs: { capability: 'read', on: 'anywhere', text: 'Read somewhere in the account; only the dockets you read are asked' },
    response: AskView,
    status: 200,
  }),
  op({
    id: 'chats.ask',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/ask',
    tag: 'Ask',
    summary:
      'Asks the chosen dockets (a follow-up to one of your chats, or a new one), answered as a stream: one JSON object a line as the agent works, then the chat the answer was saved to, or why there is none.',
    params: acct,
    auth: ['session'],
    body: z.object({ question: z.string().max(8000), chat: z.string().max(80).optional(), ws: z.array(z.string().max(40)).max(100) }),
    needs: { capability: 'read', on: 'anywhere', text: 'Your own session, reading the dockets you ask' },
    response: null,
    status: 200,
    stream: { contentType: 'application/x-ndjson', event: AskEvent },
  }),
  op({
    id: 'chats.delete',
    method: 'DELETE',
    path: '/api/v1/accounts/{acct}/chats/{id}',
    tag: 'Ask',
    summary: 'Deletes one of your chats.',
    params: withAcct({ id: z.string().min(1).max(80) }),
    auth: ['session'],
    needs: { capability: 'read', on: 'anywhere', text: 'Your own chat' },
    response: null,
    status: 204,
  }),
] as const
