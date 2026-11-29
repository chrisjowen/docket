// SPDX-License-Identifier: AGPL-3.0-only
import type { PageLoad } from './$types'

/** A sign-up's emailed link (`?token=`): the page asks for a password, and sends the token only with it. */
export const load: PageLoad = ({ url }) => ({ token: url.searchParams.get('token') ?? '' })
