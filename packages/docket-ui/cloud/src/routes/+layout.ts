// SPDX-License-Identifier: AGPL-3.0-only
import { installActions } from '$lib/actions'
import { ApiError, call, checkCompatible, refused, useCsrf } from '$lib/api'
import { sessionOf } from '$lib/views'
import { THEME_COOKIE, themeOf, type Theme } from '$platform/theme'

import type { LayoutLoad } from './$types'

// A single-page app: every page draws in the browser from the API.
export const ssr = false
export const prerender = false

/** The screens drawn signed out: signing in (and confirming an email, and resetting a password), signing up with an email, an invite's link, and the quick start's public pages. */
const SIGNED_OUT = new Set(['/signin', '/signup', '/quickstart', '/quickstart/signin', '/quickstart/agent'])
const signedOut = (path: string) => SIGNED_OUT.has(path) || path.startsWith('/signin/') || path.startsWith('/invite/') || path.startsWith('/quickstart/agent/')

const cookieTheme = (): Theme => themeOf(document.cookie.match(new RegExp(`(?:^|;\\s*)${THEME_COOKIE}=([^;]*)`))?.[1])

/** The signed-in user and their accounts (`me.get`), as the server's root layout gives its pages. */
export const load: LayoutLoad = async ({ fetch, url }) => {
  // The pages' forms post to actions this app answers itself, through the API.
  installActions()
  const theme = cookieTheme()
  document.documentElement.dataset.theme = theme
  try {
    const me = await call(fetch, 'me.get')
    checkCompatible()
    useCsrf(me.csrf)
    return { ...sessionOf(me), theme }
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401 && signedOut(url.pathname)) return { user: null, orgs: [], csrf: null, theme }
    refused(cause, url)
  }
}
