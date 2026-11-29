// SPDX-License-Identifier: AGPL-3.0-only
import { hashContent } from '@chrisjowen/docket'
import { LIMITS, configureLimits } from '@docket/platform-tenancy'
import { TEST_PG_URL } from '@docket/platform-tenancy/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { insertWorkspace, putDocument, pushDocuments, readDocument } from './index.js'
import { createTestOrg, readFixture, type Fixture, type TestOrg } from './testing.js'

const note = (id: string) => `---
id: team.${id}
type: team
title: Team ${id}
---
Team ${id}.
`

// The documents a docket may hold (DOCKET_DOCUMENTS_PER_DOCKET; 1,000 for a free account): what it holds already stays, and a
// new document past the limit is refused, in plain words, whether it is written one at a time or pushed.
describe.skipIf(!TEST_PG_URL)('the documents a docket may hold', () => {
  let org: TestOrg
  let fixture: Fixture
  let workspaceId: string
  let held: number

  beforeAll(async () => {
    org = await createTestOrg()
    fixture = await readFixture()
    workspaceId = await org.withOrg(async (ctx) => {
      const workspace = await insertWorkspace(ctx.tx, { name: 'Platform', slug: 'platform', createdBy: org.userId })
      await ctx.tx.query(
        `INSERT INTO ontology_versions (workspace_id, number, status, yaml, yaml_hash, source, author, published_at, published_by)
         VALUES ($1, 1, 'published', $2, $3, 'import', $4, now(), $4)`,
        [workspace.id, fixture.ontology, hashContent(fixture.ontology), org.userId],
      )
      for (const document of fixture.documents) {
        await putDocument(ctx, { workspaceId: workspace.id, ...document, origin: 'repo', originRef: 'conn1:.docket', actor: 'system:repo-sync' })
      }
      return workspace.id
    })
    held = fixture.documents.length
  })
  afterAll(() => {
    configureLimits({})
    return org?.drop()
  })

  it('is 1,000 documents for a free account, and 10,000 unless the operator sets it', () => {
    configureLimits({ DOCKET_DOCUMENTS_PER_DOCKET: '1000' })
    expect(LIMITS.documentsPerWorkspace).toBe(1000)
    configureLimits({})
    expect(LIMITS.documentsPerWorkspace).toBe(10_000)
  })

  it('refuses a new document past the limit, saying so plainly, and keeps every document a docket already past it holds', async () => {
    // The docket already holds more than the limit allows: everything stays, and an existing document still changes.
    configureLimits({ DOCKET_DOCUMENTS_PER_DOCKET: String(held - 1) })
    const first = fixture.documents[0]!
    expect(await org.withOrg((ctx) => readDocument(ctx, workspaceId, first.path))).toMatchObject({ revision: 1 })
    const changed = await org.withOrg((ctx) =>
      putDocument(ctx, { workspaceId, path: first.path, raw: `${first.raw}\nOne more line.\n`, origin: 'repo', originRef: 'conn1:.docket', actor: 'system:repo-sync' }),
    )
    expect(changed).toMatchObject({ changed: true, document: { revision: 2 } })

    // Something new is refused, with which limit and what makes room.
    await expect(
      org.withOrg((ctx) => putDocument(ctx, { workspaceId, path: '.docket/resources/team/late.md', raw: note('late'), origin: 'cloud', actor: 'user:u1' })),
    ).rejects.toMatchObject({ code: 'limit', message: `This docket is at its limit of ${(held - 1).toLocaleString('en-US')} documents. Retire some to make room for more.` })
  })

  it('refuses a push that would take a docket past the limit, with the same words', async () => {
    configureLimits({ DOCKET_DOCUMENTS_PER_DOCKET: String(held) })
    const result = await org.withOrg((ctx) =>
      pushDocuments(
        ctx,
        { workspaceId, actor: 'oauth:docket-cli/user:u1', label: 'docket-cli via alice (oauth)', channel: 'cli', requestId: 'req-limit' },
        { checkout: 'docket-platform-0123456789ab', upsert: [{ path: '.docket/resources/team/pushed.md', raw: note('pushed') }], remove: [] },
        { dryRun: false },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'document-limit', message: `This docket is at its limit of ${held.toLocaleString('en-US')} documents. Retire some to make room for more.` }),
    )
    expect(await org.withOrg((ctx) => readDocument(ctx, workspaceId, '.docket/resources/team/pushed.md'))).toBeNull()
  })
})
