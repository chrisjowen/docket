<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import Share2 from '@lucide/svelte/icons/share-2'

  import type { DocumentDetail } from './types'

  /**
   * One live document: its record, one revision's text as written, and every
   * revision. Docket Cloud's document page and docket open's Documents view
   * both draw it; the page says where its links go.
   */
  interface Props {
    data: DocumentDetail
    /** Addresses for the list, a record and a revision (null: the current one); null for a page without them, which then calls the handler. */
    links: { list(): string | null; record(id: string): string | null; revision(revision: number | null): string | null }
    onback?: () => void
    onrecord?: (id: string) => void
    onrevision?: (revision: number | null) => void
  }
  let { data, links, onback, onrecord, onrevision }: Props = $props()

  const go = (event: MouseEvent, address: string | null, handler: (() => void) | undefined) => {
    if (address !== null || !handler) return
    event.preventDefault()
    handler()
  }
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
</script>


<p class="back">
  <a href={links.list() ?? '#'} onclick={(event) => go(event, links.list(), onback)}><ArrowLeft size={14} aria-hidden="true" /> Documents</a>
</p>
<h1>{data.document.title ?? data.document.resourceId}</h1>
<p class="muted meta">
  <span class="mono">{data.document.resourceId}</span> · <span class="mono">{data.document.resourceType}</span> ·
  <span class="badge">{data.document.origin}</span>
  · revision {data.document.revision} · <span class="mono">{data.document.path}</span>
</p>
<p>
  <a class="button small" href={links.record(data.document.resourceId) ?? '#'} onclick={(event) => go(event, links.record(data.document.resourceId), onrecord && (() => onrecord(data.document.resourceId)))}>
    <Share2 size={14} aria-hidden="true" /> Show in graph
  </a>
</p>

<div class="layout">
  <section class="card text" aria-label="Document text" data-testid="document-text">
    {#if !data.shown.current}
      <p class="flash" role="status">
        Revision {data.shown.revision} of {data.document.revision}. <a href={links.revision(null) ?? '#'} onclick={(event) => go(event, links.revision(null), onrevision && (() => onrevision(null)))}>Show the current text</a>
      </p>
    {/if}
    {#if data.shown.error}
      <p class="alert" role="alert">{data.shown.error}</p>
    {:else}
      {#if data.shown.frontmatter !== null}
        <h2>Frontmatter</h2>
        <pre class="frontmatter" data-testid="document-frontmatter">{data.shown.frontmatter}</pre>
      {/if}
      <h2>Body</h2>
      {#if data.shown.body.trim()}
        <pre class="body" data-testid="document-body">{data.shown.body}</pre>
      {:else}
        <p class="muted">No body: everything is in the frontmatter.</p>
      {/if}
    {/if}
  </section>

  <aside class="card revisions" aria-label="Revisions">
    <h2>Revisions</h2>
    <ol>
      {#each data.revisions as revision (revision.revision)}
        <li aria-current={revision.revision === data.shown.revision ? 'true' : undefined}>
          <a href={links.revision(revision.revision) ?? '#'} onclick={(event) => go(event, links.revision(revision.revision), onrevision && (() => onrevision(revision.revision)))}>Revision {revision.revision}</a>
          <span class="muted small">{revision.createdBy} · <time datetime={revision.createdAt}>{when(revision.createdAt)}</time></span>
        </li>
      {/each}
    </ol>
  </aside>
</div>

<style>
  .back {
    margin: 0 0 0.5rem;
  }
  .back a {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font-size: 0.875rem;
  }
  h1 {
    font-size: 2rem;
    margin: 0 0 0.4rem;
    overflow-wrap: anywhere;
  }
  .meta {
    overflow-wrap: anywhere;
  }
  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 16rem;
    gap: 1rem;
    align-items: start;
    margin-top: 1rem;
    max-width: 72rem;
  }
  .card {
    padding: 1rem 1.1rem;
  }
  h2 {
    font-size: 1rem;
    margin: 0 0 0.5rem;
  }
  pre {
    margin: 0 0 1rem;
    padding: 0.75rem 0.9rem;
    border-radius: var(--radius);
    background: var(--muted);
    font-family: var(--font-mono);
    font-size: 0.8125rem;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .revisions ol {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.5rem;
  }
  .revisions li {
    display: grid;
    padding-left: 0.5rem;
    border-left: 3px solid transparent;
  }
  .revisions li[aria-current='true'] {
    border-left-color: var(--gilt);
  }
  .small {
    font-size: 0.8125rem;
  }
  @media (max-width: 760px) {
    .layout {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
