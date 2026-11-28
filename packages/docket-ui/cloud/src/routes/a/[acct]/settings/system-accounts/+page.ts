// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** Settings › System accounts (`system-accounts.overview`), for whoever manages system accounts or access somewhere. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const view = await call(fetch, 'system-accounts.overview', { params: { acct: params.acct } })
    return {
      roles: view.roles as unknown as { id: string; name: string; description: string | null; caps: string[]; builtin: boolean; grants: number }[],
      places: view.places,
      accounts: view.accounts as unknown as {
        id: string
        name: string
        description: string | null
        access: string
        managed: boolean
        createdAt: string | null
        createdBy: string | null
        liveTokens: number
        lastUsedAt: string | null
        nextExpiry: string | null
      }[],
      notices: view.notices as unknown as { accountId: string; account: string; tokenId: string; name: string | null; prefix: string; expiresAt: string; expired: boolean }[],
    }
  } catch (cause) {
    refused(cause, url)
  }
}
