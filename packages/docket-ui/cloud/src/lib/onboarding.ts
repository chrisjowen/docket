// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A draft described during signing up (step 4) goes on to step 5 once it is made: New docket marks it so, as the
 * server's New docket did, with a cookie for the draft's own page.
 */
export const ONBOARDING_DRAFT_COOKIE = 'docket_onboarding_draft'

export const onboardingDraft = (id: string) =>
  typeof document !== 'undefined' && document.cookie.split(/;\s*/).some((pair) => pair === `${ONBOARDING_DRAFT_COOKIE}=${id}`)
