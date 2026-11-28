// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from '@sveltejs/kit'

import type { PageLoad } from './$types'

/** Setting up an account (tenancy v2 §6) goes on from its spaces, step 3. */
export const load: PageLoad = ({ params, url }) => {
  redirect(307, `/a/${encodeURIComponent(params.acct)}/start/space${url.search}`)
}
