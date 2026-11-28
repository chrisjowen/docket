// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'

import { onboardingDraft } from '$lib/onboarding'
import type { PageLoad } from './$types'

/**
 * A new docket's drafted ontology to review (`docket-drafts.get`), in the schema editor before the docket exists:
 * its author's alone, while they may still add dockets to its space.
 */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const view = await call(fetch, 'docket-drafts.get', { params: { acct: params.acct, id: params.id } })
    return { ...view, onboarding: onboardingDraft(params.id) }
  } catch (cause) {
    refused(cause, url)
  }
}
