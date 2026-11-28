import { z } from 'zod'

import { docket, op, withDocket } from './define.js'

/**
 * A docket's Repos tab (§14.1, §18 "Repos"): the GitHub repositories it syncs
 * from - their last sync and commit, the pushes and exports they made - and
 * connecting one, syncing it again, opening export PRs and disconnecting it.
 * Everyone who reads the docket reads them; whoever may change settings on
 * it changes them. Installing the GitHub App happens on github.com: the tab
 * links there through the server (`…/d/{docket}/repos/install`).
 */

const timestamp = z.iso.datetime({ offset: true })
const connection = withDocket({ id: z.string().min(1).max(100) })

/** The Repos tab, as it shows it (`repos.overview`, in the page's own shape). */
export const ReposOverview = z.object({
  /** Whether the caller may connect, sync, export and disconnect (Change settings on the docket). */
  manage: z.boolean(),
  /** Whether this server has a GitHub App to sync through. */
  configured: z.boolean(),
  installations: z.array(z.object({ id: z.number().int(), account: z.string(), state: z.enum(['active', 'suspended', 'uninstalled']) })),
  /** What each live installation can read, for the connect form; for whoever manages, and an error where GitHub did not answer. */
  available: z.array(
    z.object({
      installationId: z.number().int(),
      account: z.string(),
      repos: z.array(z.object({ id: z.number().int(), fullName: z.string(), defaultBranch: z.string(), private: z.boolean() }).loose()),
      error: z.string().nullable(),
    }),
  ),
  connections: z.array(
    z.object({
      id: z.string(),
      repo: z.string(),
      branch: z.string(),
      path: z.string(),
      exportEnabled: z.boolean(),
      lastSyncSha: z.string().nullable(),
      lastSyncAt: timestamp.nullable(),
      lastSyncError: z.string().nullable(),
      /** Why its pushes are not synced, when they are not (its installation suspended or gone). */
      blocked: z.string().nullable(),
      syncing: z.boolean().nullable(),
      exporting: z.boolean().nullable(),
      files: z.number().int(),
      lastExport: z.object({ url: z.string(), number: z.number().int(), documents: z.number().int(), at: timestamp }).nullable(),
      exportError: z.string().nullable(),
    }),
  ),
  /** The latest pushes and exports, newest first. */
  ingests: z.array(
    z.object({
      id: z.string(),
      at: timestamp,
      actor: z.string(),
      channel: z.string(),
      repository: z.string().nullable(),
      commit: z.string().nullable(),
      upserted: z.number().int(),
      retired: z.number().int(),
      exported: z.number().int(),
      documents: z.array(z.object({ path: z.string(), resourceId: z.string(), change: z.enum(['upserted', 'retired', 'exported', 'adopted']) })),
      notices: z.array(z.string()),
      outcome: z.string(),
      /** The ontology draft a push proposed, when it did. */
      draftId: z.string().nullable(),
    }),
  ),
  /** Ontology changes a repo proposed, as drafts. */
  proposed: z.array(z.object({ id: z.string(), message: z.string().nullable(), classification: z.string().nullable(), createdAt: timestamp })),
})

const Connected = z.object({ id: z.string(), repo: z.string(), branch: z.string(), path: z.string(), export_enabled: z.boolean() })

const needs = { capability: 'settings', on: 'docket', text: 'Change settings on the docket' } as const

export const REPO_OPERATIONS = [
  op({
    id: 'repos.overview',
    method: 'GET',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/repos/overview',
    tag: 'Repos',
    summary: "A docket's Repos tab: its connections, the account's GitHub App installations and what they can read, and the latest pushes and exports.",
    params: docket,
    needs: { capability: 'read', on: 'docket', text: 'Read and ask on the docket; Change settings on it to see what can be connected' },
    response: ReposOverview,
    status: 200,
  }),
  op({
    id: 'repos.connect',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/repos',
    tag: 'Repos',
    summary: "Connects a repo the account's GitHub App installation can read, and queues its first import.",
    params: docket,
    body: z.object({
      installation: z.number().int().positive(),
      repo: z.number().int().positive().describe("The repo's GitHub id, from `repos.overview`'s `available`"),
      branch: z.string().max(200).optional().describe('Default: the repo’s default branch'),
      path: z.string().max(300).optional().describe('Where the docket’s documents live in it (default `.docket/`)'),
    }),
    needs,
    response: Connected,
    status: 201,
  }),
  op({
    id: 'repos.sync',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/repos/{id}/sync',
    tag: 'Repos',
    summary: 'Queues a full sync of a connection now: every file, not only the changed ones.',
    params: connection,
    needs,
    response: null,
    status: 204,
  }),
  op({
    id: 'repos.update',
    method: 'PATCH',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/repos/{id}',
    tag: 'Repos',
    summary: 'Turns export PRs on or off for a connection.',
    params: connection,
    body: z.object({ export_enabled: z.boolean() }),
    needs,
    response: Connected,
    status: 200,
  }),
  op({
    id: 'repos.export',
    method: 'POST',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/repos/{id}/export',
    tag: 'Repos',
    summary: 'Queues an export PR of what the docket knows against the connected branch; export PRs must be on.',
    params: connection,
    needs,
    response: null,
    status: 204,
  }),
  op({
    id: 'repos.disconnect',
    method: 'DELETE',
    path: '/api/v1/accounts/{acct}/dockets/{docket}/repos/{id}',
    tag: 'Repos',
    summary: 'Disconnects a repo: its pushes stop syncing; its documents stay until retired.',
    params: connection,
    needs,
    response: null,
    status: 204,
  }),
] as const
