import { request } from 'node:http'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage } from 'node:http'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { parse as parseYaml } from 'yaml'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { init } from '../commands/init.js'
import type { OntologyAccess } from './ontology.js'
import { readViews, SESSION_HEADER, startUiServer, type UiServer } from './server.js'
import type { UiSession } from './types.js'

const PAYMENTS = '---\nid: team.payments\ntype: team\ntitle: Payments\n---\n\nThe payments team.\n'
const ORDERS = '---\nid: service.orders\ntype: service\ntitle: Orders\nlinks:\n  - rel: owned_by\n    target: team.payments\n---\n\nTakes orders.\n'

let root: string
let server: UiServer | undefined
let port = 0

interface Sent {
  status: number
  body: unknown
}

/** fetch() will not send an arbitrary Host or Origin header, so this goes through node:http. */
const send = (method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<Sent> =>
  new Promise((done, fail) => {
    const call = request({ host: '127.0.0.1', port, method, path, headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' } }, (response) => {
      let text = ''
      response.on('data', (chunk: Buffer) => (text += chunk.toString()))
      response.on('end', () => done({ status: response.statusCode ?? 0, body: text === '' ? null : JSON.parse(text) }))
    })
    call.on('error', fail)
    call.end(body === undefined ? undefined : JSON.stringify(body))
  })

/** The headers the page itself sends from http://127.0.0.1:<port>. */
const own = (): Record<string, string> => ({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })

let token = ''
const page = (): Record<string, string> => ({ ...own(), [SESSION_HEADER]: token })

const get = async <T>(path: string): Promise<T> => {
  const sent = await send('GET', path, own())
  expect(sent.status, JSON.stringify(sent.body)).toBe(200)
  return sent.body as T
}

const change = (method: string, path: string, body?: unknown): Promise<Sent> => send(method, path, page(), method === 'DELETE' ? undefined : (body ?? {}))

interface View {
  head: { number: number; yaml: string; hash: string } | null
  drafts: { id: string; author: string; parent_number: number; source: string; message: string | null }[]
  draft: { id: string; yaml: string; parent_number: number; message: string | null; source: string } | null
  usage: { types: Record<string, number>; relationships: Record<string, number> }
  templates: { id: string; name: string }[]
  vocabulary: { icons: string[]; attribute_types: string[] }
  trust: { records: { id: string }[] }
  can: { propose: boolean; publish: boolean }
}

interface Versions {
  versions: { number: number; message: string | null; source: string; published_by: string; classification: string; migration: string[]; changes: { op: string; text?: string }[]; diffable: boolean; yaml: string; kept: boolean }[]
}

/** A new type, added to the head's text. */
const withWidget = (yaml: string): string => yaml.replace(/^resourceTypes:\n/m, 'resourceTypes:\n\n  widget:\n    description: A widget.\n    icon: box\n')

const startDraft = async (body: unknown = {}): Promise<string> => {
  const sent = await change('POST', '/api/ontology/drafts', body)
  expect(sent.status, JSON.stringify(sent.body)).toBe(201)
  return (sent.body as { id: string }).id
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'docket-ontology-api-'))
  await init({ cwd: root })
  await mkdir(join(root, '.docket', 'teams'), { recursive: true })
  await writeFile(join(root, '.docket', 'teams', 'payments.md'), PAYMENTS)
  await mkdir(join(root, '.docket', 'services'), { recursive: true })
  await writeFile(join(root, '.docket', 'services', 'orders.md'), ORDERS)
  server = await startUiServer({ cwd: root, uiDir: root, port: 0, ui: false })
  port = server.port
  token = ((await send('GET', '/api/session', own())).body as UiSession).token
})

afterEach(async () => {
  await server?.close()
  server = undefined
  await rm(root, { recursive: true, force: true })
})

describe("docket open's Schema API", () => {
  it('shows the head, what the documents use, the templates and what the editor offers', async () => {
    const view = await get<View>('/api/ontology')
    expect(view.head?.number).toBe(1)
    expect(view.head?.yaml).toContain('resourceTypes:')
    expect(view.usage).toEqual({ types: { service: 1, team: 1 }, relationships: { owned_by: 1 } })
    expect(view.drafts).toEqual([])
    expect(view.draft).toBeNull()
    expect(view.templates.map((template) => template.id)).toContain('blank')
    expect(view.vocabulary.icons).toContain('server')
    expect(view.trust.records.map((record) => record.id).sort()).toEqual(['service.orders', 'team.payments'])
    expect(view.can).toEqual({ propose: true, publish: true })
  })

  it('drafts, checks, saves and publishes a change, and records the version with its text', async () => {
    const id = await startDraft()
    let view = await get<View>(`/api/ontology?draft=${id}`)
    expect(view.drafts.map((draft) => draft.id)).toEqual([id])
    expect(view.draft).toMatchObject({ id, parent_number: 1, source: 'editor' })
    const head = view.head?.yaml as string
    expect(view.draft?.yaml).toBe(head)

    const yaml = withWidget(head)
    const checked = await change('POST', '/api/ontology/check', { yaml })
    expect(checked.status).toBe(200)
    expect(checked.body).toMatchObject({ ok: true, check: { classification: 'safe', head: 1, documents: 2 } })
    expect((checked.body as { check: { changes: { op: string; text: string }[] } }).check.changes).toEqual([{ op: '+', text: 'type `widget`' }])

    expect((await change('PUT', `/api/ontology/drafts/${id}`, { yaml, message: 'Add widgets' })).status).toBe(200)
    view = await get<View>(`/api/ontology?draft=${id}`)
    expect(view.draft).toMatchObject({ message: 'Add widgets' })
    expect(view.draft?.yaml).toContain('widget:')

    const published = await change('POST', `/api/ontology/drafts/${id}/publish`, { expected_head: 1 })
    expect(published.status, JSON.stringify(published.body)).toBe(200)
    expect(published.body).toEqual({ number: 2 })

    view = await get<View>('/api/ontology')
    expect(view.head?.number).toBe(2)
    expect(view.head?.yaml).toContain('widget:')
    expect(view.drafts).toEqual([])
    expect(await readFile(join(root, '.docket', 'ontology-versions', 'v2.yaml'), 'utf8')).toContain('widget:')

    const { versions } = await get<Versions>('/api/ontology/versions')
    expect(versions.map((version) => version.number)).toEqual([2, 1])
    expect(versions[0]).toMatchObject({ message: 'Add widgets', source: 'editor', classification: 'safe', kept: true })
    expect(versions[0]?.published_by).toMatch(/via docket open$/)
    expect(versions[0]?.changes.length).toBeGreaterThan(0)
    // The file it replaced is kept too, so it can be rolled back to.
    expect(versions[1]?.kept).toBe(true)
  })

  it('refuses a stale publish, then publishes once rebased', async () => {
    const first = await startDraft()
    const second = await startDraft()
    const head = (await get<View>('/api/ontology')).head?.yaml as string
    await change('PUT', `/api/ontology/drafts/${first}`, { yaml: withWidget(head) })
    expect((await change('POST', `/api/ontology/drafts/${first}/publish`, { expected_head: 1 })).status).toBe(200)

    const stale = await change('POST', `/api/ontology/drafts/${second}/publish`, { expected_head: 1, yaml: head.replace('A source-code repository.', 'A repository of code.') })
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ code: 'stale', head: 2 })

    const rebased = (await get<View>('/api/ontology')).head?.yaml as string
    expect((await change('PUT', `/api/ontology/drafts/${second}`, { yaml: rebased.replace('A source-code repository.', 'A repository of code.'), rebase: true })).status).toBe(200)
    expect((await get<View>(`/api/ontology?draft=${second}`)).draft?.parent_number).toBe(2)
    expect((await change('POST', `/api/ontology/drafts/${second}/publish`, { expected_head: 2 })).body).toEqual({ number: 3 })
  })

  it('blocks a breaking change until a migration resolves it, and rewrites the documents it names', async () => {
    const id = await startDraft()
    const head = (await get<View>('/api/ontology')).head?.yaml as string
    const renamed = head.replace(/^  team:$/m, '  squad:').replace(/\bteam\b(?=[\],\s])/g, (match, offset: number) => (head.slice(offset - 40, offset).includes('to:') || head.slice(offset - 40, offset).includes('from:') ? 'squad' : match))
    const breaking = await change('POST', '/api/ontology/check', { yaml: renamed })
    expect(breaking.body).toMatchObject({ ok: true, check: { classification: 'breaking' } })
    expect((breaking.body as { check: { unresolved: { resourceId: string }[] } }).check.unresolved.map((each) => each.resourceId)).toContain('team.payments')

    const refused = await change('POST', `/api/ontology/drafts/${id}/publish`, { expected_head: 1, yaml: renamed })
    expect(refused.status).toBe(409)
    expect(refused.body).toMatchObject({ code: 'breaking' })

    const migration = [{ op: 'renameType', from: 'team', to: 'squad' }]
    const bad = await change('POST', '/api/ontology/check', { yaml: renamed, migration: [{ op: 'renameType', from: 'team', to: 'nothing' }] })
    expect(bad.body).toMatchObject({ ok: false })
    expect((bad.body as { migration: string[] }).migration.length).toBeGreaterThan(0)

    const migrated = await change('POST', '/api/ontology/check', { yaml: renamed, migration })
    expect((migrated.body as { check: { migrated: string[] } }).check.migrated).toContain('.docket/teams/payments.md')

    // A project's own documents are the repo's: a breaking change names each one's disposition.
    const published = await change('POST', `/api/ontology/drafts/${id}/publish`, {
      expected_head: 1,
      yaml: renamed,
      migration,
      dispositions: { 'team.payments': 'update-in-repo' },
      accept_narrowing: true
    })
    expect(published.status, JSON.stringify(published.body)).toBe(200)
    expect(await readFile(join(root, '.docket', 'teams', 'payments.md'), 'utf8')).toMatch(/type: squad/)
    const { versions } = await get<Versions>('/api/ontology/versions')
    expect(versions[0]?.migration).toEqual(['renameType team -> squad'])
  })

  it('says why a text is not an ontology, and converts legacy evidence settings', async () => {
    const invalid = await change('POST', '/api/ontology/check', { yaml: 'resourceTypes: [1, 2]\n' })
    expect(invalid.status).toBe(200)
    expect(invalid.body).toMatchObject({ ok: false })
    expect((invalid.body as { invalid: unknown[] }).invalid.length).toBeGreaterThan(0)

    const legacy = 'version: 1\nresourceTypes:\n  service: {}\nrelationships: {}\nevidence:\n  sources:\n    code: { weight: 0.5 }\n'
    const converted = await change('POST', '/api/ontology/convert', { yaml: legacy })
    expect(converted.status).toBe(200)
    expect(converted.body).toHaveProperty('ok')
  })

  it('starts drafts from a template, an import and an old version, and discards them', async () => {
    const fromTemplate = await startDraft({ from: 'template:blank' })
    expect((await get<View>(`/api/ontology?draft=${fromTemplate}`)).draft).toMatchObject({ source: 'template:blank' })
    expect((await change('POST', '/api/ontology/drafts', { from: 'template:nope' })).status).toBe(404)

    const imported = await startDraft({ yaml: 'version: 1\nresourceTypes:\n  thing: {}\nrelationships: {}\n' })
    expect((await get<View>(`/api/ontology?draft=${imported}`)).draft).toMatchObject({ source: 'import', message: 'Imported' })
    expect((await change('POST', '/api/ontology/drafts', { yaml: '   ' })).status).toBe(400)

    // v1 was never published here, but it is the file: its text is the head's.
    const old = await startDraft({ from: 'v1' })
    expect((await get<View>(`/api/ontology?draft=${old}`)).draft).toMatchObject({ source: 'rollback:v1', message: 'Back to v1' })
    expect((await change('POST', '/api/ontology/drafts', { from: 'v9' })).status).toBe(404)

    const discarded = await change('DELETE', `/api/ontology/drafts/${fromTemplate}`)
    expect(discarded.status, JSON.stringify(discarded.body)).toBe(204)
    expect((await change('DELETE', `/api/ontology/drafts/${fromTemplate}`)).status).toBe(404)
    expect((await get<View>('/api/ontology')).drafts.map((draft) => draft.id).sort()).toEqual([imported, old].sort())
    expect((await readdir(join(root, '.docket', 'ontology-drafts'))).sort()).toEqual([`${imported}.yaml`, `${old}.yaml`].sort())
  })

  it('rolls back to a kept version as a new one, and exports the head', async () => {
    const id = await startDraft()
    const head = (await get<View>('/api/ontology')).head?.yaml as string
    await change('PUT', `/api/ontology/drafts/${id}`, { yaml: withWidget(head) })
    await change('POST', `/api/ontology/drafts/${id}/publish`, { expected_head: 1 })
    const again = await startDraft()
    await change('PUT', `/api/ontology/drafts/${again}`, { yaml: withWidget(head).replace('A widget.', 'A small widget.') })
    expect((await change('POST', `/api/ontology/drafts/${again}/publish`, { expected_head: 2 })).body).toEqual({ number: 3 })

    expect((await change('POST', '/api/ontology/versions/2/rollback', { expected_head: 2 })).status).toBe(409)
    const rolled = await change('POST', '/api/ontology/versions/2/rollback', { expected_head: 3 })
    expect(rolled.status, JSON.stringify(rolled.body)).toBe(200)
    expect(rolled.body).toEqual({ number: 4 })
    expect((await get<View>('/api/ontology')).head?.yaml).toContain('A widget.')
    expect((await get<Versions>('/api/ontology/versions')).versions[0]).toMatchObject({ number: 4, source: 'rollback:v2' })
    expect((await change('POST', '/api/ontology/versions/9/rollback', { expected_head: 4 })).status).toBe(404)

    const exported = await get<{ number: number; filename: string; yaml: string }>('/api/ontology/export')
    expect(exported).toMatchObject({ number: 4, filename: 'entities.yaml' })
    expect(parseYaml(exported.yaml)).toHaveProperty('resourceTypes.widget')
  })

  it("previews a sample observation's score by the text's policies, and what it would do to a record", async () => {
    const head = (await get<View>('/api/ontology')).head?.yaml as string
    const scored = await change('POST', '/api/ontology/score', { yaml: head, source: 'code', about: 'service', record: 'service.orders' })
    expect(scored.status, JSON.stringify(scored.body)).toBe(200)
    const body = scored.body as { ok: boolean; score: number; band: string; record: { id: string; before: number; after: number } | null }
    expect(body.ok).toBe(true)
    expect(body.score).toBeGreaterThan(0)
    expect(['established', 'probable', 'unverified']).toContain(body.band)
    expect(body.record).toMatchObject({ id: 'service.orders' })
    expect(body.record?.after).toBeGreaterThanOrEqual(body.record?.before ?? 1)
    expect((await change('POST', '/api/ontology/score', { yaml: 'resourceTypes: [1]', source: 'code' })).body).toMatchObject({ ok: false })
    expect((await change('POST', '/api/ontology/score', { yaml: head })).status).toBe(400)
  })

  it('exports a kept version by its number', async () => {
    const id = await startDraft()
    const head = (await get<View>('/api/ontology')).head?.yaml as string
    await change('PUT', `/api/ontology/drafts/${id}`, { yaml: withWidget(head) })
    await change('POST', `/api/ontology/drafts/${id}/publish`, { expected_head: 1 })
    const first = await get<{ number: number; yaml: string }>('/api/ontology/export?v=1')
    expect(first.number).toBe(1)
    expect(parseYaml(first.yaml)).not.toHaveProperty('resourceTypes.widget')
    expect((await send('GET', '/api/ontology/export?v=7', own())).status).toBe(404)
    expect((await send('GET', '/api/ontology/export?v=zero', own())).status).toBe(400)
  })

  it('lists a hand edit between two publishes as its own version, and diffs the next publish from it', async () => {
    const head = (await get<View>('/api/ontology')).head?.yaml as string
    const first = await startDraft()
    await change('PUT', `/api/ontology/drafts/${first}`, { yaml: withWidget(head) })
    expect((await change('POST', `/api/ontology/drafts/${first}/publish`, { expected_head: 1 })).body).toEqual({ number: 2 })

    const file = join(root, '.docket', 'entities.yaml')
    const byHand = (await readFile(file, 'utf8')).replace(/^resourceTypes:\n/m, 'resourceTypes:\n\n  gadget:\n    description: A gadget.\n    icon: box\n')
    await writeFile(file, byHand)
    expect((await get<View>('/api/ontology')).head?.number).toBe(3)

    const next = await startDraft()
    await change('PUT', `/api/ontology/drafts/${next}`, { yaml: byHand.replace(/^resourceTypes:\n/m, 'resourceTypes:\n\n  gizmo:\n    description: A gizmo.\n    icon: box\n') })
    expect((await change('POST', `/api/ontology/drafts/${next}/publish`, { expected_head: 3 })).body).toEqual({ number: 4 })

    const { versions } = await get<Versions>('/api/ontology/versions')
    expect(versions.map((version) => version.number)).toEqual([4, 3, 2, 1])
    expect(versions[0]?.changes).toEqual([{ op: '+', text: 'type `gizmo`' }])
    expect(versions[1]).toMatchObject({ source: 'file', kept: true, diffable: true, changes: [{ op: '+', text: 'type `gadget`' }] })
  })

  it('says a version has no diff, not no change, when the text before it is not kept', async () => {
    const id = await startDraft()
    const head = (await get<View>('/api/ontology')).head?.yaml as string
    await change('PUT', `/api/ontology/drafts/${id}`, { yaml: withWidget(head) })
    await change('POST', `/api/ontology/drafts/${id}/publish`, { expected_head: 1 })
    await rm(join(root, '.docket', 'ontology-versions'), { recursive: true, force: true })

    const { versions } = await get<Versions>('/api/ontology/versions')
    expect(versions.map((version) => [version.number, version.kept, version.diffable])).toEqual([
      [2, true, false],
      [1, false, false]
    ])
  })

  it("takes an ontology larger than the API's other bodies", async () => {
    const head = (await get<View>('/api/ontology')).head?.yaml as string
    const types = Array.from({ length: 3000 }, (_, i) => `  kind${i}:\n    description: "A kind of thing, number ${i}, described at length so the text is large."\n`).join('')
    const yaml = head.replace(/^resourceTypes:\n/m, `resourceTypes:\n${types}`)
    expect(JSON.stringify({ yaml }).length).toBeGreaterThan(256 * 1024)
    const checked = await change('POST', '/api/ontology/check', { yaml })
    expect(checked.status, JSON.stringify(checked.body).slice(0, 200)).toBe(200)
  })

  it("keeps a draft's own leading comments as its text, not its header", async () => {
    const id = await startDraft()
    const head = (await get<View>('/api/ontology')).head?.yaml as string
    const yaml = `# source: exported from elsewhere\n# author: someone\n${head}`
    expect((await change('PUT', `/api/ontology/drafts/${id}`, { yaml })).status).toBe(200)
    const { draft } = await get<View>(`/api/ontology?draft=${id}`)
    expect(draft).toMatchObject({ source: 'editor' })
    expect(draft?.yaml.startsWith('# source: exported from elsewhere\n# author: someone\n')).toBe(true)
  })

  it('takes changes only from its own page, with its session token', async () => {
    expect((await send('POST', '/api/ontology/drafts', own(), {})).status).toBe(403)
    expect((await send('POST', '/api/ontology/drafts', { ...page(), origin: 'http://evil.example' }, {})).status).toBe(403)
    expect((await send('POST', '/api/ontology/check', { ...own(), [SESSION_HEADER]: 'wrong' }, { yaml: '' })).status).toBe(403)
    expect((await send('GET', '/api/ontology/drafts', own())).status).toBe(405)
    expect((await send('GET', '/api/ontology/nothing', own())).status).toBe(404)
    expect((await change('PUT', '/api/ontology/drafts/..%2Fentities', { yaml: 'x' })).status).toBe(404)
  })
})

describe('a server deciding who may change the ontology (docket serve)', () => {
  let host: Server | undefined
  let access: OntologyAccess | null = null

  const serve = async (): Promise<void> => {
    const handler = readViews({ cwd: root, uiDir: root, ontology: async (_request: IncomingMessage) => access })
    host = createServer((request, response) => void handler(request, response))
    await new Promise<void>((done) => host?.listen(0, '127.0.0.1', done))
    port = (host.address() as AddressInfo).port
  }

  afterEach(async () => {
    await new Promise<void>((done) => (host ? host.close(() => done()) : done()))
    host = undefined
  })

  it('lets a reader read, a proposer draft and only a publisher publish', async () => {
    await serve()
    access = null
    const view = await get<View>('/api/ontology')
    expect(view.can).toEqual({ propose: false, publish: false })
    expect((await send('POST', '/api/ontology/drafts', own(), {})).status).toBe(403)

    access = { propose: true, publish: false, writer: { actor: 'token:ada', label: 'ada via docket serve' } }
    const created = await send('POST', '/api/ontology/drafts', own(), {})
    expect(created.status).toBe(201)
    const id = (created.body as { id: string }).id
    expect((await get<View>('/api/ontology')).drafts[0]).toMatchObject({ id, author: 'ada via docket serve' })
    expect((await send('POST', `/api/ontology/drafts/${id}/publish`, own(), { expected_head: 1 })).status).toBe(403)

    access = { propose: true, publish: true, writer: { actor: 'token:root', label: 'root via docket serve' } }
    const head = (await get<View>('/api/ontology')).head?.yaml as string
    await send('PUT', `/api/ontology/drafts/${id}`, own(), { yaml: withWidget(head) })
    expect((await send('POST', `/api/ontology/drafts/${id}/publish`, own(), { expected_head: 1 })).body).toEqual({ number: 2 })
    expect((await get<Versions>('/api/ontology/versions')).versions[0]?.published_by).toBe('root via docket serve')
  })
})
