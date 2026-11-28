// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'

import { askQuestion, type AskAudit, type Question } from '../ask-chat'
import { askView, deleteOwnChat } from '../ask-page'
import { ApiFailure } from './caller'
import { account, auditFields, recordCall, type ApiCall, type Handler } from './context'

/**
 * Ask over `/api/v1` (`@docket/api`'s ask.ts): the page's view, the streamed
 * ask and deleting a chat - each the caller's own chats, on the dockets they
 * read.
 */

const list = (value: unknown) => (typeof value === 'string' && value ? value.split(',').map((each) => each.trim()).filter(Boolean) : [])

/** An ask's events in the account's log as `ask.question`, as the page's ask recorded them. */
function askAudit(call: ApiCall): AskAudit {
  const asQuestion = { ...call, action: 'ask.question' }
  return {
    async refused(fields) {
      await recordCall({ ...asQuestion, audit: { ...call.audit, target: fields.target, written: false } }, fields.outcome)
    },
    async saved(tx, fields) {
      await audit(tx, auditFields({ ...asQuestion, audit: { ...call.audit, target: fields.target, args: fields.args } }, fields.outcome))
    },
  }
}

export const ASK_HANDLERS: Record<string, Handler> = {
  'chats.overview': async (call) => {
    const acct = await account(call)
    const params = new URLSearchParams()
    for (const name of ['chat', 'mode', 'q', 'view'] as const) if (typeof call.query[name] === 'string') params.set(name, call.query[name] as string)
    for (const name of ['ws', 'type', 'tag'] as const) for (const each of list(call.query[name])) params.append(name, each)
    const docket = typeof call.query.docket === 'string' && call.query.docket ? call.query.docket : null
    const remembered = typeof call.query.remembered === 'string' ? call.query.remembered : null
    return { body: await askView(acct, call.caller.user.id, { docket, params, remembered }) }
  },

  'chats.ask': async (call) => {
    const acct = await account(call)
    const input: Question = {
      question: String(call.body.question ?? '').replace(/\r\n/g, '\n'),
      chatId: typeof call.body.chat === 'string' ? call.body.chat : '',
      workspaces: (call.body.ws as string[] | undefined) ?? [],
    }
    // The answer and its audit event (`ask.question`) are saved together while the stream runs; a refusal records
    // its own. Not again as the API call.
    call.audit.written = true
    const record = askAudit(call)
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let open = true
        const send = (line: unknown) => {
          if (!open) return
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`))
          } catch {
            // The page went away: the answer is still saved to the chat.
            open = false
          }
        }
        try {
          const asked = await askQuestion(record, acct, call.caller.user.id, input, send)
          if ('chat' in asked) send({ type: 'done', chat: asked.chat })
          else {
            if (asked.status !== 429) await record.refused({ outcome: asked.status === 404 ? 'denied' : asked.status === 409 ? 'error' : 'invalid', target: [] })
            send({ type: 'problem', status: asked.status, problem: asked.problem })
          }
        } catch (cause) {
          console.error(`[${call.meta.requestId}] ask: ${cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)}`)
          await record.refused({ outcome: 'error', target: [] }).catch(() => undefined)
          send({ type: 'problem', status: 500, problem: 'The question could not be answered just now. Try again.' })
        } finally {
          if (open) controller.close()
        }
      },
    })
    return { body: null, stream }
  },

  'chats.delete': async (call) => {
    const acct = await account(call)
    const id = call.params.id ?? ''
    call.audit.target = [id]
    const deleted = await deleteOwnChat(acct, call.caller.user.id, id, async (tx) => {
      await audit(tx, auditFields(call, 'ok'))
      call.audit.written = true
    })
    if (!deleted) throw new ApiFailure('not_found', 'That chat is not there any more.')
    return { status: 204, body: null }
  },
}
