// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from '@sveltejs/kit'

import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

/** Way 1, step 1: sign in, with the ways this server offers (`auth.methods`). Someone signed in goes on to their Docket. */
export const load: PageLoad = async ({ fetch, url, parent }) => {
  const { user } = await parent()
  if (user) redirect(303, '/quickstart/making')
  try {
    const methods = await call(fetch, 'auth.methods')
    return { github: methods.github, oidc: methods.oidc, password: methods.password, demoLogin: methods.demo_login, signupOpen: methods.signup === 'open' }
  } catch (cause) {
    refused(cause, url)
  }
}
