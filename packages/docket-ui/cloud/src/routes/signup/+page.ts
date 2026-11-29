// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from '@sveltejs/kit'

import { call, refused } from '$lib/api'
import { safeNext } from '$platform/next'

import type { PageLoad } from './$types'

/** Signing up with an email and a password (§8.1), where the server offers it; someone already signed in goes on. */
export const load: PageLoad = async ({ fetch, url, parent }) => {
  const next = safeNext(url.searchParams.get('next'))
  const { user } = await parent()
  if (user) redirect(303, next)
  try {
    const methods = await call(fetch, 'auth.methods')
    return { next, emailSignup: methods.email_signup, signupOpen: methods.signup === 'open' }
  } catch (cause) {
    refused(cause, url)
  }
}
