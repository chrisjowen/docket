// SPDX-License-Identifier: AGPL-3.0-only
import { call, refused } from '$lib/api'
import { safeNext } from '$platform/next'

import type { PageLoad } from './$types'

/** Asking for a link that sets a new password, where the server offers email sign-in. */
export const load: PageLoad = async ({ fetch, url }) => {
  const next = safeNext(url.searchParams.get('next'))
  try {
    const methods = await call(fetch, 'auth.methods')
    return { next, emailSignup: methods.email_signup }
  } catch (cause) {
    refused(cause, url)
  }
}
