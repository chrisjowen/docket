// SPDX-License-Identifier: AGPL-3.0-only
import { CORS_HEADERS, preflight } from '$lib/server/cors'
import { handlePersonalMcp } from '$lib/server/mcp-account'

import type { RequestHandler } from './$types'

/** The bare MCP address (quick start): one for everyone, reaching the signed-in person's personal account. See `handlePersonalMcp`. */
export const POST: RequestHandler = (event) => handlePersonalMcp(event)

/** No server-sent event stream: every answer comes back on its POST. */
const notAllowed: RequestHandler = () =>
  new Response('Send one JSON-RPC message per POST.', { status: 405, headers: { ...CORS_HEADERS, allow: 'POST, OPTIONS' } })

export const GET = notAllowed
export const DELETE = notAllowed
export const OPTIONS: RequestHandler = preflight
