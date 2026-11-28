// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test'

import { createOrg, signIn, unique } from './helpers'

/**
 * The account's and a space's Settings (tenancy v2 §5), drawn by the web UI
 * and saved through `/api/v1`: an owner sets the account's monthly AI cap
 * and models; a space takes a slice of that cap and pays with a key of its
 * own, of which only the last four characters are ever shown again.
 */

test("an owner sets the account's cap; a space takes a slice and its own key, shown only by its last four characters", async ({ page }) => {
  await signIn(page, 'alice')
  const slug = await createOrg(page, `Settings ${unique()}`)

  await page.goto(`/a/${slug}/settings`)
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await page.getByLabel(/^Monthly cap/).fill('12')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('Saved: $12.00 a month.')
  await page.reload()
  await expect(page.getByLabel(/^Monthly cap/)).toHaveValue('12')
  await expect(page.getByTestId('ai-overrides')).toContainText('Every space and docket runs on these settings.')

  // General's slice of the cap.
  await page.goto(`/a/${slug}/s/general/settings`)
  await page.getByLabel(/^Slice for General/).fill('5')
  await page.getByRole('button', { name: 'Save models and budget' }).click()
  await expect(page.getByRole('status')).toHaveText("Saved General's models and its $5.00 monthly slice.")

  // Its own key: sealed, only its last four characters shown again.
  const key = page.getByTestId('space-key')
  await key.getByLabel('Provider').selectOption({ label: 'OpenRouter' })
  await key.getByLabel('Key', { exact: true }).fill('sk-or-v1-e2e-very-secret-ABCD')
  await key.getByRole('button', { name: 'Use this key' }).click()
  await expect(page.getByRole('status')).toHaveText('General now pays for AI with its own OpenRouter key (…ABCD).')
  await expect(key).toContainText('OpenRouter key …ABCD')
  await expect(page.locator('body')).not.toContainText('very-secret')

  // The account's page lists the space that chose for itself.
  await page.goto(`/a/${slug}/settings`)
  await expect(page.getByTestId('ai-overrides')).toContainText('General')
  await expect(page.getByTestId('ai-overrides')).toContainText('OpenRouter key …ABCD · $5.00 a month')

  await page.goto(`/a/${slug}/s/general/settings`)
  await key.getByRole('button', { name: /^Go back to .*'s key$/ }).click()
  await expect(page.getByRole('status')).toContainText("General pays for AI on")
  await expect(key.getByRole('button', { name: 'Use this key' })).toBeVisible()
})

test('both settings pages fit a phone', async ({ page }) => {
  await signIn(page, 'alice')
  const slug = await createOrg(page, `Settings phone ${unique()}`)
  await page.setViewportSize({ width: 390, height: 844 })
  for (const path of [`/a/${slug}/settings`, `/a/${slug}/s/general/settings`]) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow, path).toBeLessThanOrEqual(0)
  }
})
