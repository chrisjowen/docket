// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from '@sveltejs/kit'

import { call, refused } from '$lib/api'
import { safeNext } from '$platform/next'

import type { PageLoad } from './$types'

/** What `?error=` says, from a GitHub or OIDC sign-in that came back without one. */
const ERRORS: Record<string, string> = {
  unconfigured: 'That sign-in is not set up on this server.',
  expired: 'That sign-in link expired. Start again.',
  cancelled: 'Sign-in was cancelled.',
  github: 'GitHub did not answer. Try again in a moment.',
  provider: 'Your sign-in provider did not answer as expected. Try again in a moment.',
  'not-invited': 'This server is invite-only, and you are not invited to it. Ask someone in an account here to invite you.',
}

/** Sign in (§8.1): the ways in this server offers (`auth.methods`); someone already signed in goes on. */
export const load: PageLoad = async ({ fetch, url, parent }) => {
  const next = safeNext(url.searchParams.get('next'))
  const { user } = await parent()
  if (user) redirect(303, next)
  const code = url.searchParams.get('error')
  try {
    const methods = await call(fetch, 'auth.methods')
    return {
      next,
      githubReady: methods.github,
      oidc: methods.oidc,
      password: methods.password,
      emailSignup: methods.email_signup,
      demoLogin: methods.demo_login,
      signupOpen: methods.signup === 'open',
      limits: methods.limits,
      error: code ? (ERRORS[code] ?? 'Sign-in failed. Try again.') : null,
    }
  } catch (cause) {
    refused(cause, url)
  }
}
