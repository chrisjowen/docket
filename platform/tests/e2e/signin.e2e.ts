// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test, type Page } from '@playwright/test'

import { csrfOf, signIn, unique } from './helpers'

/**
 * Home, once signed in. Someone with no account yet (alice, when this file runs alone) is first taken through the
 * quick start, which makes their own Docket; Home is theirs after that.
 */
async function home(page: Page) {
  // Wait for what renders, not the URL: `/` shows briefly before its load sends a first-timer on to the quick start.
  const welcome = page.getByRole('heading', { name: /Welcome/ })
  const assistant = page.getByRole('heading', { name: /Which assistant do you/ })
  await expect(welcome.or(assistant)).toBeVisible({ timeout: 15_000 })
  if (await assistant.isVisible()) await page.goto('/')
}

test.describe('sign-in', () => {
  test('anyone may sign up while sign-up is open: a login on no list signs in, and may create an account', async ({ page }) => {
    await page.goto('/signin')
    await expect(page.getByTestId('signup-open')).toContainText('Anyone can sign up and create an account.')
    await signIn(page, `mallory${unique()}`)
    // Signed in for the first time: the quick start makes their own Docket and asks which assistant they use. A team
    // account is still theirs to make, and they see what an account gets (the suite's server is on the full tier).
    await expect(page).toHaveURL(/\/quickstart\/assistant$/, { timeout: 15_000 })
    await page.getByRole('link', { name: 'Set up a team' }).click()
    await expect(page.getByTestId('free-limits')).toContainText('What your account includes')
    await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible()
    // The retired waitlist is not served.
    expect((await page.request.get('/api/v1/auth/waitlist')).status()).toBe(404)
  })

  test('an allowlisted login signs in, and signs out', async ({ page }) => {
    await signIn(page, 'alice', { name: 'Alice Archer' })
    await home(page)
    await expect(page.getByRole('heading', { name: 'Welcome, Alice Archer' })).toBeVisible()
    const cookies = await page.context().cookies()
    const session = cookies.find((cookie) => cookie.name === 'docket_session')
    expect(session?.httpOnly).toBe(true)
    expect(session?.sameSite).toBe('Lax')

    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/signin$/)
    await page.goto('/')
    await expect(page).toHaveURL(/\/signin$/)
  })

  test('a signed-out visitor is sent to sign in and back', async ({ page }) => {
    await page.goto('/a/anything/members')
    await expect(page).toHaveURL(/\/signin\?next=%2Fa%2Fanything%2Fmembers$/)
  })

  test('a mutation without the CSRF token is refused', async ({ page }) => {
    await signIn(page, 'alice')
    await home(page)
    await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible()
    // The web UI makes the account through the API, which wants the session's CSRF token on every change.
    const refused = await page.request.post('/api/v1/accounts', { data: { name: 'No Token', slug: `no-token-${unique()}` } })
    expect(refused.status()).toBe(403)
    expect(await refused.json()).toMatchObject({ error: 'csrf' })

    const wrong = await page.request.post('/signout', {
      form: { csrf: 'not-the-token' },
      headers: { origin: new URL(page.url()).origin },
      maxRedirects: 0,
    })
    expect(wrong.status()).toBe(403)

    const right = await page.request.post('/signout', {
      form: { csrf: await csrfOf(page) },
      headers: { origin: new URL(page.url()).origin },
      maxRedirects: 0,
    })
    expect(right.status()).toBe(303)
  })
})
