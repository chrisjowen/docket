// SPDX-License-Identifier: AGPL-3.0-only
import { deleteChat, listChats, readChat } from '@docket/platform-canonical-store'
import { error } from '@sveltejs/kit'

import { MAX_QUESTION, chosenWorkspaces, facets, type ChatBody } from '$lib/ask/model'
import { askScope, remember } from '$lib/ask/scope'
import { searchAcross, type SearchOutcome } from '$lib/server/ask'
import { askDeps as deps, orgWorkspaces, typeRanks } from '$lib/server/ask-runtime'
import { authoriseAnywhere, type OrgAccess } from '$lib/server/request'
import { inOrg } from '$lib/server/workspace'

/**
 * The Ask page, in the casebook (`/a/{acct}/ask`) or a docket's Chat tab
 * (`/a/{acct}/d/{docket}/ask`), as `chats.overview` answers it: a member's
 * questions to one or more of the org's workspaces, answered by the agent
 * over each docket's MCP tools (`chats.ask`, streamed) and saved as their
 * chats, and the direct search over the same workspaces. The workspaces
 * offered are those the member reaches: their account role's, or the ones
 * they were granted. A Chat tab asks its docket alone and lists only the
 * chats asking it alone. The scope the page remembers is the page's to keep
 * (its cookie); it is handed back here as `remembered`.
 */

export async function askView(access: OrgAccess, userId: string, input: { docket: string | null; params: URLSearchParams; remembered: string | null }) {
  authoriseAnywhere(access, 'read')
  const { params } = input
  const workspaces = await orgWorkspaces(access)
  const slug = input.docket
  const docket = slug ? workspaces.find((workspace) => workspace.slug === slug) : null
  if (slug && !docket) error(404, 'Not found')
  const chatId = params.get('chat')
  const [chats, chat] = await inOrg(
    access,
    async (ctx) => [await listChats(ctx, userId, docket ? { workspaceId: docket.id } : {}), chatId ? await readChat<ChatBody>(ctx, userId, chatId) : null] as const,
  )
  if (chatId && !chat) error(404, 'Not found')
  // A chat asking more than this docket opens in the casebook's Ask, where its scope can be seen.
  const moved = docket && chat && !(chat.workspaceIds.length === 1 && chat.workspaceIds[0] === docket.id) ? chat.id : null

  const all = workspaces.map((workspace) => workspace.slug)
  const named = params.getAll('ws')
  const fromChat = chat ? workspaces.filter((workspace) => chat.workspaceIds.includes(workspace.id)).map((workspace) => workspace.slug) : []

  const selected = chosenWorkspaces(
    workspaces,
    askScope({ all, docket: docket?.slug, named, chat: fromChat, remembered: input.remembered }),
  )
  // The casebook's Ask remembers a scope its address names, so the next visit and New chat keep it.
  const remembered = !docket && named.length ? remember(all, named) : null

  const mode = params.get('mode') === 'search' ? 'search' : 'chat'
  const query = (params.get('q') ?? '').trim().slice(0, MAX_QUESTION)
  const filters = { types: params.getAll('type').filter(Boolean), tags: params.getAll('tag').filter(Boolean) }
  const searching = mode === 'search' && selected.length > 0 && (query !== '' || filters.types.length > 0 || filters.tags.length > 0)
  let search: { result: SearchOutcome | null; facets: SearchOutcome['facets'] } | null = null
  if (mode === 'search') {
    // Read once: the search and the filters' counts both come from the selected workspaces' documents.
    const asking = deps(access, userId)
    const graphs = await asking.graphs(selected)
    const result = searching ? await searchAcross({ ...asking, graphs: async () => graphs }, selected, query, filters) : null
    search = { result, facets: result?.facets ?? facets(selected.flatMap((workspace) => graphs.get(workspace.slug)?.entities ?? [])) }
  }
  return {
    workspaces: workspaces.map(({ slug, name }) => ({ slug, name })),
    slots: await typeRanks(access, workspaces),
    /** The docket a Chat tab asks alone; null in the casebook's Ask. */
    docket: docket ? { slug: docket.slug, name: docket.name } : null,
    selected: selected.map((workspace) => workspace.slug),
    mode,
    chats: chats.map((summary) => ({ id: summary.id, title: summary.title, updatedAt: summary.updatedAt.toISOString() })),
    chat: chat
      ? {
          id: chat.id,
          title: chat.title,
          messages: chat.messages.map((message) => ({ seq: message.seq, role: message.role, body: message.body, at: message.createdAt.toISOString() })),
        }
      : null,
    search: { query, filters, view: params.get('view') === 'graph' ? 'graph' : 'list', result: search?.result ?? null, facets: search?.facets ?? null },
    moved,
    remember: remembered,
  }
}

/** Deletes one of the member's own chats; false when it is not there (or not theirs). */
export async function deleteOwnChat(access: OrgAccess, userId: string, chatId: string, audited: (tx: import('@docket/platform-tenancy').Tx) => Promise<void>): Promise<boolean> {
  authoriseAnywhere(access, 'read')
  return inOrg(access, async (ctx) => {
    const done = await deleteChat(ctx, userId, chatId)
    if (done) await audited(ctx.tx)
    return done
  })
}

export type AskView = Awaited<ReturnType<typeof askView>>
