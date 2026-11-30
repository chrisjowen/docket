import { request } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { init } from '../commands/init.js'
import { SESSION_HEADER, startUiServer, type UiServer } from './server.js'
import type { UiSession } from './types.js'

/*
 * The Record page's capture forms over a project's files: what they offer,
 * and a new resource, a link and more evidence written through docket's own
 * write layer - with the validator's say, and only from the page.
 */

let root: string
let server: UiServer | undefined
let port = 0
let token = ''

interface Sent {
  status: number
  body: unknown
}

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

const own = (): Record<string, string> => ({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })
const page = (): Record<string, string> => ({ ...own(), [SESSION_HEADER]: token })
const HUMAN = [{ source: 'human', note: 'Said in planning.' }]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'docket-records-api-'))
  await init({ cwd: root })
  await mkdir(join(root, '.docket', 'teams'), { recursive: true })
  await writeFile(join(root, '.docket', 'teams', 'payments.md'), '---\nid: team.payments\ntype: team\ntitle: Payments\n---\n\nThe payments team.\n')
  server = await startUiServer({ cwd: root, uiDir: root, port: 0, ui: false })
  port = server.port
  token = ((await send('GET', '/api/session', own())).body as UiSession).token
})

afterEach(async () => {
  await server?.close()
  server = undefined
  await rm(root, { recursive: true, force: true })
})

describe("docket open's capture API", () => {
  it("offers the ontology's types, relationships and evidence sources", async () => {
    const vocabulary = (await send('GET', '/api/records/vocabulary', own())).body as {
      types: { name: string; attributes: { name: string }[] }[]
      relationships: { name: string }[]
      sources: { name: string; requires: string[]; requires_any: string[] }[]
      location_fields: string[]
      can_write: boolean
    }
    const source = (name: string) => vocabulary.sources.find((candidate) => candidate.name === name)
    expect(vocabulary.types.map((type) => type.name)).toEqual(expect.arrayContaining(['service', 'team']))
    expect(vocabulary.relationships.map((relationship) => relationship.name)).toContain('owned_by')
    expect(vocabulary.sources.map((source) => source.name)).toContain('human')
    expect(source('code')).toMatchObject({ requires: ['path'], requires_any: [] })
    expect(source('api')).toMatchObject({ requires: ['endpoint'] })
    expect(source('runtime')).toMatchObject({ requires: [], requires_any: ['urls', 'endpoint', 'symbol'] })
    expect(vocabulary.location_fields).toContain('path')
    expect(vocabulary.can_write).toBe(true)
  })

  it('writes a new resource, links it and adds evidence, each with what the validator said', async () => {
    const created = await send('POST', '/api/records/resource', page(), { id: 'service.orders', type: 'service', title: 'Orders', body: 'Takes orders.', evidence: HUMAN })
    expect(created.status, JSON.stringify(created.body)).toBe(200)
    expect(created.body).toMatchObject({ id: 'service.orders', created: true, changed: true })

    const linked = await send('POST', '/api/records/link', page(), { id: 'service.orders', rel: 'owned_by', target: 'team.payments', evidence: HUMAN })
    expect(linked.status, JSON.stringify(linked.body)).toBe(200)
    expect(linked.body).toMatchObject({ created: false, changed: true })

    const more = await send('POST', '/api/records/evidence', page(), { id: 'team.payments', evidence: [{ source: 'human', note: 'Their manager confirmed it.' }] })
    expect(more.status, JSON.stringify(more.body)).toBe(200)
    expect(more.body).toMatchObject({ changed: true })

    const graph = (await send('GET', '/api/graph', own())).body as { entities: { id: string; links: { rel: string; target: string }[] }[] }
    expect(graph.entities.find((entity) => entity.id === 'service.orders')?.links).toEqual(expect.arrayContaining([expect.objectContaining({ rel: 'owned_by', target: 'team.payments' })]))
    expect(await readFile(join(root, '.docket', 'teams', 'payments.md'), 'utf8')).toContain('Their manager confirmed it.')
  })

  it("refuses a write the validator refuses, and one that is not from the page", async () => {
    const refused = await send('POST', '/api/records/resource', page(), { id: 'thing.x', type: 'nonsense', title: 'X', evidence: HUMAN })
    expect(refused.status, JSON.stringify(refused.body)).toBe(400)
    expect((refused.body as { diagnostics: { severity: string }[] }).diagnostics.some((each) => each.severity === 'error')).toBe(true)
    expect((await send('POST', '/api/records/link', page(), { id: 'nobody.here', rel: 'owned_by', target: 'team.payments', evidence: HUMAN })).status).toBe(404)
    expect((await send('POST', '/api/records/resource', own(), { id: 'service.x', type: 'service', title: 'X', evidence: HUMAN })).status).toBe(403)
    expect((await send('POST', '/api/records/evidence', page(), { id: 'team.payments', evidence: [] })).status).toBe(400)
  })
})
