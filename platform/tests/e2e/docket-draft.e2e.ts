// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test'
import pg from 'pg'

import { createOrg, signIn, unique } from './helpers'

/**
 * A new docket's drafted ontology, reviewed in the schema editor before the
 * docket exists, as "Describe your domain" leaves it - drafting itself needs
 * an AI service, so the draft is seeded where it would have been kept. The
 * web UI reads, discards and makes it over `/api/v1`.
 */

const ONTOLOGY = `version: 1
resourceTypes:
  pet:
    description: An animal in our care.
  owner:
    description: Who a pet belongs to.
relationships:
  owned_by:
    from: [pet]
    to: [owner]
`

/** A draft as New docket's "Describe your domain" keeps it, for alice in the account `slug`'s General. */
async function seedDraft(slug: string, name: string): Promise<string> {
  const url = new URL(process.env.DOCKET_TEST_PG_URL ?? '')
  url.pathname = `/${process.env.E2E_DB ?? 'docket_e2e'}`
  const client = new pg.Client({ connectionString: url.toString() })
  await client.connect()
  try {
    const org = (await client.query<{ id: string }>('SELECT id FROM platform.orgs WHERE slug = $1', [slug])).rows[0]?.id ?? ''
    if (!/^[a-z0-9]{1,40}$/.test(org)) throw new Error('no such account')
    const alice = (await client.query<{ id: string }>("SELECT id FROM platform.users WHERE login = 'alice'")).rows[0]?.id
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO "org_${org}".docket_drafts (name, slug, yaml, source, message, author, space_id, access)
       VALUES ($1, $2, $3, 'ai:template:blank', 'Drafted by AI from Blank', $4, 'general', '[]') RETURNING id`,
      [name, name.toLowerCase(), ONTOLOGY, `user:${alice}`],
    )
    return rows[0]?.id ?? ''
  } finally {
    await client.end()
  }
}

test('a drafted docket is reviewed, then made with its ontology as v1; another is discarded', async ({ page }) => {
  await signIn(page, 'alice')
  const slug = await createOrg(page, `Drafts ${unique()}`)
  const vets = await seedDraft(slug, 'Vets')
  const spare = await seedDraft(slug, 'Spare')

  await page.goto(`/a/${slug}/dockets/new/draft/${vets}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Review Vets')
  await expect(page.getByTestId('draft-status')).toContainText('AI drafted this ontology from Blank')
  await expect(page.getByTestId('classification')).toBeVisible()
  await page.getByRole('button', { name: 'Create docket' }).click()
  await expect(page).toHaveURL(new RegExp(`/a/${slug}/d/vets/ontology$`))
  await expect(page.getByTestId('ontology-status')).toContainText('v1 is published')
  // The draft is gone once its docket is made.
  await page.goto(`/a/${slug}/dockets/new/draft/${vets}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Not found' })).toBeVisible()

  await page.goto(`/a/${slug}/dockets/new/draft/${spare}`)
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(page).toHaveURL(new RegExp(`/a/${slug}/s/general/new$`))
  expect((await page.request.get(`/api/v1/accounts/${slug}/docket-drafts/${spare}`)).status()).toBe(404)
})

test('the draft review fits a phone', async ({ page }) => {
  await signIn(page, 'alice')
  const slug = await createOrg(page, `Drafts phone ${unique()}`)
  const draft = await seedDraft(slug, 'Phone')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/a/${slug}/dockets/new/draft/${draft}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Review Phone')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})
