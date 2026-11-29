// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test'

import { csrfOf, signIn, unique } from './helpers'

test.describe('sign-in', () => {
  test('anyone may sign up while sign-up is open: a login on no list signs in, and may create an account', async ({ page }) => {
    await page.goto('/signin')
    await expect(page.getByTestId('signup-open')).toContainText('Anyone can sign up and create an account.')
    await signIn(page, `mallory${unique()}`)
    // Signed in, in no account yet: they may make one, and see what an account gets (the suite's server is on the full tier).
    await expect(page.getByTestId('start-signup')).toBeVisible()
    await page.getByRole('link', { name: 'Create your account' }).click()
    await expect(page.getByTestId('free-limits')).toContainText('What your account includes')
    await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible()
    // The retired waitlist is not served.
    expect((await page.request.get('/api/v1/auth/waitlist')).status()).toBe(404)
  })

  test('an allowlisted login signs in, and signs out', async ({ page }) => {
    await signIn(page, 'alice', { name: 'Alice Archer' })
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
