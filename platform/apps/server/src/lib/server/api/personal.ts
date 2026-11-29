// SPDX-License-Identifier: AGPL-3.0-only
import { PersonalAccountError, ensurePersonalAccount, findPersonalAccount, personalView } from '../personal'
import { ApiFailure } from './caller'
import { refuse, type Handler } from './context'

/**
 * Your personal account (quick start), as the web UI's quick start reads and
 * makes it: `personal.get` makes nothing; `personal.ensure` makes the account
 * and its Me docket when you have none, and answers the one you have when you
 * do. Both take your own browser session, never a token.
 */
export const PERSONAL_HANDLERS: Record<string, Handler> = {
  'personal.get': async (call) => {
    const session = call.caller.session
    if (!session) refuse('Only your own browser session can do this, never a token.')
    return { body: personalView(session, await findPersonalAccount(session.id)) }
  },

  'personal.ensure': async (call) => {
    const session = call.caller.session
    if (!session) refuse('Only your own browser session can do this, never a token.')
    try {
      const { account, created } = await ensurePersonalAccount(session, call.meta)
      call.audit.orgId = account.org.id
      call.audit.target = [`org:${account.org.id}`]
      call.audit.args = { created }
      return { body: { ...personalView(session, account), created } }
    } catch (cause) {
      if (cause instanceof PersonalAccountError) {
        throw new ApiFailure(cause.code === 'forbidden' ? 'forbidden' : cause.code === 'limit' ? 'conflict' : 'server_error', cause.message)
      }
      throw cause
    }
  },
}
