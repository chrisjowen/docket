import { request, createServer, type IncomingMessage, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { init } from '../commands/init.js'
import { localTools } from '../mcp/local/tools.js'
import { createMcpServer } from '../mcp/server.js'
import type { OntologyAccess } from './ontology.js'
import { readViews, SESSION_HEADER, startUiServer, type UiServer } from './server.js'
import type { UiSession } from './types.js'

/*
 * The Proposals page's API: a supersede proposal an agent made, listed with
 * its evidence explained and what would carry it, then confirmed, rejected or
 * accepted regardless - by docket open's own page, and on a server as the
 * caller's access allows.
 */

const doc = (id: string, type: string, title: string) => `---\nid: ${id}\ntype: ${type}\ntitle: ${title}\n---\n\n${title}.\n`

let root: string
let server: UiServer | undefined
let port = 0
let token = ''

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

const own = (): Record<string, string> => ({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })
const page = (): Record<string, string> => ({ ...own(), [SESSION_HEADER]: token })

interface Queue {
  status: string
  counts: { pending: number; accepted: number; rejected: number; all: number }
  queue: { id: string; status: string; resource: string; by: string; score: number | null; threshold: number | null; byTitle: string | null; resourceTitle: string | null }[]
  detail: {
    id: string
    status: string
    resource: string
    by: string
    score: number | null
    threshold: number | null
    reason: string
    carry: { policy: string; source: string; reaches: number }[]
    confirmed: number | null
    explained: { confidence: number; band: string; groups: { source: string; best: number; observations: { counts: boolean; score: number }[] }[] }
    answer: { text: string; structured: unknown } | null
    old: { title: string; type: string } | null
    new: { title: string; type: string } | null
    decidedBy: string | null
    rejection: string | null
    override: string | null
  } | null
  canDecide: boolean
  canOverride: boolean
}

const queue = async (query = ''): Promise<Queue> => {
  const sent = await send('GET', `/api/proposals${query}`, own())
  expect(sent.status, JSON.stringify(sent.body)).toBe(200)
  return sent.body as Queue
}

/** An agent proposes that `by` replaces `id`, on weak evidence, so it waits for proof. */
const propose = async (id: string, by: string): Promise<string> => {
  const mcp = createMcpServer({ cwd: root, tools: localTools({ cwd: root, ask: false }) })
  const answer = (await mcp.handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'docket_supersede', arguments: { id, by, reason: `${by} replaced ${id}.`, evidence: [{ source: 'conversation', note: 'Someone mentioned it.' }] } }
  })) as unknown as { result: { structuredContent: { proposal: { id: string; status: string } } } }
  return answer.result.structuredContent.proposal.id
}

const supersessions = async () =>
  (parseYaml(await readFile(join(root, '.docket', 'supersessions.yaml'), 'utf8')) as { supersessions: Record<string, unknown>[] }).supersessions

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'docket-proposals-api-'))
  await init({ cwd: root })
  await mkdir(join(root, '.docket', 'teams'), { recursive: true })
  await writeFile(join(root, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments'))
  await writeFile(join(root, '.docket', 'teams', 'money.md'), doc('team.money', 'team', 'Money'))
  await writeFile(join(root, '.docket', 'teams', 'cash.md'), doc('team.cash', 'team', 'Cash'))
  await writeFile(join(root, '.docket', 'teams', 'coin.md'), doc('team.coin', 'team', 'Coin'))
  server = await startUiServer({ cwd: root, uiDir: root, port: 0, ui: false })
  port = server.port
  token = ((await send('GET', '/api/session', own())).body as UiSession).token
})

afterEach(async () => {
  await server?.close()
  server = undefined
  await rm(root, { recursive: true, force: true })
})

describe("docket open's Proposals API", () => {
  it('lists an empty queue', async () => {
    const empty = await queue()
    expect(empty).toMatchObject({ status: 'pending', counts: { pending: 0, accepted: 0, rejected: 0, all: 0 }, queue: [], detail: null, canDecide: true, canOverride: true })
  })

  it('shows a pending proposal in full: the two records, its evidence explained, what would carry it and what the agent was told', async () => {
    const id = await propose('team.payments', 'team.money')
    const listed = await queue()
    expect(listed.counts).toMatchObject({ pending: 1, all: 1 })
    expect(listed.queue[0]).toMatchObject({ id, status: 'pending', resource: 'team.payments', by: 'team.money', byTitle: 'Money', resourceTitle: 'Payments' })
    const detail = listed.detail
    expect(detail).toMatchObject({ id, status: 'pending', reason: 'team.money replaced team.payments.', old: { title: 'Payments', type: 'team' }, new: { title: 'Money', type: 'team' } })
    expect(detail?.score).toBeLessThan(detail?.threshold ?? 0)
    // Its one observation, grouped under the source that counts once.
    expect(detail?.explained.groups).toHaveLength(1)
    expect(detail?.explained.groups[0]).toMatchObject({ source: 'conversation' })
    expect(detail?.explained.groups[0]?.observations[0]?.counts).toBe(true)
    expect(detail?.explained.confidence).toBe(detail?.score)
    // What docket_supersede answers with the proposal as it stands.
    expect(detail?.answer?.text).toContain(id)
    // A confirmation is the confirmer's own evidence: worth at least what it has now.
    expect(detail?.confirmed).toBeGreaterThanOrEqual(detail?.score ?? 1)
    for (const way of detail?.carry ?? []) expect(way.reaches).toBeGreaterThanOrEqual(detail?.threshold ?? 1)
  })

  it('confirms, rejects and accepts regardless, recording who decided and why', async () => {
    const first = await propose('team.payments', 'team.money')
    const confirmed = await send('POST', `/api/proposals/${first}/decide`, page(), { decision: 'confirm', note: 'I was in the meeting.' })
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200)
    expect(confirmed.body).toMatchObject({ decision: 'confirm', changed: true })
    expect((confirmed.body as { flash: string }).flash).toMatch(/^Confirmed/)
    const afterConfirm = (await supersessions()).find((record) => record.id === first) as { evidence: { note?: string }[] }
    expect(afterConfirm.evidence.map((entry) => entry.note)).toContain('I was in the meeting.')

    const doomed = await propose('team.payments', 'team.coin')
    expect((await queue(`?id=${doomed}`)).detail?.status).toBe('pending')
    expect((await send('POST', `/api/proposals/${doomed}/decide`, page(), { decision: 'reject' })).status).toBe(400)
    const rejected = await send('POST', `/api/proposals/${doomed}/decide`, page(), { decision: 'reject', reason: 'They merged instead.' })
    expect(rejected.body).toMatchObject({ decision: 'reject', proposal: { status: 'rejected' } })
    expect((await queue('?status=rejected')).detail).toMatchObject({ id: doomed, status: 'rejected', rejection: 'They merged instead.' })
    expect((await send('POST', `/api/proposals/${doomed}/decide`, page(), { decision: 'reject', reason: 'Again.' })).status).toBe(409)

    const second = await propose('team.payments', 'team.cash')
    expect((await queue(`?id=${second}`)).detail?.status).toBe('pending')
    const accepted = await send('POST', `/api/proposals/${second}/decide`, page(), { decision: 'accept', reason: 'The org chart says so.' })
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200)
    expect(accepted.body).toMatchObject({ decision: 'accept', proposal: { status: 'accepted' } })
    const record = (await supersessions()).find((each) => each.id === second)
    expect(record).toMatchObject({ status: 'accepted', override: 'The org chart says so.' })
    expect((await queue(`?id=${second}`)).detail).toMatchObject({ status: 'accepted', override: 'The org chart says so.' })
  })

  it('refuses decisions from another page, without the session token, and on proposals it does not have', async () => {
    const id = await propose('team.payments', 'team.money')
    expect((await send('POST', `/api/proposals/${id}/decide`, own(), { decision: 'confirm' })).status).toBe(403)
    expect((await send('POST', `/api/proposals/${id}/decide`, { ...page(), origin: 'http://evil.example' }, { decision: 'confirm' })).status).toBe(403)
    expect((await send('POST', '/api/proposals/nope/decide', page(), { decision: 'confirm' })).status).toBe(404)
    expect((await send('POST', `/api/proposals/${id}/decide`, page(), { decision: 'maybe' })).status).toBe(400)
    expect((await send('GET', '/api/proposals?status=odd', own())).status).toBe(400)
    expect((await send('GET', '/api/proposals?id=nope', own())).status).toBe(404)
  })
})

describe('a server deciding who may decide proposals (docket serve)', () => {
  let host: Server | undefined
  let access: OntologyAccess | null = null

  afterEach(async () => {
    await new Promise<void>((done) => (host ? host.close(() => done()) : done()))
    host = undefined
  })

  it('lets a writer confirm and reject, and only an owner or admin accept regardless', async () => {
    const handler = readViews({ cwd: root, uiDir: root, ontology: async (_request: IncomingMessage) => access })
    host = createServer((incoming, response) => void handler(incoming, response))
    await new Promise<void>((done) => host?.listen(0, '127.0.0.1', done))
    port = (host.address() as AddressInfo).port
    const id = await propose('team.payments', 'team.money')

    access = null
    expect((await queue()).canDecide).toBe(false)
    expect((await send('POST', `/api/proposals/${id}/decide`, own(), { decision: 'confirm' })).status).toBe(403)

    access = { propose: true, publish: false, write: true, decide: false, writer: { actor: 'token:ada', label: 'ada via docket serve', principal: 'ada' } }
    expect(await queue()).toMatchObject({ canDecide: true, canOverride: false })
    expect((await send('POST', `/api/proposals/${id}/decide`, own(), { decision: 'accept', reason: 'Sure.' })).status).toBe(403)
    const confirmed = await send('POST', `/api/proposals/${id}/decide`, own(), { decision: 'confirm' })
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200)

    const doomed = await propose('team.payments', 'team.coin')
    expect((await queue(`?id=${doomed}`)).detail?.status).toBe('pending')
    const rejected = await send('POST', `/api/proposals/${doomed}/decide`, own(), { decision: 'reject', reason: 'They merged instead.' })
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200)
    expect((await queue(`?id=${doomed}`)).detail).toMatchObject({ status: 'rejected', decidedBy: 'ada', rejection: 'They merged instead.' })

    const overridden = await propose('team.payments', 'team.cash')
    expect((await queue(`?id=${overridden}`)).detail?.status).toBe('pending')
    expect((await send('POST', `/api/proposals/${overridden}/decide`, own(), { decision: 'accept', reason: 'Sure.' })).status).toBe(403)
    access = { ...access, decide: true, writer: { actor: 'token:root', label: 'root via docket serve', principal: 'root' } }
    const accepted = await send('POST', `/api/proposals/${overridden}/decide`, own(), { decision: 'accept', reason: 'Sure.' })
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200)
    expect((await queue(`?id=${overridden}`)).detail).toMatchObject({ status: 'accepted', decidedBy: 'root', override: 'Sure.' })
  })
})
