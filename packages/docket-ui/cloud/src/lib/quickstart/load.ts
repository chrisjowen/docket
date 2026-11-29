// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from '@sveltejs/kit'

import { call, refused } from '$lib/api'
import { agentOf, surfaceOf } from '$lib/quickstart'

/**
 * What every signed-in step of the website flow starts from: their personal account (`personal.get`), and the
 * assistant and where they use it, from the address. Signed out, they sign in first; with no personal account yet,
 * it is made first.
 */
export async function quickstartStep(fetcher: typeof fetch, url: URL, user: unknown) {
  if (!user) redirect(303, '/quickstart/signin')
  let personal
  try {
    personal = await call(fetcher, 'personal.get')
  } catch (cause) {
    refused(cause, url)
  }
  if (!personal.account) redirect(303, '/quickstart/making')
  const agent = agentOf(url.searchParams.get('agent'))
  return {
    personal: { account: personal.account, docket: personal.docket, mcpUrl: personal.mcp_url, agentsMdUrl: personal.agents_md_url },
    agentId: agent.id,
    surface: surfaceOf(url.searchParams.get('surface')),
    capture: url.searchParams.get('capture') === 'ask' ? ('ask' as const) : ('auto' as const),
  }
}
