// SPDX-License-Identifier: AGPL-3.0-only
import { quickstartStep } from '$lib/quickstart/load'

import type { PageLoad } from './$types'

export const load: PageLoad = async ({ fetch, url, parent }) => quickstartStep(fetch, url, (await parent()).user)
