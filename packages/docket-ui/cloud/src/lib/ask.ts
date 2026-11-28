// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from '@sveltejs/kit'

import { ASK_SCOPE_COOKIE } from '$platform/ask/scope'
import type { AskView } from '$platform/server/ask-page'

import { redirectTo, text, type PageAction } from './actions'
import { call, refused } from './api'

/**
 * Ask - the casebook's and a docket's Chat tab - as the server's pages drew
 * it: `chats.overview` for the page, the scope it remembers in its cookie
 * (as the server's page kept it), and deleting a chat (`chats.delete`). The
 * question itself streams from `chats.ask`, which the page's composer calls.
 */

const cookie = () => document.cookie.match(new RegExp(`(?:^|;\\s*)${ASK_SCOPE_COOKIE}=([^;]*)`))?.[1]

/** One load of the page: `docket` is the Chat tab's, or null in the casebook. */
export async function loadAsk(fetcher: typeof fetch, url: URL, org: string, docket: string | null): Promise<AskView> {
  const params = url.searchParams
  const joined = (name: string) => params.getAll(name).filter(Boolean).join(',') || undefined
  try {
    const remembered = cookie()
    const view = await call(fetcher, 'chats.overview', {
      params: { acct: org },
      query: {
        docket: docket ?? undefined,
        chat: params.get('chat') ?? undefined,
        ws: joined('ws'),
        remembered: remembered ? decodeURIComponent(remembered) : undefined,
        mode: params.get('mode') === 'search' ? 'search' : undefined,
        q: params.get('q') ?? undefined,
        type: joined('type'),
        tag: joined('tag'),
        view: params.get('view') === 'graph' ? 'graph' : undefined,
      },
    })
    // A chat asking more than this docket opens in the casebook's Ask, where its scope can be seen.
    if (view.moved) redirect(303, `/a/${encodeURIComponent(org)}/ask?chat=${encodeURIComponent(view.moved)}`)
    // The casebook's Ask remembers a scope its address names, so the next visit and New chat keep it.
    if (view.remember) document.cookie = `${ASK_SCOPE_COOKIE}=${encodeURIComponent(view.remember)}; path=/o/${org}; max-age=31536000; samesite=lax`
    return view as unknown as AskView
  } catch (cause) {
    refused(cause, url)
  }
}

/** The page's own forms: deleting a chat, then the page without it. */
export function askActions(base: () => string, org: () => string): Record<string, PageAction> {
  return {
    delete: async (form) => {
      await call(fetch, 'chats.delete', { params: { acct: org(), id: text(form, 'chat') } })
      return redirectTo(base())
    },
  }
}
