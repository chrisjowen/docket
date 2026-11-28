// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import type { CatalogueCard } from '$platform/ontology/catalogue'

import type { PageLoad } from './$types'

/** A template as the page reads it: its catalogue entry and where it was saved from. */
interface Template extends CatalogueCard {
  templateId: string
  from: string | null
  fromId: string | null
  updatedBy: string
  updatedAt: string
}

/** The account's templates (`templates.overview`), for whoever may change its settings. */
export const load: PageLoad = async ({ fetch, params, url }) => {
  try {
    const view = await call(fetch, 'templates.overview', { params: { acct: params.acct } })
    return {
      ...view,
      templates: view.templates as unknown as Template[],
      builtIn: view.builtIn as unknown as CatalogueCard[],
    }
  } catch (cause) {
    refused(cause, url)
  }
}
