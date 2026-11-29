import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { stringify } from 'yaml'

import { ServeConfigError, loadServeConfig } from './config.js'
import { loadPlatformConfig, readServerConfigFile } from './platform-config.js'

let dir: string
let file: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docket-platform-config-'))
  file = join(dir, 'docket-server.yaml')
  await writeFile(join(dir, 'kek'), 'a'.repeat(44))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** The smallest multi-tenant config: one Postgres, local sign-in, no worker. */
const minimal = (): Record<string, unknown> => ({
  version: 1,
  mode: 'multi-tenant',
  worker: { mode: 'off' },
  sources: {
    pg: {
      type: 'postgres',
      url: { env: 'PG_URL' },
      migrationUrl: { env: 'PG_ADMIN_URL' },
      tls: false,
      encryptionKey: { file: './kek' }
    }
  },
  auth: { local: { login: 'alice' } }
})

const env = { PG_URL: 'postgres://app:pw@db/docket', PG_ADMIN_URL: 'postgres://owner:pw@db/docket' }

const load = async (config: Record<string, unknown>, options: Parameters<typeof loadPlatformConfig>[0] = {}) => {
  await writeFile(file, stringify(config))
  return loadPlatformConfig({ file, cwd: dir, env, command: 'open', ...options })
}

const refuses = async (config: Record<string, unknown>, message: RegExp, options: Parameters<typeof loadPlatformConfig>[0] = {}) => {
  const error = await load(config, options).then(
    () => null,
    (cause: unknown) => cause
  )
  expect(error).toBeInstanceOf(ServeConfigError)
  expect((error as Error).message).toMatch(message)
}

describe('the multi-tenant docket-server.yaml', () => {
  it('reads the smallest config: one Postgres, local sign-in, the API alone, on this machine', async () => {
    const config = await load(minimal())
    expect(config).toMatchObject({
      version: 1,
      mode: 'multi-tenant',
      listen: { host: '127.0.0.1', port: 4390 },
      publicUrl: null,
      environment: 'development',
      ui: true,
      worker: { mode: 'off' },
      stores: {
        records: { type: 'postgres', provisioning: 'external', url: { env: 'PG_URL' }, tls: false, encryptionKey: { file: join(dir, 'kek'), id: 'platform-v1', create: false } },
        graph: null,
        search: null
      },
      ai: { providers: {}, primary: null, models: null },
      auth: { github: null, oidc: {}, password: null, local: { login: 'alice' }, access: { allow: ['alice'], admins: ['alice'] } },
      mail: null,
      integrations: { githubApp: null }
    })
  })

  it('reads a full install: stores by role, GitHub sign-in and app, a model provider, and the worker inline', async () => {
    for (const name of ['gh-secret', 'app.pem', 'hook', 'qdrant-key', 'neo4j-pw']) await writeFile(join(dir, name), 'x')
    const config = await load({
      ...minimal(),
      listen: { host: '0.0.0.0', port: 8080 },
      publicUrl: 'https://docket.example.com/',
      environment: 'production',
      worker: { mode: 'inline' },
      sources: {
        pg: { type: 'postgres', url: { env: 'PG_URL' }, migrationUrl: { env: 'PG_ADMIN_URL' }, encryptionKey: { file: './kek' } },
        graph: { type: 'neo4j', provisioning: 'managed', driver: 'kubernetes', kubernetes: { namespace: 'docket', storageClass: 'fast' } },
        vectors: { type: 'qdrant', provisioning: 'bundled', url: 'http://qdrant:6333', apiKey: { file: './qdrant-key' } },
        embed: { type: 'embedder', url: 'http://ollama:11434', model: 'nomic-embed-text', dimensions: 768 }
      },
      ai: { providers: { primary: { kind: 'openrouter', apiKey: { env: 'PG_URL' } } } },
      auth: { github: { clientId: 'Iv1.example', clientSecret: { file: './gh-secret' } }, access: { allow: ['@Alice', 'bob'], admins: ['alice'] } },
      integrations: { github: { app: { id: 42, slug: 'docket-example', privateKey: { file: './app.pem' }, webhookSecret: { file: './hook' } } } }
    })
    expect(config.publicUrl).toBe('https://docket.example.com')
    expect(config.stores.graph).toMatchObject({ provisioning: 'managed', isolation: 'per-account', kubernetes: { namespace: 'docket', storageClass: 'fast', image: null } })
    expect(config.stores.search).toMatchObject({ provisioning: 'bundled', url: 'http://qdrant:6333' })
    expect(config.stores.embedder).toMatchObject({ provider: 'ollama', dimensions: 768 })
    expect(config.ai.primary).toEqual({ kind: 'openrouter', apiKey: { env: 'PG_URL' }, provisioningKey: null })
    expect(config.auth.access).toEqual({ signup: 'invite-only', allow: ['alice', 'bob'], admins: ['alice'] })
    expect(config.integrations.githubApp).toMatchObject({ id: '42', slug: 'docket-example', privateKey: { file: join(dir, 'app.pem') } })
  })

  it('needs an explicit StorageClass for a managed graph in production, but not for evaluation', async () => {
    await writeFile(join(dir, 'gh-secret'), 'x')
    const withManagedGraph = (storageClass?: string) => ({
      ...minimal(),
      environment: 'production',
      sources: {
        pg: { type: 'postgres', url: { env: 'PG_URL' }, migrationUrl: { env: 'PG_ADMIN_URL' }, encryptionKey: { file: './kek' } },
        graph: { type: 'neo4j', provisioning: 'managed', driver: 'kubernetes', kubernetes: { namespace: 'docket', ...(storageClass ? { storageClass } : {}) } }
      },
      auth: { github: { clientId: 'Iv1.example', clientSecret: { file: './gh-secret' } } }
    })
    await refuses(
      withManagedGraph(),
      /sources\.graph\.kubernetes\.storageClass is not set, required in production .*: name the cluster's StorageClass/
    )
    const config = await load(withManagedGraph('fast'))
    expect(config.stores.graph).toMatchObject({ kubernetes: { storageClass: 'fast' } })
    const evaluation = await load({ ...withManagedGraph(), environment: 'development' })
    expect(evaluation.stores.graph).toMatchObject({ kubernetes: { storageClass: null } })
  })

  it('takes the deployment keys from the environment over the file, and the command line over both', async () => {
    const fromEnv = await load(minimal(), { env: { ...env, DOCKET_SERVE_PORT: '9000', DOCKET_SERVE_UI: 'false', DOCKET_PUBLIC_URL: 'http://localhost:9000' } })
    expect(fromEnv).toMatchObject({ listen: { port: 9000 }, ui: false, publicUrl: 'http://localhost:9000' })
    const fromFlags = await load(minimal(), { env: { ...env, DOCKET_SERVE_PORT: '9000' }, port: 9001, ui: true, worker: 'off' })
    expect(fromFlags).toMatchObject({ listen: { port: 9001 }, ui: true })
  })

  it('never takes a secret written into the file, and checks every reference before anything starts', async () => {
    const plain = minimal()
    ;(plain.sources as Record<string, Record<string, unknown>>).pg!.url = 'postgres://app:pw@db/docket'
    await refuses(plain, /sources\.pg\.url is a secret: \{ file: <path> \} or \{ env: <VARIABLE> \}, never the value itself/)
    await refuses(minimal(), /sources\.pg\.url\.env names PG_URL, which is not set/, { env: { PG_ADMIN_URL: env.PG_ADMIN_URL } })
    const noKey = minimal()
    ;(noKey.sources as Record<string, Record<string, unknown>>).pg!.encryptionKey = { file: './missing' }
    await refuses(noKey, /encryptionKey\.file names .*missing, which does not exist: make one .* or set create: true/)
    ;(noKey.sources as Record<string, Record<string, unknown>>).pg!.encryptionKey = { file: './missing', create: true }
    expect((await load(noKey)).stores.records.encryptionKey).toMatchObject({ file: join(dir, 'missing'), create: true })
  })

  it('refuses what it does not know, rather than ignoring it', async () => {
    await refuses({ ...minimal(), databse: {} }, /databse is not a setting this docket reads/)
    await refuses({ ...minimal(), version: undefined }, /says which version it is written for: version: 1/)
    await refuses({ ...minimal(), version: 2 }, /version 2 is not one this docket reads/)
    await refuses({ ...minimal(), sources: { ...(minimal().sources as object), cache: { type: 'redis' } } }, /sources\.cache\.type is one of postgres, neo4j/)
    await refuses({ ...minimal(), ai: { providers: { local: { kind: 'anthropic' } } } }, /kind is openrouter or openai-compatible .*, not anthropic/)
  })

  it('needs every store the worker uses before running it inline, and says how to run the API alone', async () => {
    await refuses({ ...minimal(), worker: { mode: 'inline' } }, /worker needs a source for each of graph, search, embedder \(defaults\.stores\): add them to sources, or set worker\.mode: off/)
    await refuses({ ...minimal(), worker: undefined }, /worker\.mode is inline/)
  })

  it('runs docket serve in production and docket open in development, unless the file says', async () => {
    await refuses(minimal(), /sources\.pg\.tls is false: plaintext Postgres is refused in production \(docket serve runs production unless the file says environment: development\)/, { command: 'serve' })
    expect((await load({ ...minimal(), environment: 'development' }, { command: 'serve' })).environment).toBe('development')
    expect((await load(minimal())).environment).toBe('development')
  })

  it('keeps one shared Neo4j and the local sign-in to installs that are not production', async () => {
    await writeFile(join(dir, 'neo4j-pw'), 'x')
    const shared = { type: 'neo4j', url: 'bolt://localhost:7687', password: { file: './neo4j-pw' } }
    await refuses({ ...minimal(), sources: { ...(minimal().sources as object), graph: shared } }, /isolation is shared for an external or bundled graph/)
    const local = await load({ ...minimal(), sources: { ...(minimal().sources as object), graph: { ...shared, isolation: 'shared' } } })
    expect(local.stores.graph).toMatchObject({ isolation: 'shared', url: 'bolt://localhost:7687' })
    await refuses({ ...minimal(), environment: 'production', sources: { ...(minimal().sources as object), graph: { ...shared, isolation: 'shared' } } }, /plaintext Postgres is refused in production|isolation is shared, refused in production/)
    await refuses({ ...minimal(), environment: 'production' }, /tls is false: plaintext Postgres is refused in production/)
    const overTls = minimal()
    delete (overTls.sources as Record<string, Record<string, unknown>>).pg!.tls
    await refuses({ ...overTls, environment: 'production' }, /auth\.local is refused in production/)
    await refuses({ ...minimal(), listen: { host: '0.0.0.0' }, publicUrl: 'https://docket.example.com' }, /auth\.local is for a server on this machine only/)
    await refuses({ ...minimal(), listen: { host: '0.0.0.0' } }, /publicUrl is needed when the server listens beyond this machine/)
  })

  it('allows only one account when Neo4j is bundled', async () => {
    const config = minimal()
    const sources = config.sources as Record<string, unknown>
    sources.graph = { type: 'neo4j', provisioning: 'bundled', isolation: 'shared', url: 'bolt://graph:7687', password: { env: 'NEO4J_PASSWORD' } }
    const options = { env: { ...env, NEO4J_PASSWORD: 'example' } }
    expect((await load(config, options)).limits.accounts).toBe(1)
    await refuses({ ...config, limits: { accounts: 2 } }, /limits.accounts must be 1 with a bundled Neo4j/, options)
  })

  it('does not need the migration credential in a split worker', async () => {
    const requestOnly = { env: { PG_URL: env.PG_URL } }
    await refuses(minimal(), /PG_ADMIN_URL, which is not set/, requestOnly)
    const { stores } = await load(minimal(), { ...requestOnly, workerOnly: true })
    expect(stores.records.migrationUrl).toEqual({ env: 'PG_ADMIN_URL' })
  })

  it('picks the one source of a kind for its role, and asks which when there are several', async () => {
    const two = minimal()
    ;(two.sources as Record<string, unknown>).other = { ...(two.sources as Record<string, Record<string, unknown>>).pg }
    await refuses(two, /defaults\.stores\.records names which postgres source to use: pg, other/)
    expect((await load({ ...two, defaults: { stores: { records: 'other' } } })).stores.records).toMatchObject({ type: 'postgres' })
    await refuses({ ...two, defaults: { stores: { records: 'nowhere' } } }, /names a source in sources, not nowhere/)
  })

  it('tells a single-tenant file from a multi-tenant one, and keeps docket serve token to the single-tenant server', async () => {
    await writeFile(file, stringify(minimal()))
    expect((await readServerConfigFile({ file, cwd: dir, env })).mode).toBe('multi-tenant')
    await expect(loadServeConfig({ file, cwd: dir, env })).rejects.toThrow(/is a multi-tenant server's config: docket serve --config runs it/)
    await writeFile(file, stringify({ version: 1, listen: { port: 4390 } }))
    expect((await readServerConfigFile({ file, cwd: dir, env })).mode).toBe('single')
    expect((await readServerConfigFile({ cwd: join(dir, 'nowhere'), env: {} })).mode).toBe('single')
  })

  it('reads an OpenAI-compatible model provider, and the models accounts may choose from', async () => {
    await writeFile(join(dir, 'openai-key'), 'x')
    const config = await load({
      ...minimal(),
      ai: {
        providers: {
          local: { kind: 'openai-compatible', url: 'http://ollama:11434/v1/' },
          openai: { kind: 'openai-compatible', url: 'https://api.openai.com/v1', apiKey: { file: './openai-key' } }
        },
        primary: 'local',
        models: { cypher: 'qwen2.5:7b', synthesis: ['llama3.1:8b', 'qwen2.5:14b'] }
      }
    })
    expect(config.ai.primary).toEqual({ kind: 'openai-compatible', url: 'http://ollama:11434/v1', apiKey: null })
    expect(config.ai.providers.openai).toEqual({ kind: 'openai-compatible', url: 'https://api.openai.com/v1', apiKey: { file: join(dir, 'openai-key') } })
    expect(config.ai.models).toEqual({ cypher: ['qwen2.5:7b'], synthesis: ['llama3.1:8b', 'qwen2.5:14b'] })

    const unnamed = { ...minimal(), ai: { providers: { local: { kind: 'openai-compatible', url: 'http://ollama:11434/v1' } } } }
    await refuses(unnamed, /ai\.models is needed for an openai-compatible provider/)
    await refuses({ ...unnamed, ai: { ...unnamed.ai, models: { cypher: ['a'] } } }, /ai\.models\.synthesis is needed beside the other uses/)
    await refuses({ ...unnamed, ai: { ...unnamed.ai, models: { cypher: [], synthesis: ['b'] } } }, /ai\.models\.cypher lists at least one model/)
    await refuses({ ...minimal(), ai: { providers: { local: { kind: 'openai-compatible' } } } }, /ai\.providers\.local\.url is a string/)
  })

  it('reads OIDC providers and password users, with every secret a reference', async () => {
    for (const name of ['okta-secret', 'ops-password']) await writeFile(join(dir, name), 'x')
    const config = await load({
      ...minimal(),
      auth: {
        oidc: { okta: { issuer: 'https://login.example.com/oauth2/default', clientId: 'docket', clientSecret: { file: './okta-secret' }, label: 'Okta' } },
        password: { users: [{ login: 'Ops.Admin', password: { file: './ops-password' }, name: 'Operations', email: 'Ops@Example.com' }] },
        access: { signup: 'invite-only', allow: ['ada', '@Example.com', 'jo@example.com', 'ops.admin'], admins: ['ops.admin', 'boss@example.com'] }
      }
    })
    expect(config.auth.oidc).toEqual({
      okta: { issuer: 'https://login.example.com/oauth2/default', clientId: 'docket', clientSecret: { file: join(dir, 'okta-secret') }, label: 'Okta', scopes: ['profile', 'email'] }
    })
    // A config written before email sign-up reads as it did: listed users only.
    expect(config.auth.password).toEqual({ users: [{ login: 'ops.admin', name: 'Operations', email: 'ops@example.com', password: { file: join(dir, 'ops-password') } }], selfService: false })
    expect(config.auth.google).toBeNull()
    expect(config.auth.access).toEqual({ signup: 'invite-only', allow: ['ada', '@example.com', 'jo@example.com', 'ops.admin'], admins: ['ops.admin', 'boss@example.com'] })
  })

  it('turns on every way in at once: GitHub, Google, OIDC providers, listed passwords and email sign-up', async () => {
    for (const name of ['gh-secret', 'google-secret', 'okta-secret', 'ops-password']) await writeFile(join(dir, name), 'x')
    const config = await load({
      ...minimal(),
      auth: {
        github: { clientId: 'Iv1.example', clientSecret: { file: './gh-secret' } },
        google: { clientId: '123.apps.googleusercontent.com', clientSecret: { file: './google-secret' } },
        oidc: { okta: { issuer: 'https://login.example.com', clientId: 'docket', clientSecret: { env: 'OKTA_SECRET' } } },
        password: { users: [{ login: 'ops.admin', password: { file: './ops-password' } }], selfService: true },
      }
    }, { env: { ...env, OKTA_SECRET: 'x' } })
    expect(config.auth.github?.clientId).toBe('Iv1.example')
    expect(config.auth.google).toEqual({ clientId: '123.apps.googleusercontent.com', clientSecret: { file: join(dir, 'google-secret') }, issuer: null })
    expect(Object.keys(config.auth.oidc)).toEqual(['okta'])
    expect(config.auth.password).toMatchObject({ users: [{ login: 'ops.admin' }], selfService: true })
  })

  it('takes Google alone, email sign-up alone, and a test issuer for Google on this machine outside production', async () => {
    await writeFile(join(dir, 's'), 'x')
    const google = (entry: Record<string, unknown> = {}) => ({ ...minimal(), auth: { google: { clientId: 'c', clientSecret: { file: './s' }, ...entry } } })
    expect((await load(google())).auth.google?.issuer).toBeNull()
    expect((await load(google({ issuer: 'http://127.0.0.1:4472' }))).auth.google?.issuer).toBe('http://127.0.0.1:4472')
    expect((await load(google({ issuer: 'https://localhost:4472' }))).auth.google?.issuer).toBe('https://localhost:4472')
    expect((await load({ ...minimal(), auth: { password: { selfService: true } } })).auth.password).toEqual({ users: [], selfService: true })
    await refuses(google({ clientSecret: 'plain' }), /auth\.google\.clientSecret is a secret/)
    await refuses(google({ clientId: undefined }), /auth\.google\.clientId/)
    await refuses(google({ hostedDomain: 'example.com' }), /auth\.google.*hostedDomain/)
    await refuses(google({ issuer: 'http://idp.example.com' }), /auth\.google\.issuer is only a test issuer on this machine/)
    await refuses(google({ issuer: 'https://idp.example.com' }), /auth\.google\.issuer is only a test issuer on this machine/)
    const production = (entry: Record<string, unknown>) => ({ ...google(entry), environment: 'production', sources: { pg: { ...(minimal().sources as Record<string, Record<string, unknown>>).pg, tls: true } } })
    await refuses(production({ issuer: 'http://127.0.0.1:4472' }), /auth\.google\.issuer is refused in production.*Google sign-in is always accounts\.google\.com/)
    await refuses(production({ issuer: 'https://accounts.google.com' }), /auth\.google\.issuer is refused in production/)
    await refuses({ ...minimal(), auth: { google: { clientId: 'c', clientSecret: { file: './s' } }, oidc: { google: { issuer: 'https://accounts.google.com', clientId: 'c', clientSecret: { file: './s' } } } } }, /auth\.oidc\.google is not google beside auth\.google/)
    await refuses({ ...minimal(), auth: { password: { selfService: 'yes' } } }, /auth\.password\.selfService is true/)
    await refuses({ ...minimal(), auth: { password: { selfService: false } } }, /auth\.password\.users lists the people/)
  })

  it('reads the SMTP server invite and sign-in emails go through, its password a secret', async () => {
    await writeFile(join(dir, 'smtp-password'), 'x')
    const mail = (entry: Record<string, unknown>) => ({ ...minimal(), mail: entry })
    expect((await load(mail({ smtp: 'smtp://smtp.example.com:587', from: 'Docket <docket@example.com>', user: 'docket', password: { file: './smtp-password' } }))).mail).toEqual({
      smtp: 'smtp://smtp.example.com:587',
      from: 'Docket <docket@example.com>',
      user: 'docket',
      password: { file: join(dir, 'smtp-password') }
    })
    expect((await load(mail({ smtp: 'smtps://mail.example.com', from: 'docket@example.com' }))).mail).toEqual({ smtp: 'smtps://mail.example.com', from: 'docket@example.com', user: null, password: null })
    await refuses(mail({ smtp: 'https://smtp.example.com', from: 'docket@example.com' }), /mail\.smtp is a URL \(smtp:, smtps:\)/)
    await refuses(mail({ smtp: 'smtp://docket:pw@smtp.example.com', from: 'docket@example.com' }), /mail\.smtp names the SMTP server only/)
    await refuses(mail({ smtp: 'smtp://smtp.example.com' }), /mail\.from is a string/)
    await refuses(mail({ smtp: 'smtp://smtp.example.com', from: 'docket@example.com', user: 'docket', password: 'plain' }), /mail\.password is a secret/)
    await refuses(mail({ smtp: 'smtp://smtp.example.com', from: 'docket@example.com', password: { file: './smtp-password' } }), /mail\.password needs mail\.user/)
    await refuses(mail({ smtp: 'smtp://smtp.example.com', from: 'docket@example.com', port: 25 }), /mail.*port/)
  })

  it('keeps an OIDC issuer exactly as written, trailing slash and all', async () => {
    await writeFile(join(dir, 's'), 'x')
    const config = await load({ ...minimal(), auth: { oidc: { auth0: { issuer: 'https://tenant.example.com/', clientId: 'c', clientSecret: { file: './s' } } } } })
    expect(config.auth.oidc.auth0?.issuer).toBe('https://tenant.example.com/')
  })

  it('refuses sign-in settings that could take a GitHub user\'s place, leak a secret, or run unsafely', async () => {
    await writeFile(join(dir, 's'), 'x')
    const oidc = (entry: Record<string, unknown>, name = 'okta') => ({ ...minimal(), auth: { oidc: { [name]: { issuer: 'https://idp.example.com', clientId: 'c', clientSecret: { file: './s' }, ...entry } } } })
    await refuses(oidc({ clientSecret: 'plain' }), /auth\.oidc\.okta\.clientSecret is a secret/)
    await refuses(oidc({}, 'github'), /auth\.oidc\.github is not github/)
    await refuses(oidc({}, 'Okta Corp'), /auth\.oidc\.Okta Corp is named in lowercase/)
    await refuses(oidc({ issuer: 'http://idp.example.com' }), /auth\.oidc\.okta\.issuer is https:\/\/ \(plain http:\/\/ only for a provider on this machine\)/)
    expect((await load(oidc({ issuer: 'http://127.0.0.1:8080/realms/dev' }))).auth.oidc.okta?.issuer).toBe('http://127.0.0.1:8080/realms/dev')
    await refuses({ ...oidc({ issuer: 'http://127.0.0.1:8080' }), environment: 'production', sources: { pg: { ...(minimal().sources as Record<string, Record<string, unknown>>).pg, tls: true } } }, /auth\.oidc\.okta\.issuer is https:\/\/, in production/)

    const password = (users: unknown) => ({ ...minimal(), auth: { password: { users } } })
    await refuses(password([{ login: 'alice', password: { file: './s' } }]), /users\[0\]\.login is a login with a "\." or "_"/)
    await refuses(password([{ login: 'jo.b', password: 'hunter2hunter2' }]), /users\[0\]\.password is a secret/)
    await refuses(password([{ login: 'jo.b', password: { file: './s' } }, { login: 'JO.B', password: { file: './s' } }]), /users\[1\]\.login lists jo\.b twice/)
    await refuses(password([]), /auth\.password\.users lists the people/)

    await refuses({ ...minimal(), auth: { local: { login: 'alice' }, access: { admins: ['@example.com'] } } }, /admins\[0\] is a person/)
    for (const login of ['ada.email', 'ada.email-2', 'ada.google', 'Ada.Google-3']) {
      await refuses({ ...minimal(), auth: { local: { login: 'alice' }, access: { allow: ['jo.okta', login] } } }, /allow\[1\] is a login from email sign-up or Google.*list that person's email instead/)
      await refuses({ ...minimal(), auth: { local: { login: 'alice' }, access: { admins: [login] } } }, /admins\[0\] is a login from email sign-up or Google/)
    }
    expect((await load({ ...minimal(), auth: { local: { login: 'alice' }, access: { allow: ['ada@example.email', 'ada.emailer'], admins: ['ada@gmail.com'] } } })).auth.access).toMatchObject({ allow: ['ada@example.email', 'ada.emailer', 'alice'], admins: ['ada@gmail.com', 'alice'] })
    await refuses({ ...minimal(), auth: { local: { login: 'alice' }, access: { allow: ['not a login'] } } }, /allow\[0\] is one of GitHub logins/)
    await refuses({ ...minimal(), auth: { local: { login: 'alice' }, access: { signup: 'closed' } } }, /auth\.access\.signup is open \(anyone may sign up\) or invite-only/)
    await refuses({ ...minimal(), auth: {} }, /auth says how people sign in: github .*, oidc .*, password/)
  })
})
