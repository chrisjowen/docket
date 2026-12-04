import { readFileSync } from 'node:fs'

import { ONTOLOGY_TEMPLATES } from '@chrisjowen/docket'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { STORE_KINDS, TEST_PG_URL, createTestStore, seedWorkspace, type TestStore } from '../../test/postgres.js'
import type { StoreContext, StoreRunner } from '../ports.js'
import type { Writer } from '../write/inputs.js'
import { PUSH_LOCK_PREFIX, postgresStore, pushDocuments } from './index.js'

const SDLC = readFileSync(ONTOLOGY_TEMPLATES.sdlc as string, 'utf8')
const CHECKOUT = 'docket-co-lock'

/** Whether this transaction holds the push lock under `prefix`, for the workspace's checkout. */
async function holds(ctx: StoreContext, prefix: string, workspaceId: string): Promise<boolean> {
  const { rows } = await ctx.tx.query<{ held: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_locks
        WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND objsubid = 1
          AND objid::bigint = (hashtext($1::text || current_schema() || ':' || $2 || ':' || $3)::bigint & 4294967295)
     ) AS held`,
    [prefix, workspaceId, CHECKOUT]
  )
  return rows[0]?.held === true
}

/** The push lock's key: `docket:push:` by default, and a deployment's own prefix where it keeps one. */
describe.skipIf(!TEST_PG_URL).each(STORE_KINDS)('the push lock over $name', (kind) => {
  let org: TestStore
  let workspaceId: string
  const writer = (): Writer => ({ workspaceId, actor: 'token:tom', label: 'tom-agent', channel: 'mcp', requestId: 'req-tom', principal: 'tom' })
  const push = (ctx: StoreContext) =>
    pushDocuments(ctx, writer(), { checkout: CHECKOUT, upsert: [{ path: '.docket/resources/team/one.md', raw: '---\nid: team.one\ntype: team\ntitle: One\n---\n' }], remove: [] }, { dryRun: true })
  const prefixed = (pushLockPrefix: string): StoreRunner => postgresStore({ pool: org.pool, schema: org.schema, codec: org.codec, pushLockPrefix })

  beforeAll(async () => {
    org = await createTestStore(kind)
    workspaceId = await org.as((ctx) => seedWorkspace(ctx, { slug: 'pushes', ontology: SDLC }))
  })
  afterAll(() => org?.drop())

  it('locks a checkout under docket:push: when the store names no prefix', async () => {
    expect(PUSH_LOCK_PREFIX).toBe('docket:push:')
    const held = await org.as(async (ctx) => {
      expect((await push(ctx)).diagnostics).toEqual([])
      return { docket: await holds(ctx, 'docket:push:', workspaceId), cloud: await holds(ctx, 'docket-cloud:push:', workspaceId) }
    })
    expect(held).toEqual({ docket: true, cloud: false })
  })

  it("locks a checkout under the store's own prefix, so a deployment keeps the key it already pushed under", async () => {
    const held = await prefixed('docket-cloud:push:').run(async (ctx) => {
      expect(ctx.pushLockPrefix).toBe('docket-cloud:push:')
      expect((await push(ctx)).diagnostics).toEqual([])
      return { docket: await holds(ctx, 'docket:push:', workspaceId), cloud: await holds(ctx, 'docket-cloud:push:', workspaceId) }
    })
    expect(held).toEqual({ docket: false, cloud: true })
  })

  it('makes a push wait for another holding the same key, and not for one under another prefix', async () => {
    let release = () => undefined as void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let lockedAt = () => undefined as void
    const locked = new Promise<void>((resolve) => {
      lockedAt = resolve
    })
    // The holder takes the push lock alone, as an older server's push takes it first: a whole push would hold its resources' locks too.
    const holder = org.as(async (ctx) => {
      await ctx.tx.query("SELECT pg_advisory_xact_lock(hashtext('docket-cloud:push:' || current_schema() || ':' || $1 || ':' || $2))", [workspaceId, CHECKOUT])
      lockedAt()
      await held
    })
    await locked

    // Another prefix is another key: this push does not wait.
    await org.as(push)
    // The same prefix waits until the holder commits.
    let done = false
    const waiting = prefixed('docket-cloud:push:')
      .run(push)
      .then(() => {
        done = true
      })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(done).toBe(false)
    release()
    await holder
    await waiting
    expect(done).toBe(true)
  })
})
