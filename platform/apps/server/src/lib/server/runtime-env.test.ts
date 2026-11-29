// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, describe, expect, it } from 'vitest'

import { mailerFrom } from './mail'

type SecretRef = { file: string } | { env: string }
type PlatformEnv = (config: unknown, options: { env: Record<string, string>; origin: string }) => Promise<Record<string, string>>

// runtime.js is what `docket serve` runs: it turns the checked docket-server.yaml into the environment the app reads.
const runtime = fileURLToPath(new URL('../../../runtime.js', import.meta.url))
const { platformEnv } = (await import(/* @vite-ignore */ runtime)) as { platformEnv: PlatformEnv }

const dir = mkdtempSync(join(tmpdir(), 'docket-runtime-env-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const env = { PG_URL: 'postgres://docket_app:app-pw@db.example:5432/docket', PG_ADMIN_URL: 'postgres://docket_admin:admin-pw@db.example:5432/docket', SMTP_PW: 'smtp-secret' }

function config(mail: { smtp: string; from: string; user: string | null; password: SecretRef | null } | null) {
  return {
    environment: 'production',
    stores: {
      records: { url: { env: 'PG_URL' }, migrationUrl: { env: 'PG_ADMIN_URL' }, tls: true, tlsCa: null, encryptionKey: { file: join(dir, 'kek'), id: 'platform-v1' } },
      graph: null,
      search: null,
      embedder: null,
      reranker: null,
      cognee: null,
    },
    ai: { providers: {}, primary: null, models: null },
    auth: { github: null, google: null, oidc: {}, password: { users: [], selfService: true }, local: null, access: { signup: 'open', allow: [], admins: [] } },
    mail,
    integrations: { githubApp: null },
    limits: { accounts: null },
    proxy: { addressHeader: null, xffDepth: null },
  }
}

describe("docket-server.yaml's mail section", () => {
  it('becomes the DOCKET_MAIL and SMTP variables the server reads, its password from a secret', async () => {
    const out = await platformEnv(config({ smtp: 'smtp://smtp.example.com:587', from: 'Docket <docket@example.com>', user: 'docket', password: { env: 'SMTP_PW' } }), { env, origin: 'https://docket.example' })
    expect(out).toMatchObject({
      DOCKET_MAIL: 'smtp://smtp.example.com:587',
      DOCKET_MAIL_FROM: 'Docket <docket@example.com>',
      DOCKET_SMTP_USER: 'docket',
      DOCKET_SMTP_PASSWORD: 'smtp-secret',
      DOCKET_SMTP_PASSWORD_FILE: '',
    })
    const mailer = mailerFrom(out.DOCKET_MAIL, { production: true, smtp: { from: out.DOCKET_MAIL_FROM, user: out.DOCKET_SMTP_USER, password: out.DOCKET_SMTP_PASSWORD } })
    expect({ kind: mailer.kind, delivers: mailer.delivers }).toEqual({ kind: 'smtp', delivers: true })
  })

  it('passes a password file by its path, and a server without a user or password as such', async () => {
    writeFileSync(join(dir, 'smtp-password'), 'from-a-file\n')
    expect(await platformEnv(config({ smtp: 'smtps://mail.example.com', from: 'docket@example.com', user: 'docket', password: { file: join(dir, 'smtp-password') } }), { env, origin: 'https://docket.example' })).toMatchObject({
      DOCKET_MAIL: 'smtps://mail.example.com',
      DOCKET_SMTP_PASSWORD: '',
      DOCKET_SMTP_PASSWORD_FILE: join(dir, 'smtp-password'),
    })
    expect(await platformEnv(config({ smtp: 'smtp://localhost:2525', from: 'docket@example.com', user: null, password: null }), { env, origin: 'https://docket.example' })).toMatchObject({
      DOCKET_MAIL: 'smtp://localhost:2525',
      DOCKET_SMTP_USER: '',
      DOCKET_SMTP_PASSWORD: '',
      DOCKET_SMTP_PASSWORD_FILE: '',
    })
  })

  it('leaves the mail variables to the environment when the file has no mail section', async () => {
    const out = await platformEnv(config(null), { env, origin: 'https://docket.example' })
    for (const name of ['DOCKET_MAIL', 'DOCKET_MAIL_FROM', 'DOCKET_SMTP_USER', 'DOCKET_SMTP_PASSWORD', 'DOCKET_SMTP_PASSWORD_FILE']) expect(out).not.toHaveProperty(name)
  })
})
