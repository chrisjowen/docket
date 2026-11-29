// SPDX-License-Identifier: AGPL-3.0-only
import type { PageLoad } from './$types'

/** A sign-up's emailed link (`?token=`): the page confirms it once drawn, never on a prefetch. */
export const load: PageLoad = ({ url }) => ({ token: url.searchParams.get('token') ?? '' })
