// SPDX-License-Identifier: AGPL-3.0-only
import { loadAsk } from '$lib/ask'

import type { PageLoad } from './$types'

/** The casebook's Ask (`chats.overview`): questions to the dockets the scope chip chooses. */
export const load: PageLoad = ({ fetch, params, url }) => loadAsk(fetch, url, params.acct, null)
