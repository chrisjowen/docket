// SPDX-License-Identifier: AGPL-3.0-only
import { error } from '@sveltejs/kit'

import { AGENTS } from '$lib/quickstart'

import type { PageLoad } from './$types'

/** Way 2, as it happens in one assistant: a conversation to click through, following AGENTS.md step by step. */
export const load: PageLoad = ({ params }) => {
  if (!AGENTS.some((agent) => agent.id === params.agent) || !['app', 'tool'].includes(params.surface)) error(404, 'Not found')
  return { agentId: params.agent, surfaceId: params.surface === 'app' ? ('app' as const) : ('tool' as const) }
}
