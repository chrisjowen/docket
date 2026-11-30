import { execFileSync } from 'node:child_process'
import { request } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { init } from '../commands/init.js'
import { localTools } from '../mcp/local/tools.js'
import { createMcpServer } from '../mcp/server.js'
import { startUiServer, type UiServer } from './server.js'

/*
 * The Activity page's API: what the project already records, read back as
 * one feed - commits of the docket's root by their authors, the files not
 * yet committed, ontology versions published and supersede proposals made
 * and decided - newest first.
 */

const doc = (id: string, type: string, title: string) => `---\nid: ${id}\ntype: ${type}\ntitle: ${title}\n---\n\n${title}.\n`

let root: string
let server: UiServer | undefined
let port = 0

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
const gitAt = (at: string, ...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } })

interface Feed {
  events: { id: string; channel: string; action: string; actor: string; summary: string | null; documents: { path: string; change: string }[]; resourceId: string | null; ontology: { number: number } | null }[]
  actors: string[]
  channels: string[]
}

const feed = (): Promise<{ status: number; body: Feed }> =>
  new Promise((done, fail) => {
    const call = request({ host: '127.0.0.1', port, method: 'GET', path: '/api/activity', headers: { host: `127.0.0.1:${port}` } }, (response) => {
      let text = ''
      response.on('data', (chunk: Buffer) => (text += chunk.toString()))
      response.on('end', () => done({ status: response.statusCode ?? 0, body: JSON.parse(text) as Feed }))
    })
    call.on('error', fail)
    call.end()
  })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'docket-activity-api-'))
  git('init', '-q')
  git('config', 'user.email', 'ada@example.com')
  git('config', 'user.name', 'Ada')
  await init({ cwd: root })
  await mkdir(join(root, '.docket', 'teams'), { recursive: true })
  await writeFile(join(root, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments'))
  await writeFile(join(root, '.docket', 'teams', 'money.md'), doc('team.money', 'team', 'Money'))
  git('add', '-A')
  git('commit', '-qm', 'Add the payments teams')
  server = await startUiServer({ cwd: root, uiDir: root, port: 0, ui: false })
  port = server.port
})

afterEach(async () => {
  await server?.close()
  server = undefined
  await rm(root, { recursive: true, force: true })
})

describe("docket open's Activity API", () => {
  it('lists the commits of the docket by their authors, with the documents each touched', async () => {
    const { status, body } = await feed()
    expect(status).toBe(200)
    const commit = body.events.find((event) => event.action === 'commit')
    expect(commit).toMatchObject({ channel: 'repo', actor: 'Ada', summary: 'Add the payments teams' })
    expect(commit?.documents).toEqual(expect.arrayContaining([{ path: '.docket/teams/payments.md', change: 'added' }]))
    expect(body.actors).toContain('Ada')
  })

  it('puts the files not yet committed on top as one entry, and adds proposals and decisions as they are recorded', async () => {
    await writeFile(join(root, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments and refunds'))
    const mcp = createMcpServer({ cwd: root, tools: localTools({ cwd: root, ask: false }) })
    await mcp.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'docket_supersede', arguments: { id: 'team.payments', by: 'team.money', reason: 'Renamed.', evidence: [{ source: 'conversation', note: 'Said so.' }] } }
    })
    const { body } = await feed()
    const [first] = body.events
    expect(first).toMatchObject({ id: 'uncommitted', actor: 'Not yet committed' })
    expect(first?.documents).toEqual(expect.arrayContaining([{ path: '.docket/teams/payments.md', change: 'changed' }, { path: '.docket/supersessions.yaml', change: 'added' }]))
    expect(body.events.find((event) => event.action === 'supersede')).toMatchObject({ channel: 'recorded', resourceId: 'team.payments' })
  })

  it('orders events by the instant they happened, whatever time zone each was recorded in', async () => {
    await writeFile(join(root, '.docket', 'teams', 'money.md'), doc('team.money', 'team', 'Money and treasury'))
    git('add', '-A')
    // 07:00 UTC, written in its author's +08:00.
    gitAt('2026-11-30T15:00:00+08:00', 'commit', '-qm', 'Rename money')
    await writeFile(
      join(root, '.docket', 'ontology-history.yaml'),
      'versions:\n  - version: 2\n    revision: r2\n    publishedAt: "2026-11-30T09:00:00.000Z"\n    publishedBy: Grace\n    message: Add teams\n    classification: additive\n'
    )
    const { body } = await feed()
    const order = body.events.map((event) => event.summary).filter((summary) => summary === 'Rename money' || summary === 'Add teams')
    expect(order).toEqual(['Add teams', 'Rename money'])
  })

  it('reads a project that is not a git repository, with no commits to show', async () => {
    await rm(join(root, '.git'), { recursive: true, force: true })
    const { status, body } = await feed()
    expect(status).toBe(200)
    expect(body.events.filter((event) => event.channel === 'repo')).toEqual([])
  })
})
