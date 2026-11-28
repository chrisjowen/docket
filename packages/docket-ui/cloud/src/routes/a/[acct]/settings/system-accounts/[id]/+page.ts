// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import type { GrantRow } from '$lib/views'

import type { PageLoad } from './$types'

/** One system account (`system-accounts.detail`): its grants, its tokens, and the dockets a new token may name. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const view = await call(fetch, 'system-accounts.detail', { params: { acct: params.acct, id: params.id }, query: { created: url.searchParams.has('created') ? '1' : undefined } })
    return {
      ...view,
      account: view.account as unknown as { id: string; name: string; description: string | null; access: string; managed: boolean; createdAt: string | null; createdBy: string | null },
      grants: view.grants as unknown as GrantRow[],
      roles: view.roles as unknown as { id: string; name: string; description: string | null; caps: string[]; builtin: boolean; grants: number }[],
      tokens: view.tokens as unknown as {
        id: string
        prefix: string
        name: string | null
        readOnly: boolean
        dockets: { id: string; slug: string; name: string }[] | null
        createdAt: string
        expiresAt: string
        lastUsedAt: string | null
        status: 'live' | 'revoked' | 'expired'
      }[],
      notices: view.notices as unknown as { accountId: string; account: string; tokenId: string; name: string | null; prefix: string; expiresAt: string; expired: boolean }[],
    }
  } catch (cause) {
    refused(cause, url)
  }
}
