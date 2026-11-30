<script lang="ts">
  import { onMount } from 'svelte'
  import DocumentView from '$lib/documents/document-view.svelte'
  import DocumentsList from '$lib/documents/documents-list.svelte'
  import type { DocumentDetail, DocumentsList as Listed } from '$lib/documents/types'
  import { getNav } from '$lib/nav.svelte.js'
  import { pageSender, refusal } from '$lib/schema-client.js'
  import { getWorkspace } from '$lib/workspace.svelte.js'

  /**
   * The Documents view: Docket Cloud's Documents tab over the project's own
   * files - every canonical document with what the validator says of it, one
   * document's text and its revisions from git, importing docket Markdown
   * files and retiring one. Served by docket open and docket serve at
   * /api/documents; the document shown is kept in memory, so it works the
   * same inside Wheelhouse.
   */
  const workspace = getWorkspace()
  const nav = getNav()
  const send = pageSender(workspace.api, '/api/documents')

  type Row = { path: string; resource_id: string; resource_type: string; title: string | null; origin: string; revision: number; created_by: string; diagnostics: { severity: string; code: string; message: string }[] }
  let listed = $state<Listed | null>(null)
  let opened = $state<{ path: string; rev: number | null } | null>(null)
  let detail = $state<DocumentDetail | null>(null)
  let problem = $state<string | null>(null)

  async function loadList(): Promise<void> {
    try {
      const body = await send<{ documents: Row[]; limit: number | null; head: { number: number } | null; write: boolean }>('GET', '')
      listed = {
        documents: body.documents.map((row) => ({
          path: row.path,
          resourceId: row.resource_id,
          resourceType: row.resource_type,
          title: row.title,
          origin: row.origin,
          revision: row.revision,
          createdBy: row.created_by,
          diagnostics: row.diagnostics
        })),
        limit: body.limit,
        head: body.head,
        write: body.write
      }
      problem = null
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : String(cause)
    }
  }

  async function open(path: string, rev: number | null = null): Promise<void> {
    opened = { path, rev }
    const query = new URLSearchParams({ path })
    if (rev !== null) query.set('rev', String(rev))
    try {
      const body = await send<{
        document: { path: string; resource_id: string; resource_type: string; title: string | null; origin: string; origin_ref: string | null; revision: number; created_by: string; created_at: string }
        shown: DocumentDetail['shown']
        revisions: { revision: number; created_by: string; created_at: string }[]
      }>('GET', `/one?${query}`)
      detail = {
        document: {
          path: body.document.path,
          resourceId: body.document.resource_id,
          resourceType: body.document.resource_type,
          title: body.document.title,
          origin: body.document.origin,
          originRef: body.document.origin_ref,
          revision: body.document.revision,
          createdBy: body.document.created_by,
          createdAt: body.document.created_at
        },
        shown: body.shown,
        revisions: body.revisions.map((revision) => ({ revision: revision.revision, createdBy: revision.created_by, createdAt: revision.created_at }))
      }
      problem = null
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : String(cause)
    }
  }

  onMount(() => {
    void loadList()
  })

  async function onimport(files: File[]) {
    try {
      const done = await send<{ written: string[]; unchanged: number; problems: string[] }>('POST', '', {
        files: await Promise.all(files.map(async (file) => ({ name: file.name, text: await file.text() })))
      })
      await loadList()
      void workspace.load()
      const flash = [done.written.length ? `Wrote ${done.written.length} document${done.written.length === 1 ? '' : 's'}.` : '', done.unchanged ? `${done.unchanged} unchanged.` : '']
        .filter(Boolean)
        .join(' ')
      return done.problems.length ? { problem: done.problems.join('\n'), flash } : { flash: flash || 'Nothing to write.' }
    } catch (cause) {
      const outcome = refusal(cause)
      return { problem: outcome.ok ? 'That could not be done.' : outcome.problem }
    }
  }

  async function onretire(path: string) {
    try {
      const done = await send<{ resource_id: string }>('DELETE', `/one?${new URLSearchParams({ path })}`)
      await loadList()
      void workspace.load()
      return { flash: `Retired ${done.resource_id}. Git keeps its history.` }
    } catch (cause) {
      const outcome = refusal(cause)
      return { problem: outcome.ok ? 'That could not be done.' : outcome.problem }
    }
  }
</script>

<div class="h-full min-h-0 overflow-y-auto">
  <div class="schema-page documents-page mx-auto max-w-6xl px-4 py-5 sm:px-6">
    {#if problem}<p class="alert" role="alert">{problem}</p>{/if}
    {#if opened && detail}
      <DocumentView
        data={detail}
        links={{ list: () => null, record: () => null, revision: () => null }}
        onback={() => {
          opened = null
          detail = null
        }}
        onrecord={(id) => {
          void nav.go('browse').then(() => workspace.select(id, { focus: true }))
        }}
        onrevision={(rev) => {
          if (opened) void open(opened.path, rev)
        }}
      />
    {:else if listed}
      <h1 class="title">Documents</h1>
      <DocumentsList
        data={listed}
        lede="The project's canonical documents: docket Markdown files in the repository, each revision kept by git."
        importNote="Each file is written beside the project's other documents of its type, from its frontmatter. A record already on file is written over in its place."
        links={{ document: () => null }}
        onopen={(path) => void open(path)}
        {onimport}
        {onretire}
      />
    {:else if !problem}
      <p class="muted">Reading the documents…</p>
    {/if}
  </div>
</div>

<style>
  .title {
    font-size: 2rem;
    margin: 0 0 0.4rem;
  }
</style>
