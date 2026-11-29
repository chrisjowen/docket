// SPDX-License-Identifier: AGPL-3.0-only
import { agentsMarkdown } from '$lib/server/agents-md'
import { getRuntime } from '$lib/server/runtime'

import type { RequestHandler } from './$types'

/**
 * `/AGENTS.md` (quick start): the setup instructions an AI assistant follows when its person pastes "Set up Docket
 * using <host>/AGENTS.md". Public Markdown, no sign-in: it names this server's own address and ways in.
 */
export const GET: RequestHandler = () => {
  const { origin, github, oidc, password } = getRuntime()
  return new Response(agentsMarkdown({ origin, github: github !== null, oidc: [...oidc.values()], password }), {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
    },
  })
}
