<script lang="ts">
  import '$lib/schema/schema.css'
  import { onMount } from 'svelte'
  import Download from '@lucide/svelte/icons/download'
  import FileUp from '@lucide/svelte/icons/file-up'
  import GitBranch from '@lucide/svelte/icons/git-branch'
  import History from '@lucide/svelte/icons/history'
  import Undo2 from '@lucide/svelte/icons/undo-2'
  import type { Place, SchemaClient } from '$lib/schema/client'
  import SchemaEditor from '$lib/schema/schema-editor.svelte'
  import { ontologyApi, refusal, schemaClient, type OntologyVersion, type OntologyView } from '$lib/schema-client.js'
  import { getWorkspace } from '$lib/workspace.svelte.js'

  /**
   * The Schema view: Docket Cloud's Schema tab and its history over the
   * project's own ontology - the published head, its drafts, the editor that
   * checks every change against every document before it is published, and
   * every version published, to diff, export and roll back to. Served by
   * docket open and docket serve at /api/ontology.
   */
  const workspace = getWorkspace()
  const ontology = ontologyApi(workspace.api)

  let view = $state<'editor' | 'history'>('editor')
  let draftId = $state<string | null>(null)
  let data = $state<OntologyView | null>(null)
  let versions = $state<OntologyVersion[] | null>(null)
  let flash = $state<string | null>(null)
  let problem = $state<string | null>(null)
  let loading = $state(true)
  let place = $state<Place>({})
  let from = $state('head')
  let pasted = $state('')
  let file = $state<FileList | null>(null)
  let busy = $state(false)

  async function load(): Promise<void> {
    try {
      data = await ontology.view(draftId)
      // A draft published or discarded elsewhere is gone: show the head.
      if (draftId && !data.draft) draftId = null
      problem = null
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : String(cause)
    } finally {
      loading = false
    }
  }

  async function loadVersions(): Promise<void> {
    try {
      versions = (await ontology.versions()).versions
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : String(cause)
    }
  }

  onMount(() => {
    void load()
  })

  async function openDraft(id: string | null): Promise<void> {
    draftId = id
    place = {}
    view = 'editor'
    await load()
  }

  async function change(run: () => Promise<void>): Promise<void> {
    busy = true
    flash = null
    try {
      await run()
      problem = null
    } catch (cause) {
      const outcome = refusal(cause)
      problem = outcome.ok ? null : outcome.problem
    } finally {
      busy = false
    }
  }

  const startDraft = () =>
    change(async () => {
      const { id } = await ontology.createDraft({ from })
      await openDraft(id)
    })

  const importDraft = () =>
    change(async () => {
      const chosen = file?.[0]
      const yaml = chosen ? await chosen.text() : pasted
      if (!yaml.trim()) throw new Error('Choose an entities.yaml file, or paste one.')
      const { id } = await ontology.createDraft({ yaml })
      pasted = ''
      file = null
      await openDraft(id)
    })

  async function showHistory(): Promise<void> {
    view = 'history'
    await loadVersions()
  }

  /** A version as entities.yaml, saved as a file. */
  async function download(version?: number): Promise<void> {
    try {
      const { yaml, filename } = await ontology.exported(version)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([yaml], { type: 'application/yaml' }))
      link.download = filename
      link.click()
      URL.revokeObjectURL(link.href)
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : String(cause)
    }
  }

  const rollback = (number: number) =>
    change(async () => {
      const head = versions?.[0]?.number ?? data?.head?.number ?? 0
      const done = await ontology.rollback(number, head)
      flash = `Published v${done.number}, the same as v${number}.`
      await Promise.all([load(), loadVersions(), workspace.load()])
    })

  const openVersion = (number: number) =>
    change(async () => {
      const { id } = await ontology.createDraft({ from: `v${number}` })
      await openDraft(id)
    })

  /** What the editor calls: the draft's, or nothing for the head, which it shows read-only. */
  const client = $derived.by((): SchemaClient => {
    if (draftId) {
      return schemaClient(ontology, draftId, {
        saved: () => load(),
        discarded: async () => {
          flash = 'Draft discarded.'
          await openDraft(null)
        },
        published: async (number) => {
          flash = `Published v${number}.`
          draftId = null
          view = 'history'
          await Promise.all([load(), loadVersions(), workspace.load()])
        }
      })
    }
    const none = async () => ({ ok: false as const, problem: 'Start a draft to change the schema.' })
    return { check: async () => ({ ok: false }), convert: async () => ({ ok: false }), score: null, save: none, discard: none, publish: none }
  })

  const otherDrafts = $derived(data ? data.drafts.filter((draft) => draft.id !== data?.draft?.id) : [])
  const describe = (source: string) =>
    source.startsWith('template:') ? `the ${source.slice(9)} template` : source.startsWith('rollback:') ? source.slice(9) : source === 'import' ? 'an import' : source === 'mcp' ? 'an MCP client' : 'the head'
  const describeSource = (source: string) =>
    source.startsWith('template:')
      ? `from the ${source.slice(9)} template`
      : source.startsWith('rollback:')
        ? `back to ${source.slice(9)}`
        : source === 'import'
          ? 'imported'
          : source === 'file'
            ? 'the ontology file'
            : 'edited'
  const headNumber = $derived(versions?.[0]?.number ?? 0)
</script>

<div class="h-full min-h-0 overflow-y-auto">
  <div class="schema-page mx-auto max-w-6xl px-4 py-5 sm:px-6">
    {#if view === 'history'}
      <div class="head">
        <div>
          <h1 class="history-title"><History size={24} aria-hidden="true" /> Ontology history</h1>
          <p class="muted">Every published version of the ontology. Versions are never rewritten: a rollback publishes a new one.</p>
        </div>
        <button class="button" type="button" onclick={() => (view = 'editor')}>Back to the editor</button>
      </div>

      {#if flash}<p class="flash" role="status">{flash}</p>{/if}
      {#if problem}<p class="alert" role="alert">{problem}</p>{/if}

      {#if versions === null}
        <p class="muted">Reading the history…</p>
      {:else if versions.length === 0}
        <p class="muted">Nothing is published yet.</p>
      {:else}
        <ol class="versions">
          {#each versions as version (version.number)}
            <li class="card" data-version={version.number}>
              <div class="title">
                <strong class="number">v{version.number}</strong>
                {#if version.number === headNumber}<span class="badge owner">head</span>{/if}
                <span class="badge {version.classification}">{version.classification}</span>
                <span class="message">{version.message ?? describeSource(version.source)}</span>
                <span class="muted small">{version.published_by}{#if version.published_at} · {version.published_at.slice(0, 16).replace('T', ' ')}{/if}</span>
              </div>
              {#if version.changes.length}
                <ul class="changes" aria-label="Changes in v{version.number}">
                  {#each version.changes as entry, i (i)}
                    <li class="op-{entry.op === '+' ? 'add' : entry.op === '-' ? 'remove' : 'change'}">
                      <span class="op" aria-hidden="true">{entry.op === '-' ? '−' : entry.op}</span>
                      {entry.text.replace(/`/g, '')}
                    </li>
                  {/each}
                </ul>
              {:else if version.kept && version.diffable !== false}
                <p class="muted small">No structural change.</p>
              {:else if version.kept}
                <p class="muted small">The version before it is in git's history of the ontology file, not kept here, so there is no diff to show.</p>
              {:else}
                <p class="muted small">Its text is in git's history of the ontology file, not kept here.</p>
              {/if}
              {#if version.migration.length}<p class="small">Migration: <span class="mono">{version.migration.join(', ')}</span></p>{/if}
              {#if version.dispositions.length}<p class="small">Dispositions: <span class="mono">{version.dispositions.join(', ')}</span></p>{/if}
              {#if version.kept}
                <div class="actions">
                  <button class="button small" type="button" onclick={() => download(version.number)}><Download size={14} aria-hidden="true" /> Export</button>
                  <details>
                    <summary class="button small">YAML</summary>
                    <pre class="mono">{version.yaml}</pre>
                  </details>
                  {#if version.number !== headNumber}
                    {#if data?.can.propose}
                      <button class="button small" type="button" disabled={busy} onclick={() => openVersion(version.number)}><GitBranch size={14} aria-hidden="true" /> Open as draft</button>
                    {/if}
                    {#if data?.can.publish}
                      <button class="button small" type="button" disabled={busy} onclick={() => rollback(version.number)}><Undo2 size={14} aria-hidden="true" /> Roll back to v{version.number}</button>
                    {/if}
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ol>
      {/if}
    {:else if loading}
      <p class="muted">Reading the schema…</p>
    {:else if !data}
      <p class="alert" role="alert">{problem ?? 'The schema could not be read.'}</p>
    {:else}
      <div class="head">
        <div>
          <p class="caption"><span class="label">{data.draft ? `Schema v${data.draft.parent_number + 1} · draft from v${data.draft.parent_number}` : data.head ? `Schema v${data.head.number}` : 'Schema'}</span></p>
          <h1 class="title-h1">The <em>schema</em></h1>
          <p class="muted state" data-testid="ontology-status">
            {#if data.draft}
              Editing a draft of v{data.draft.parent_number + 1}, started by {data.draft.author} from {describe(data.draft.source)}.
              The head is {data.head ? `v${data.head.number}` : 'unpublished'}.
            {:else if data.head}
              v{data.head.number} is published, from <span class="mono">{data.file}</span>. {data.can.propose ? 'Start a draft to change it: every change is checked against every document first.' : ''}
            {:else}
              Nothing is published yet.
            {/if}
          </p>
        </div>
        <div class="toolbar">
          <button class="button small" type="button" onclick={showHistory}><History size={14} aria-hidden="true" /> History</button>
          {#if data.head}
            <button class="button small" type="button" onclick={() => download()} data-testid="export-yaml"><Download size={14} aria-hidden="true" /> Export YAML</button>
          {/if}
          {#if data.draft}
            <button class="button small" type="button" onclick={() => openDraft(null)}>Close draft</button>
          {/if}
        </div>
      </div>

      {#if flash}<p class="flash" role="status">{flash}</p>{/if}
      {#if problem}<p class="alert" role="alert">{problem}</p>{/if}

      {#if data.can.propose && !data.draft}
        <div class="start">
          <form
            class="card row"
            onsubmit={(event) => {
              event.preventDefault()
              void startDraft()
            }}
          >
            <GitBranch size={16} aria-hidden="true" />
            <label class="grow">
              <span class="visually-hidden">Start the draft from</span>
              <select name="from" bind:value={from}>
                <option value="head">{data.head ? `v${data.head.number}, the head` : 'a blank ontology'}</option>
                {#each data.templates as template (template.id)}<option value="template:{template.id}">the {template.name} template</option>{/each}
              </select>
            </label>
            <button class="button primary" type="submit" disabled={busy}>Start a draft</button>
          </form>
          <details class="card import">
            <summary><FileUp size={16} aria-hidden="true" /> Import an entities.yaml as a draft</summary>
            <form
              class="stack"
              onsubmit={(event) => {
                event.preventDefault()
                void importDraft()
              }}
            >
              <label>File <input type="file" name="file" accept=".yaml,.yml,text/yaml" bind:files={file} /></label>
              <label>or paste it <textarea name="yaml" rows="6" class="mono" spellcheck="false" bind:value={pasted}></textarea></label>
              <div><button class="button" type="submit" disabled={busy}>Import as a draft</button></div>
              <p class="muted fine">An import never publishes on its own: it becomes a draft and goes through the same checks.</p>
            </form>
          </details>
          {#if data.drafts.length}
            <div class="card drafts">
              <h2>Open drafts</h2>
              <ul>
                {#each data.drafts as draft (draft.id)}
                  <li>
                    <button type="button" class="link" onclick={() => openDraft(draft.id)}>{draft.message ?? `Draft from ${describe(draft.source)}`}</button>
                    <span class="muted small">{draft.author} · against v{draft.parent_number ?? 0} · {draft.updated_at.slice(0, 16).replace('T', ' ')}</span>
                  </li>
                {/each}
              </ul>
            </div>
          {/if}
        </div>
      {:else if otherDrafts.length}
        <p class="muted small others">
          Other open drafts:
          {#each otherDrafts as draft, i (draft.id)}
            {#if i}, {/if}<button type="button" class="link" onclick={() => openDraft(draft.id)}>{draft.message ?? draft.author}</button>
          {/each}
        </p>
      {/if}

      {#if data.draft || data.head}
        {#key data.draft?.id ?? 'head'}
          <SchemaEditor
            initial={data.draft?.yaml ?? data.head?.yaml ?? ''}
            draft={data.draft ? { id: data.draft.id, parentNumber: data.draft.parent_number, message: data.draft.message, author: data.draft.author, source: data.draft.source } : null}
            head={data.head ? { number: data.head.number, yaml: data.head.yaml } : null}
            canPublish={data.can.publish}
            {client}
            {place}
            onplace={(next) => (place = next)}
            usage={data.usage}
            vocabulary={{ icons: data.vocabulary.icons, attributeTypes: data.vocabulary.attribute_types, locationFields: data.vocabulary.location_fields }}
            trust={data.trust as never}
          />
        {/key}
      {/if}
    {/if}
  </div>
</div>

<style>
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: start;
    justify-content: space-between;
    gap: 1rem;
  }
  .title-h1 {
    margin: 0 0 0.3rem;
    font: 400 clamp(36px, 4.6vw, 54px) / 0.98 var(--font-serif);
    letter-spacing: -0.015em;
  }
  .caption {
    margin: 0 0 8px;
  }
  .state {
    margin: 0;
    max-width: 48rem;
    font-size: 14px;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
  .start {
    display: grid;
    gap: 0.6rem;
    margin-top: 1rem;
    max-width: 52rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
    padding: 0.7rem 0.9rem;
  }
  .grow {
    flex: 1;
    min-width: 14rem;
  }
  .import {
    padding: 0.7rem 0.9rem;
  }
  .import summary {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    cursor: pointer;
    font-weight: 500;
  }
  .import form {
    margin-top: 0.8rem;
  }
  .fine,
  .small {
    font-size: 0.8125rem;
    margin: 0;
  }
  .drafts {
    padding: 0.7rem 0.9rem;
  }
  .drafts h2 {
    font-size: 1rem;
    margin: 0 0 0.4rem;
  }
  .drafts ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.3rem;
  }
  .drafts li {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: baseline;
  }
  .others {
    margin-top: 0.75rem;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: underline;
    text-decoration-color: var(--rule-2);
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .link:hover {
    text-decoration-color: var(--signal);
  }
  .history-title {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 2rem;
    margin: 0 0 0.4rem;
  }
  .versions {
    list-style: none;
    margin: 1.5rem 0 0;
    padding: 0;
    display: grid;
    gap: 0.75rem;
    max-width: 56rem;
  }
  .versions > li {
    padding: 0.9rem 1.1rem;
    min-width: 0;
  }
  .title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.5rem;
  }
  .number {
    font-family: var(--font-serif);
    font-size: 1.25rem;
  }
  .message {
    font-weight: 500;
  }
  .changes {
    list-style: none;
    margin: 0.6rem 0 0;
    padding: 0;
    font-family: var(--font-mono);
    font-size: 0.8125rem;
    display: grid;
    gap: 0.1rem;
  }
  .changes li {
    overflow-wrap: anywhere;
  }
  .op {
    display: inline-block;
    width: 1.1rem;
    font-weight: 700;
  }
  .op-add .op {
    color: var(--ok);
  }
  .op-remove .op {
    color: var(--destructive);
  }
  .op-change .op {
    color: var(--warn);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: start;
    gap: 0.4rem;
    margin-top: 0.7rem;
  }
  details summary {
    list-style: none;
  }
  details summary::-webkit-details-marker {
    display: none;
  }
  details[open] {
    flex-basis: 100%;
    order: 9;
  }
  pre {
    max-height: 22rem;
    overflow: auto;
    padding: 0.75rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--background);
    font-size: 0.78rem;
    white-space: pre;
  }
</style>
