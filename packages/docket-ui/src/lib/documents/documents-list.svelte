<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
  import CircleAlert from '@lucide/svelte/icons/circle-alert'
  import FileUp from '@lucide/svelte/icons/file-up'
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert'

  import type { DocumentsList } from './types'

  /**
   * A docket's canonical documents, each with what the validator says of it,
   * importing docket Markdown files and retiring one: Docket Cloud's
   * Documents tab and docket open's Documents view both draw it. The page
   * decides how files are written and where a document's link goes.
   */
  interface Props {
    data: DocumentsList
    /** What the page says the documents are, before the count. */
    lede: string
    /** Where an imported file goes, as the page words it. */
    importNote: string
    /** A document's address; null for a page without one, which then calls `onopen`. */
    links: { document(path: string): string | null }
    onopen?: (path: string) => void
    onimport: (files: File[]) => Promise<{ flash?: string; problem?: string }>
    onretire: (path: string) => Promise<{ flash?: string; problem?: string }>
  }
  let { data, lede, importNote, links, onopen, onimport, onretire }: Props = $props()

  let form = $state<{ flash?: string; problem?: string } | null>(null)
  let files = $state<FileList | null>(null)
  let busy = $state(false)
  const go = (event: MouseEvent, address: string | null, handler: (() => void) | undefined) => {
    if (address !== null || !handler) return
    event.preventDefault()
    handler()
  }
  const errors = (list: { severity: string }[]) => list.filter((d) => d.severity === 'error').length
  const warnings = (list: { severity: string }[]) => list.filter((d) => d.severity === 'warning').length
  const withFindings = $derived(data.documents.filter((d) => d.diagnostics.length).length)
</script>


<h1>Documents</h1>
<p class="muted lede">
  {lede} {data.documents.length}{#if data.limit !== null} of {data.limit.toLocaleString('en-GB')}{/if} ·
  {#if data.head}
    checked against ontology v{data.head.number} ·
    <span data-testid="findings">{withFindings} with findings</span>
  {:else}
    no ontology published
  {/if}
</p>

{#if form?.problem}<p class="alert pre" role="alert">{form.problem}</p>{/if}
{#if form?.flash}<p class="flash" role="status">{form.flash}</p>{/if}

{#if data.write}
  <form
    class="card upload"
    onsubmit={async (event) => {
      event.preventDefault()
      const chosen = [...(files ?? [])]
      if (!chosen.length) return (form = { problem: 'Choose one or more docket Markdown files.' })
      busy = true
      try {
        form = await onimport(chosen)
        if (!form.problem) files = null
      } finally {
        busy = false
      }
    }}
  >
    <label class="grow">
      <span><FileUp size={16} aria-hidden="true" /> Import docket files</span>
      <input type="file" name="files" multiple accept=".md,text/markdown" bind:files />
    </label>
    <button class="button" type="submit" disabled={busy}>Import</button>
    <p class="muted fine">{importNote}</p>
  </form>
{/if}

{#if data.documents.length}
  <section class="card table-wrap">
    <table class="grid" aria-label="Documents">
      <thead>
        <tr><th>Resource</th><th>Type</th><th>Origin</th><th>Rev</th><th>Findings</th>{#if data.write}<th><span class="visually-hidden">Actions</span></th>{/if}</tr>
      </thead>
      <tbody>
        {#each data.documents as document (document.path)}
          <tr data-resource={document.resourceId}>
            <td>
              <a href={links.document(document.path) ?? '#'} onclick={(event) => go(event, links.document(document.path), onopen && (() => onopen(document.path)))}><strong>{document.title ?? document.resourceId}</strong></a>
              <div class="mono muted small">{document.resourceId}</div>
            </td>
            <td><span class="mono">{document.resourceType}</span></td>
            <td><span class="badge" title={document.origin === 'repo' ? 'Fix it in the repo' : undefined}>{document.origin}</span></td>
            <td>{document.revision}</td>
            <td>
              {#if document.diagnostics.length}
                <details>
                  <summary>
                    {#if errors(document.diagnostics)}<span class="err"><CircleAlert size={14} aria-hidden="true" /> {errors(document.diagnostics)}</span>{/if}
                    {#if warnings(document.diagnostics)}<span class="warn"><TriangleAlert size={14} aria-hidden="true" /> {warnings(document.diagnostics)}</span>{/if}
                  </summary>
                  <ul class="findings">
                    {#each document.diagnostics as d, i (i)}
                      <li class={d.severity}><span class="mono">{d.code}</span> {d.message}</li>
                    {/each}
                  </ul>
                </details>
              {:else}
                <span class="muted">—</span>
              {/if}
            </td>
            {#if data.write}
              <td>
                <button
                  class="button small danger"
                  type="button"
                  disabled={busy}
                  aria-label="Retire {document.resourceId}"
                  onclick={async () => {
                    busy = true
                    try {
                      form = await onretire(document.path)
                    } finally {
                      busy = false
                    }
                  }}>Retire</button
                >
              </td>
            {/if}
          </tr>
        {/each}
      </tbody>
    </table>
  </section>
{:else}
  <p class="muted">No documents yet.</p>
{/if}

<style>
  h1 {
    font-size: 2rem;
    margin: 0 0 0.4rem;
  }
  .lede {
    max-width: 52rem;
  }
  .pre {
    white-space: pre-line;
  }
  .upload {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 0.75rem;
    padding: 1rem 1.1rem;
    margin: 1.25rem 0;
    max-width: 52rem;
  }
  .upload span {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
  }
  .grow {
    flex: 1;
    min-width: 14rem;
  }
  .fine {
    flex-basis: 100%;
    margin: 0;
    font-size: 0.8125rem;
  }
  .small {
    font-size: 0.8125rem;
  }
  summary {
    cursor: pointer;
    display: inline-flex;
    gap: 0.6rem;
  }
  .err,
  .warn {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
  }
  .err,
  .findings .error {
    color: var(--destructive);
  }
  .warn,
  .findings .warning {
    color: var(--warn);
  }
  .findings {
    margin: 0.4rem 0 0;
    padding-left: 1rem;
    font-size: 0.8125rem;
    max-width: 30rem;
  }
</style>
