// SPDX-License-Identifier: AGPL-3.0-only
import { loadAsk } from '$lib/ask'

import type { PageLoad } from './$types'

/** A docket's Chat tab (`chats.overview` with the docket): questions to this docket alone, and the chats that asked it alone. */
export const load: PageLoad = ({ fetch, params, url }) => loadAsk(fetch, url, params.acct, params.docket)
