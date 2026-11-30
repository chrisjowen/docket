import { execFileSync } from 'node:child_process'
import { request } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { init } from '../commands/init.js'
import { SESSION_HEADER, startUiServer, type UiServer } from './server.js'
import type { UiSession } from './types.js'

/*
 * The Documents page's API: a project's canonical documents, what the
 * validator says of each, one document's text and its revisions from git,
 * importing docket Markdown files and retiring one - only from the page.
 */

const doc = (id: string, type: string, title: string, extra = '') => `---\nid: ${id}\ntype: ${type}\ntitle: ${title}\n${extra}---\n\n${title}.\n`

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
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })

interface Listed {
  documents: { path: string; resource_id: string; resource_type: string; title: string | null; revision: number; created_by: string; diagnostics: { severity: string; code: string }[] }[]
  head: { number: number } | null
  write: boolean
}

interface One {
  document: { path: string; resource_id: string; revision: number }
  shown: { revision: number; current: boolean; frontmatter: string | null; body: string; error: string | null }
  revisions: { revision: number; created_by: string }[]
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'docket-documents-api-'))
  git('init', '-q')
  git('config', 'user.email', 'ada@example.com')
  git('config', 'user.name', 'Ada')
  await init({ cwd: root })
  await mkdir(join(root, '.docket', 'teams'), { recursive: true })
  await writeFile(join(root, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments'))
  await writeFile(join(root, '.docket', 'teams', 'odd.md'), doc('team.odd', 'nonsense', 'Odd'))
  git('add', '-A')
  git('commit', '-qm', 'first')
  server = await startUiServer({ cwd: root, uiDir: root, port: 0, ui: false })
  port = server.port
  token = ((await send('GET', '/api/session', own())).body as UiSession).token
})

afterEach(async () => {
  await server?.close()
  server = undefined
  await rm(root, { recursive: true, force: true })
})

describe("docket open's Documents API", () => {
  it('lists every document with what the validator says of it', async () => {
    const listed = (await send('GET', '/api/documents', own())).body as Listed
    expect(listed.write).toBe(true)
    expect(listed.head?.number).toBe(1)
    const payments = listed.documents.find((each) => each.resource_id === 'team.payments')
    expect(payments).toMatchObject({ path: '.docket/teams/payments.md', resource_type: 'team', title: 'Payments', revision: 1, created_by: 'Ada', diagnostics: [] })
    // A type the ontology does not know is the validator's finding on that document.
    const odd = listed.documents.find((each) => each.resource_id === 'team.odd')
    expect(odd?.diagnostics.map((each) => each.code)).toContain('unknown-type')
  })

  it("shows one document's text and its revisions: each commit, then the file as it is now", async () => {
    await writeFile(join(root, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments', 'tags: [money]\n'))
    git('commit', '-qam', 'second')
    await writeFile(join(root, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments and refunds'))
    const one = (await send('GET', '/api/documents/one?path=.docket/teams/payments.md', own())).body as One
    expect(one.document).toMatchObject({ resource_id: 'team.payments', revision: 3 })
    expect(one.revisions.map((each) => each.revision)).toEqual([3, 2, 1])
    expect(one.shown).toMatchObject({ revision: 3, current: true, error: null })
    expect(one.shown.frontmatter).toContain('title: Payments and refunds')
    expect(one.shown.body.trim()).toBe('Payments and refunds.')

    const second = (await send('GET', '/api/documents/one?path=.docket/teams/payments.md&rev=2', own())).body as One
    expect(second.shown).toMatchObject({ revision: 2, current: false })
    expect(second.shown.frontmatter).toContain('tags: [money]')
    expect((await send('GET', '/api/documents/one?path=.docket/teams/payments.md&rev=9', own())).status).toBe(404)
    expect((await send('GET', '/api/documents/one?path=.docket/nowhere.md', own())).status).toBe(404)
  })

  it('imports docket files where their records live, leaves an unchanged one alone and says why a file was refused', async () => {
    const imported = await send('POST', '/api/documents', page(), {
      files: [
        { name: 'money.md', text: doc('team.money', 'team', 'Money') },
        { name: 'payments.md', text: doc('team.payments', 'team', 'Payments') },
        { name: 'broken.md', text: 'no frontmatter here' }
      ]
    })
    expect(imported.status, JSON.stringify(imported.body)).toBe(200)
    const outcome = imported.body as { written: string[]; unchanged: number; problems: string[] }
    expect(outcome.written).toEqual(['team.money'])
    expect(outcome.unchanged).toBe(1)
    expect(outcome.problems).toHaveLength(1)
    expect(outcome.problems[0]).toMatch(/^broken\.md: /)
    // Beside the project's other documents of its type.
    expect(await readFile(join(root, '.docket', 'teams', 'money.md'), 'utf8')).toContain('id: team.money')
  })

  it('counts an uncommitted edit as a revision in the list, as the document itself does', async () => {
    await writeFile(join(root, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments and refunds'))
    const listed = (await send('GET', '/api/documents', own())).body as Listed
    const one = (await send('GET', '/api/documents/one?path=.docket/teams/payments.md', own())).body as One
    expect(one.document.revision).toBe(2)
    expect(listed.documents.find((each) => each.resource_id === 'team.payments')?.revision).toBe(2)
    expect(listed.documents.find((each) => each.resource_id === 'team.odd')?.revision).toBe(1)
  })

  it("never writes a new record over another record's file, nor twice for one id in a batch", async () => {
    const imported = await send('POST', '/api/documents', page(), {
      files: [
        { name: 'shouty.md', text: doc('team.Payments', 'team', 'Shouty') },
        { name: 'new-1.md', text: doc('team.fresh', 'team', 'Fresh one') },
        { name: 'new-2.md', text: doc('team.fresh', 'team', 'Fresh two') }
      ]
    })
    const outcome = imported.body as { written: string[]; problems: string[] }
    expect(outcome.problems).toEqual([])
    expect(outcome.written).toEqual(['team.Payments', 'team.fresh'])
    expect(await readFile(join(root, '.docket', 'teams', 'payments.md'), 'utf8')).toContain('id: team.payments\n')
    expect(await readFile(join(root, '.docket', 'teams', 'payments-2.md'), 'utf8')).toContain('id: team.Payments')
    expect(await readFile(join(root, '.docket', 'teams', 'fresh.md'), 'utf8')).toContain('title: Fresh two')
    expect(existsSync(join(root, '.docket', 'teams', 'fresh-2.md'))).toBe(false)
  })

  it('does not count the commit that retired a document as one of its revisions', async () => {
    expect((await send('DELETE', '/api/documents/one?path=.docket/teams/payments.md', page())).status).toBe(200)
    git('commit', '-qam', 'retire')
    await writeFile(join(root, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments again'))
    git('add', '-A')
    git('commit', '-qm', 'back')
    const listed = (await send('GET', '/api/documents', own())).body as Listed
    expect(listed.documents.find((each) => each.resource_id === 'team.payments')).toMatchObject({ path: '.docket/teams/payments.md', revision: 2 })
    const one = (await send('GET', '/api/documents/one?path=.docket/teams/payments.md', own())).body as One
    expect(one.revisions.map((each) => each.revision)).toEqual([2, 1])
    const first = (await send('GET', '/api/documents/one?path=.docket/teams/payments.md&rev=1', own())).body as One
    expect(first.shown).toMatchObject({ revision: 1, error: null })
    expect(first.shown.frontmatter).toMatch(/^title: Payments$/m)
  })

  it('counts a retired document brought back unchanged and uncommitted the same in list and view', async () => {
    expect((await send('DELETE', '/api/documents/one?path=.docket/teams/payments.md', page())).status).toBe(200)
    git('commit', '-qam', 'retire')
    await writeFile(join(root, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments'))
    const listed = (await send('GET', '/api/documents', own())).body as Listed
    const one = (await send('GET', '/api/documents/one?path=.docket/teams/payments.md', own())).body as One
    expect(one.document.revision).toBe(2)
    expect(listed.documents.find((each) => each.resource_id === 'team.payments')?.revision).toBe(2)
  })

  it('reads git history when the project is a folder inside its repository', async () => {
    await server?.close()
    const outer = await mkdtemp(join(tmpdir(), 'docket-documents-mono-'))
    try {
      const project = join(outer, 'packages', 'foo')
      await mkdir(join(project, '.docket', 'teams'), { recursive: true })
      const inOuter = (...args: string[]) => execFileSync('git', args, { cwd: outer, stdio: 'pipe' })
      inOuter('init', '-q')
      inOuter('config', 'user.email', 'ada@example.com')
      inOuter('config', 'user.name', 'Ada')
      await init({ cwd: project })
      await writeFile(join(project, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments'))
      inOuter('add', '-A')
      inOuter('commit', '-qm', 'first')
      await writeFile(join(project, '.docket', 'teams', 'payments.md'), doc('team.payments', 'team', 'Payments', 'tags: [money]\n'))
      inOuter('commit', '-qam', 'second')
      server = await startUiServer({ cwd: project, uiDir: project, port: 0, ui: false })
      port = server.port
      const listed = (await send('GET', '/api/documents', own())).body as Listed
      expect(listed.documents.find((each) => each.resource_id === 'team.payments')).toMatchObject({ revision: 2, created_by: 'Ada' })
      const one = (await send('GET', '/api/documents/one?path=.docket/teams/payments.md', own())).body as One
      expect(one.revisions.map((each) => each.revision)).toEqual([2, 1])
      const first = (await send('GET', '/api/documents/one?path=.docket/teams/payments.md&rev=1', own())).body as One
      expect(first.shown).toMatchObject({ revision: 1, current: false, error: null })
      expect(first.shown.frontmatter).not.toContain('tags')
    } finally {
      await server?.close()
      server = undefined
      await rm(outer, { recursive: true, force: true })
    }
  })

  it('retires a document, and takes changes only from its own page', async () => {
    expect((await send('DELETE', '/api/documents/one?path=.docket/teams/payments.md', own())).status).toBe(403)
    expect((await send('POST', '/api/documents', { ...page(), origin: 'http://evil.example' }, { files: [{ name: 'a.md', text: 'x' }] })).status).toBe(403)
    const retired = await send('DELETE', '/api/documents/one?path=.docket/teams/payments.md', page())
    expect(retired.body).toEqual({ path: '.docket/teams/payments.md', resource_id: 'team.payments' })
    expect(existsSync(join(root, '.docket', 'teams', 'payments.md'))).toBe(false)
    expect((await send('POST', '/api/documents', page(), { files: [] })).status).toBe(400)
  })
})
