// SPDX-License-Identifier: AGPL-3.0-only
import type { PageLoad } from './$types'

/** A password-reset link (`?token=`): the page asks for the new password, then sends both. */
export const load: PageLoad = ({ url }) => ({ token: url.searchParams.get('token') ?? '' })
