// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import down0026 from '../migrations/platform/0026_email_signup_without_password.down.sql?raw'
import { ident } from './db.js'
import { PLATFORM_MIGRATIONS } from './migrations.js'
import { TEST_PG_URL, createTestDatabase, type TestDatabase } from './testing.js'

const WITHOUT_PASSWORD = PLATFORM_MIGRATIONS.find((migration) => migration.name === '0026_email_signup_without_password')
const hex = (c: string) => c.repeat(64)

describe.skipIf(!TEST_PG_URL)('email sign-up links without a password (platform 0026)', () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase()
  })
  afterAll(() => db?.drop())

  const up = () => db.admin.query((WITHOUT_PASSWORD?.sql ?? 'SELECT missing_migration').replaceAll('{{app_role}}', ident(db.appRole)))
  const tokens = async () =>
    (await db.admin.query<{ hash: string; purpose: string }>('SELECT hash, purpose FROM platform.email_tokens ORDER BY hash')).rows.map((row) => [row.hash, row.purpose])

  it('drops every pending sign-up link, each carrying whoever filled in the form’s password, and keeps reset links', async () => {
    await db.admin.query(down0026)
    const later = "now() + interval '1 day'"
    // Links as a build before 0026 made them: a pending sign-up with the password and name its sender chose, a used
    // one, and a pending reset.
    await db.admin.query(
      `INSERT INTO platform.email_tokens (hash, purpose, email, password_hash, name, expires_at, used_at) VALUES
         ($1, 'verify', 'victim@example.com', 'scrypt$attacker', 'Mallory', ${later}, NULL),
         ($2, 'verify', 'used@example.com', 'scrypt$used', NULL, ${later}, now()),
         ($3, 'reset', 'owner@example.com', NULL, NULL, ${later}, NULL)`,
      [hex('a'), hex('b'), hex('c')],
    )

    await up()
    expect(await tokens()).toEqual([
      [hex('b'), 'verify'],
      [hex('c'), 'reset'],
    ])
    const columns = await db.admin.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'platform' AND table_name = 'email_tokens'")
    expect(columns.rows.map((row) => row.column_name)).not.toEqual(expect.arrayContaining(['password_hash']))
    expect(columns.rows.map((row) => row.column_name)).not.toEqual(expect.arrayContaining(['name']))
    // A sign-up link is made without a password now.
    await db.admin.query(`INSERT INTO platform.email_tokens (hash, purpose, email, expires_at) VALUES ($1, 'verify', 'new@example.com', ${later})`, [hex('d')])
  })

  it('reverts, dropping the sign-up links that have no password hash', async () => {
    await db.admin.query(down0026)
    expect(await tokens()).toEqual([[hex('c'), 'reset']])
    await up()
  })
})
