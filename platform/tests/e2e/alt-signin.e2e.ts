// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { unique } from './helpers'

/** Where the suite's server writes each email it sends (tests/e2e/serve.mjs: DOCKET_MAIL=dir:). */
const MAIL_DIR = process.env.E2E_MAIL_DIR || join(tmpdir(), `docket-${process.env.E2E_DB ?? 'docket_e2e'}-mail`)

interface Sent {
  to: string
  subject: string
  text: string
}

const mailbox = (to: string): Sent[] =>
  readdirSync(MAIL_DIR)
    .sort()
    .map((file) => JSON.parse(readFileSync(join(MAIL_DIR, file), 'utf8')) as Sent)
    .filter((mail) => mail.to === to)

/** The link of the last email to `to` whose subject matches, once it has come. */
async function linkIn(to: string, subject: RegExp): Promise<string> {
  let link: string | undefined
  await expect
    .poll(() => {
      const mail = mailbox(to).filter((sent) => subject.test(sent.subject)).at(-1)
      link = mail ? /https?:\/\/\S+\?token=[A-Za-z0-9_-]+/.exec(mail.text)?.[0] : undefined
      return link
    })
    .toBeDefined()
  // The link carries the server's public origin; the browser opens it on the suite's base URL.
  const url = new URL(link as string)
  return `${url.pathname}${url.search}`
}

/** Signed out: the session cookie gone, whichever page a sign-in landed on (the home page, or a first sign-in's quick start). */
async function signOut(page: Page) {
  await page.context().clearCookies()
  await page.goto('/signin')
}

/** Whom the browser is signed in as now, once the sign-in has landed somewhere other than its own screens. */
async function expectSignedInAs(page: Page, name: string): Promise<string> {
  await expect(page).not.toHaveURL(/\/(signin|signup)(\/|\?|$)/)
  let login = ''
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/v1/me')
      if (!response.ok()) return null
      const me = (await response.json()) as { user: { name: string | null; login: string } }
      login = me.user.login
      return me.user.name
    })
    .toBe(name)
  return login
}

async function signInWithPassword(page: Page, login: string, password: string) {
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(login)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in with password' }).click()
}

test.describe('signing in other than with GitHub', () => {
  test('the sign-in screen offers every way in the server has: GitHub, Google, and an email and password', async ({ page }) => {
    await page.goto('/signin')
    await expect(page.getByRole('link', { name: 'Continue with GitHub' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible()
    await expect(page.getByTestId('password-signin')).toBeVisible()
    // The suite's server lists no password users, so the form takes an email alone.
    await expect(page.getByLabel('Email', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Forgot your password?' })).toBeVisible()
    await expect(page.getByTestId('signup-link')).toBeVisible()
  })

  test('signs up with an email, confirms it by the emailed link, signs in with the password, and resets a forgotten one', async ({ page }) => {
    const email = `ada${unique()}@example.com`
    await page.goto('/signin')
    await page.getByTestId('signup-link').click()
    await expect(page).toHaveURL(/\/signup$/)
    await page.getByLabel('Name').fill('Ada Lovelace')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill('analytical engine 1843')
    await page.getByRole('button', { name: 'Sign up' }).click()
    await expect(page.getByTestId('signup-sent')).toContainText(`We sent a link to ${email}`)

    // Not before the email is confirmed.
    await signInWithPassword(page, email, 'analytical engine 1843')
    await expect(page.getByRole('alert')).toContainText('That email and password do not match, or the email is not confirmed yet.')

    // The emailed link confirms the email and signs in; its secret leaves the address bar.
    await page.goto(await linkIn(email, /Confirm your email/))
    expect(await expectSignedInAs(page, 'Ada Lovelace')).toMatch(/\.email$/)
    await signOut(page)

    await signInWithPassword(page, email, 'analytical engine 1843')
    await expectSignedInAs(page, 'Ada Lovelace')
    await signOut(page)

    // Forgot it: a link by email sets a new one, and signs in.
    await page.goto('/signin')
    await page.getByRole('link', { name: 'Forgot your password?' }).click()
    await page.getByLabel('Email').fill(email)
    await page.getByRole('button', { name: 'Email me a link' }).click()
    await expect(page.getByTestId('reset-sent')).toContainText(`If ${email} has an account here`)
    await page.goto(await linkIn(email, /Set a new Docket password/))
    await expect(page).toHaveURL(/\/signin\/reset$/)
    await page.getByLabel('New password', { exact: true }).fill('difference engine 1822')
    await page.getByLabel('New password, again').fill('difference engine 1822')
    await page.getByRole('button', { name: 'Set password and sign in' }).click()
    await expectSignedInAs(page, 'Ada Lovelace')
    await signOut(page)

    await signInWithPassword(page, email, 'analytical engine 1843')
    await expect(page.getByRole('alert')).toContainText('do not match')
    await signInWithPassword(page, email, 'difference engine 1822')
    await expectSignedInAs(page, 'Ada Lovelace')
  })

  test('answers alike for an email that has an account, and for one that has none', async ({ page }) => {
    const known = `known${unique()}@example.com`
    // Through the page, as anyone would: sign up twice, and ask for a reset for an unknown email.
    for (let round = 0; round < 2; round++) {
      await page.goto('/signup')
      await page.getByLabel('Email').fill(known)
      await page.getByLabel('Password').fill('a long enough password')
      await page.getByRole('button', { name: 'Sign up' }).click()
      await expect(page.getByTestId('signup-sent')).toContainText(`We sent a link to ${known}`)
    }
    await page.goto(await linkIn(known, /Confirm your email/))
    await expect(page).not.toHaveURL(/\/signin\/verify/)
    await expect.poll(async () => (await page.request.get('/api/v1/me')).status()).toBe(200)
    await signOut(page)
    await page.goto('/signup')
    await page.getByLabel('Email').fill(known)
    await page.getByLabel('Password').fill('another long password')
    await page.getByRole('button', { name: 'Sign up' }).click()
    await expect(page.getByTestId('signup-sent')).toContainText(`We sent a link to ${known}`)
    await expect.poll(() => mailbox(known).at(-1)?.subject).toBe('You already have a Docket account')

    const unknown = `nobody${unique()}@example.com`
    await page.goto('/signin/forgot')
    await page.getByLabel('Email').fill(unknown)
    await page.getByRole('button', { name: 'Email me a link' }).click()
    await expect(page.getByTestId('reset-sent')).toContainText(`If ${unknown} has an account here`)
    expect(mailbox(unknown)).toEqual([])
  })

  test('a used or broken link says so, and signs nobody in', async ({ page }) => {
    await page.goto('/signin/verify?token=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    await expect(page.getByTestId('verify-problem')).toContainText('That link has expired or was already used.')
    await page.goto('/signin/reset?token=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    await page.getByLabel('New password', { exact: true }).fill('a long enough password')
    await page.getByLabel('New password, again').fill('a long enough password')
    await page.getByRole('button', { name: 'Set password and sign in' }).click()
    await expect(page.getByRole('alert')).toContainText('That link has expired or was already used. Ask for a new one.')
  })

  test('signs in with Google, through the fake issuer standing in for accounts.google.com', async ({ page }) => {
    const email = `grace${unique()}@example.com`
    await page.goto('/signin')
    await page.getByRole('link', { name: 'Continue with Google' }).click()
    await expect(page.getByRole('heading', { name: 'Fake Google' })).toBeVisible()
    await page.getByLabel('Email', { exact: true }).fill(email)
    await page.getByLabel('Name').fill('Grace Hopper')
    await page.getByRole('button', { name: 'Continue' }).click()
    const login = await expectSignedInAs(page, 'Grace Hopper')
    expect(login).toMatch(/\.google$/)
    await signOut(page)

    // The same Google account again is the same person; an email sign-up with the same address is another, never joined.
    await page.getByRole('link', { name: 'Continue with Google' }).click()
    await page.getByLabel('Email', { exact: true }).fill(email)
    await page.getByLabel('Name').fill('Grace B. Hopper')
    await page.getByRole('button', { name: 'Continue' }).click()
    // The same person, her name following the provider, as it does at every sign-in.
    expect(await expectSignedInAs(page, 'Grace B. Hopper')).toBe(login)
  })
})
