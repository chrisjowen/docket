import { createServer, request, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { appendFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { init } from '../commands/init.js'
import { sync } from '../commands/sync.js'
import type { OntologyAccess } from './ontology.js'
import { readViews, SESSION_HEADER, startUiServer, type UiServer } from './server.js'
import type { UiSession } from './types.js'

/*
 * Saved chats: a question asked into a chat comes back as a stream of JSON
 * lines - the chat, each adapter as it settles, the answer, done - and the
 * chat is kept in the docket's disposable cache, to list, reopen, follow up
 * and delete. Asked only from the page.
 */

const ORDERS = '---\nid: service.orders\ntype: service\ntitle: Orders API\n---\n\nHandles orders for checkout.\n'

let root: string
let server: UiServer | undefined
let model: Server
let port = 0
let token = ''

const send = (method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; text: string }> =>
  new Promise((done, fail) => {
    const call = request({ host: '127.0.0.1', port, method, path, headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' } }, (response) => {
      let text = ''
      response.on('data', (chunk: Buffer) => (text += chunk.toString()))
      response.on('end', () => done({ status: response.statusCode ?? 0, text }))
    })
    call.on('error', fail)
    call.end(body === undefined ? undefined : JSON.stringify(body))
  })

const own = (): Record<string, string> => ({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })
const page = (): Record<string, string> => ({ ...own(), [SESSION_HEADER]: token })
const lines = (text: string) => text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'docket-chats-api-'))
  await init({ cwd: root })
  await mkdir(join(root, '.docket', 'services'), { recursive: true })
  await writeFile(join(root, '.docket', 'services', 'orders.md'), ORDERS)
  // A stand-in for Ollama's /api/chat: every summary cites the orders service.
  model = createServer((incoming, response) => {
    incoming.resume()
    incoming.on('end', () => response.end(JSON.stringify({ message: { role: 'assistant', content: 'Orders go through [service.orders].' } })))
  })
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done))
  await appendFile(join(root, '.docket.yaml'), `\nsummarize:\n  url: http://127.0.0.1:${(model.address() as AddressInfo).port}\n  model: test\n`, 'utf8')
  await sync({ cwd: root })
  server = await startUiServer({ cwd: root, uiDir: root, port: 0, ui: false })
  port = server.port
  token = (JSON.parse((await send('GET', '/api/session', own())).text) as UiSession).token
})

afterEach(async () => {
  await server?.close()
  server = undefined
  await new Promise<void>((done) => model.close(() => done()))
  await rm(root, { recursive: true, force: true })
})

describe("docket open's saved chats", () => {
  it('streams an answer as it is made, and keeps the chat to list, reopen, follow up and delete', async () => {
    const asked = await send('POST', '/api/chats/ask', page(), { question: 'Who handles orders?' })
    expect(asked.status).toBe(200)
    const events = lines(asked.text)
    expect(events[0]).toMatchObject({ type: 'chat', title: 'Who handles orders?' })
    expect(events.some((event) => event.type === 'adapter' && event.state === 'answered')).toBe(true)
    const answer = events.find((event) => event.type === 'answer') as { reply: { summary: { cited: string[] } | null } }
    expect(answer.reply.summary?.cited).toContain('service.orders')
    expect(events.at(-1)).toMatchObject({ type: 'done' })
    const id = events[0]?.chat as string

    const listed = JSON.parse((await send('GET', '/api/chats', own())).text) as { chats: { id: string; turns: number }[] }
    expect(listed.chats).toEqual([expect.objectContaining({ id, turns: 1 })])
    expect(await readdir(join(root, '.docket', '.cache', 'chats'))).toHaveLength(1)

    await send('POST', '/api/chats/ask', page(), { question: 'And who owns it?', chat: id })
    const reopened = JSON.parse((await send('GET', `/api/chats/${id}`, own())).text) as { turns: { question: string; reply: unknown }[] }
    expect(reopened.turns.map((turn) => turn.question)).toEqual(['Who handles orders?', 'And who owns it?'])

    expect((await send('DELETE', `/api/chats/${id}`, page())).status).toBe(204)
    expect((await send('GET', `/api/chats/${id}`, own())).status).toBe(404)
  })

  it('keeps both follow-ups asked into one chat at the same time', async () => {
    const first = lines((await send('POST', '/api/chats/ask', page(), { question: 'Who handles orders?' })).text)
    const id = first[0]?.chat as string
    await Promise.all([
      send('POST', '/api/chats/ask', page(), { question: 'And who owns it?', chat: id }),
      send('POST', '/api/chats/ask', page(), { question: 'And what calls it?', chat: id })
    ])
    const reopened = JSON.parse((await send('GET', `/api/chats/${id}`, own())).text) as { turns: { question: string }[] }
    expect(reopened.turns.map((turn) => turn.question).sort()).toEqual(['And what calls it?', 'And who owns it?', 'Who handles orders?'])
  })

  it('still ends the stream, with the answer and a problem, when the chat cannot be saved', async () => {
    await mkdir(join(root, '.docket', '.cache'), { recursive: true })
    await writeFile(join(root, '.docket', '.cache', 'chats'), 'not a directory')
    const asked = await send('POST', '/api/chats/ask', page(), { question: 'Who handles orders?' })
    expect(asked.status).toBe(200)
    const events = lines(asked.text)
    expect(events.some((event) => event.type === 'answer')).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'problem' })
    expect(events.some((event) => event.type === 'done')).toBe(false)
  })

  it('takes a question or a deletion only from its own page', async () => {
    expect((await send('POST', '/api/chats/ask', own(), { question: 'Who?' })).status).toBe(403)
    expect((await send('POST', '/api/chats/ask', page(), { question: ' ' })).status).toBe(400)
    expect((await send('POST', '/api/chats/ask', page(), { question: 'Who?', chat: 'nope' })).status).toBe(404)
    expect((await send('DELETE', '/api/chats/nope', page())).status).toBe(404)
  })
})

describe("docket serve's saved chats", () => {
  let host: Server | undefined
  let access: OntologyAccess | null = null

  afterEach(async () => {
    await new Promise<void>((done) => (host ? host.close(() => done()) : done()))
    host = undefined
  })

  it('keeps chats only for a signed-in asker, never under a shared anonymous one', async () => {
    const handler = readViews({ cwd: root, uiDir: root, ontology: async (_request: IncomingMessage) => access })
    host = createServer((incoming, response) => void handler(incoming, response))
    await new Promise<void>((done) => host?.listen(0, '127.0.0.1', done))
    port = (host.address() as AddressInfo).port

    access = null
    expect((await send('POST', '/api/chats/ask', own(), { question: 'Who handles orders?' })).status).toBe(403)
    expect((await send('GET', '/api/chats', own())).status).toBe(403)
    expect((await send('DELETE', '/api/chats/nope', own())).status).toBe(403)

    access = { propose: false, publish: false, writer: { actor: 'token:ada', label: 'ada via docket serve' } }
    const events = lines((await send('POST', '/api/chats/ask', own(), { question: 'Who handles orders?' })).text)
    expect(events.at(-1)).toMatchObject({ type: 'done' })
    const listed = JSON.parse((await send('GET', '/api/chats', own())).text) as { chats: { id: string }[] }
    expect(listed.chats.map((chat) => chat.id)).toEqual([events[0]?.chat])

    access = null
    expect((await send('GET', `/api/chats/${events[0]?.chat as string}`, own())).status).toBe(403)
  })
})
