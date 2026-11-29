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

  it('clears every email sign-in’s password, chosen by whoever filled in the form, and revokes what those people were signed in with', async () => {
    await db.admin.query(down0026)
    await db.admin.query("INSERT INTO platform.users (id, kind, login) VALUES ('u-victim', 'human', 'victim.email'), ('u-other', 'human', 'other.pass')")
    await db.admin.query("INSERT INTO platform.orgs (id, slug, name, created_by) VALUES ('o-mig', 'o-mig', 'Acme', 'u-victim')")
    await db.admin.query("INSERT INTO platform.users (id, kind, login, service_org_id) VALUES ('o-mig-bot', 'service', 'o-mig-bot', 'o-mig')")
    await db.admin.query(
      "INSERT INTO platform.email_signins (id, email, hash, user_id, verified_at) VALUES ('es-victim', 'victim@example.com', 'scrypt$attacker', 'u-victim', now())",
    )
    await db.admin.query(
      `INSERT INTO platform.sessions (id_hash, user_id, expires_at) VALUES ($1, 'u-victim', now() + interval '1 day'), ($2, 'u-other', now() + interval '1 day')`,
      [hex('1'), hex('2')],
    )
    const token = (id: string, owner: string, by: string, hash: string) =>
      db.admin.query(
        `INSERT INTO platform.api_tokens (id, token_hash, prefix, org_id, dockets, read_only, owner_id, created_by, expires_at)
         VALUES ($1, $2, 'dkt_x', 'o-mig', ARRAY['ws'], true, $3, $4, now() + interval '1 day')`,
        [id, hash, owner, by],
      )
    await token('tok_ownedvictim1', 'u-victim', 'u-victim', hex('3'))
    await token('tok_madebyvicti1', 'o-mig-bot', 'u-victim', hex('4'))
    await token('tok_otherperson1', 'u-other', 'u-other', hex('5'))
    for (const [grant, user] of [['g-victim', 'u-victim'], ['g-other', 'u-other']]) {
      await db.admin.query("INSERT INTO platform.oauth_connections (grant_id, org_id, user_id, client_id, name) VALUES ($1, 'o-mig', $2, 'client', 'Claude Code')", [grant, user])
      await db.admin.query("INSERT INTO platform.oauth_store (model, id_hash, payload, grant_id, account_id) VALUES ('Grant', $1, '{}', $1, $2), ('Session', $1 || 's', '{}', NULL, $2)", [grant, user])
    }

    await up()
    expect((await db.admin.query('SELECT hash FROM platform.email_signins WHERE id = $1', ['es-victim'])).rows).toEqual([{ hash: null }])
    const sessions = await db.admin.query('SELECT user_id, revoked_at IS NOT NULL AS revoked FROM platform.sessions WHERE user_id IN ($1, $2) ORDER BY user_id', ['u-other', 'u-victim'])
    expect(sessions.rows).toEqual([
      { user_id: 'u-other', revoked: false },
      { user_id: 'u-victim', revoked: true },
    ])
    const apiTokens = await db.admin.query("SELECT id, revoked_at IS NOT NULL AS revoked FROM platform.api_tokens WHERE org_id = 'o-mig' ORDER BY id")
    expect(apiTokens.rows).toEqual([
      { id: 'tok_madebyvicti1', revoked: true },
      { id: 'tok_otherperson1', revoked: false },
      { id: 'tok_ownedvictim1', revoked: true },
    ])
    const store = await db.admin.query("SELECT DISTINCT account_id FROM platform.oauth_store WHERE account_id IN ('u-victim', 'u-other')")
    expect(store.rows).toEqual([{ account_id: 'u-other' }])
    const connections = await db.admin.query("SELECT grant_id FROM platform.oauth_connections WHERE org_id = 'o-mig'")
    expect(connections.rows).toEqual([{ grant_id: 'g-other' }])
    // A password set afterwards must still be a scrypt hash.
    await expect(db.admin.query("UPDATE platform.email_signins SET hash = 'plain' WHERE id = 'es-victim'")).rejects.toThrow(/check constraint/)
  })

  it('reverts, dropping the sign-up links that have no password hash, and leaving a cleared password one nothing matches', async () => {
    await db.admin.query(down0026)
    expect(await tokens()).toEqual([[hex('c'), 'reset']])
    expect((await db.admin.query('SELECT hash FROM platform.email_signins WHERE id = $1', ['es-victim'])).rows).toEqual([{ hash: 'scrypt$cleared' }])
    await up()
  })
})
