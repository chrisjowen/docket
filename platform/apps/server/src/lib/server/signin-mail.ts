// SPDX-License-Identifier: AGPL-3.0-only
import type { Mail } from './mail'

/**
 * The emails self-service email sign-in sends (§8.1): confirming a sign-up,
 * telling the owner of an email that already has an account, and resetting
 * a password. Each link opens a page of the web UI, which posts its token to
 * the API; the token is never in an API URL.
 */

const link = (origin: string, path: string, token?: string) => {
  const url = new URL(path, origin)
  if (token) url.searchParams.set('token', token)
  return url.toString()
}

/** The link that confirms a new sign-up's email: its page asks for a password, and makes the account with it. */
export function verifyEmail(input: { origin: string; to: string; token: string }): Mail {
  return {
    kind: 'signin',
    to: input.to,
    subject: 'Confirm your email for Docket',
    text: [
      'Someone, hopefully you, signed up for Docket with this email address.',
      '',
      'Confirm it, and choose your password, by opening this link:',
      '',
      link(input.origin, '/signin/verify', input.token),
      '',
      'The link works once, for the next 24 hours.',
      '',
      'If you did not sign up, ignore this email: no account is made unless a password is chosen at that link.',
    ].join('\n'),
  }
}

/** Sent instead of a link when an email that already has an account is signed up again. */
export function signupEmail(input: { origin: string; to: string }): Mail {
  return {
    kind: 'signin',
    to: input.to,
    subject: 'You already have a Docket account',
    text: [
      'Someone, hopefully you, tried to sign up for Docket with this email address, which already has an account.',
      '',
      `Sign in at ${link(input.origin, '/signin')}`,
      `Forgot your password? Set a new one at ${link(input.origin, '/signin/forgot')}`,
      '',
      'If this was not you, ignore this email: nothing has changed.',
    ].join('\n'),
  }
}

/** The link that sets a new password. */
export function resetEmail(input: { origin: string; to: string; token: string }): Mail {
  return {
    kind: 'signin',
    to: input.to,
    subject: 'Set a new Docket password',
    text: [
      'Someone, hopefully you, asked to set a new password for the Docket account of this email address.',
      '',
      'Choose a new password at this link:',
      '',
      link(input.origin, '/signin/reset', input.token),
      '',
      'The link works once, for the next 1 hour. Setting a new password signs you out everywhere else, and revokes your API tokens, the service account tokens you created (issue those again afterwards) and the apps you connected to Docket.',
      '',
      'If you did not ask, ignore this email: your password stays as it is.',
    ].join('\n'),
  }
}
