<script lang="ts">
  import { onMount } from 'svelte'
  import ArrowRight from '@lucide/svelte/icons/arrow-right'
  import Check from '@lucide/svelte/icons/check'
  import Copy from '@lucide/svelte/icons/copy'
  import { getNav, type Route } from '$lib/nav.svelte.js'
  import { pageSender } from '$lib/schema-client.js'
  import { getTypeStyle } from '$lib/type-style.js'
  import type { UiGraph } from '$lib/types.js'
  import { getWorkspace } from '$lib/workspace.svelte.js'

  /**
   * The Overview: Docket Cloud's docket overview over the project - its key
   * figures, the record index by type, the latest filings (from the Activity
   * feed), the records whose evidence is thinnest, and the address an agent
   * connects to over MCP. Everything it shows is read: nothing here writes.
   */
  let { graph }: { graph: UiGraph } = $props()

  const workspace = getWorkspace()
  const nav = getNav()
  const style = getTypeStyle()
  const activity = pageSender(workspace.api, '/api/activity')

  type Filing = { id: string; at: string; action: string; actor: string; summary: string | null; documents: { path: string }[]; resourceId: string | null }
  let filings = $state<Filing[] | null>(null)
  let filingsProblem = $state<string | null>(null)
  let mcpPath = $state('/mcp')
  let copied = $state(false)

  onMount(() => {
    void activity<{ events: Filing[] }>('GET', '').then(
      (body) => (filings = body.events.slice(0, 6)),
      (cause: unknown) => (filingsProblem = cause instanceof Error ? cause.message : 'The activity could not be read.')
    )
    void workspace.api.fetch('/api/health').then(
      async (response) => {
        const health = (await response.json().catch(() => null)) as { mcp?: string } | null
        if (health?.mcp) mcpPath = health.mcp
      },
      () => undefined
    )
  })

  const evidence = $derived(graph.entities.reduce((sum, entity) => sum + entity.evidence.length, 0))
  const assessed = $derived(graph.entities.filter((entity) => entity.assessment && entity.assessment.basis !== 'unevidenced'))
  const weight = $derived(assessed.length ? assessed.reduce((sum, entity) => sum + (entity.assessment?.confidence ?? 0), 0) / assessed.length : null)
  const types = $derived(
    [...graph.entities.reduce((counts, entity) => counts.set(entity.type, (counts.get(entity.type) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  )
  const maxType = $derived(Math.max(1, ...types.map(([, count]) => count)))
  /** The records whose evidence carries them least far: below the probable bar, weakest first. */
  const corroborate = $derived(
    graph.entities
      .filter((entity) => (entity.assessment?.confidence ?? 0) < 0.5)
      .sort((a, b) => (a.assessment?.confidence ?? 0) - (b.assessment?.confidence ?? 0))
      .slice(0, 6)
  )
  const address = $derived(`${workspace.api.base || location.origin}${mcpPath}`)
  const snippet = $derived(JSON.stringify({ mcpServers: { docket: { type: 'http', url: address } } }, null, 2))
  const percent = (value: number) => Math.round(value * 100)
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(snippet)
      copied = true
      setTimeout(() => (copied = false), 1600)
    } catch {
      copied = false
    }
  }

  const open = (route: Route, id?: string) => void nav.go(route).then(() => (id ? workspace.select(id, { focus: true }) : undefined))
</script>

<div class="h-full min-h-0 overflow-y-auto">
  <div class="schema-page overview mx-auto max-w-6xl px-4 py-5 sm:px-6">
    <h1 class="display">In re <em>{graph.project.name}</em></h1>
    <p class="muted lede">The standing record of {graph.project.name}: every record it holds, the relations between them, and the evidence behind each one.</p>

    <section class="kpis" aria-label="Key figures">
      <div class="kpi"><b>{graph.entities.length}</b><span>records</span></div>
      <div class="kpi"><b>{graph.edges.length}</b><span>relations</span></div>
      <div class="kpi"><b>{evidence}</b><span>exhibits</span></div>
      <div class="kpi" class:flag={weight !== null && weight < 0.5}>
        <b>{weight === null ? '-' : `${percent(weight)}%`}</b><span>average weight of evidence</span>
      </div>
    </section>

    <div class="bento">
      <div class="col">
        <section class="card" aria-labelledby="index-title">
          <div class="card-head">
            <h2 id="index-title">Record <em>index</em></h2>
            <span class="label">{types.length} {types.length === 1 ? 'type' : 'types'}</span>
          </div>
          {#if types.length}
            <ul class="types">
              {#each types as [type, count] (type)}
                <li>
                  <span class="dot" style="background: {style.colour(type)}" aria-hidden="true"></span>
                  <span class="type-name">{type}</span>
                  <span class="type-bar" aria-hidden="true"><i style="width: {(count / maxType) * 100}%; background: {style.colour(type)}"></i></span>
                  <span class="mono count">{count}</span>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="muted">Nothing on the record yet. Capture something in Browse, or remember something over MCP.</p>
          {/if}
          <button type="button" class="more" onclick={() => open('browse')}>Open the record <ArrowRight size={14} aria-hidden="true" /></button>
        </section>

        <section class="card" aria-labelledby="filings-title">
          <div class="card-head">
            <h2 id="filings-title">Latest <em>filings</em></h2>
            <button type="button" class="more inline" onclick={() => open('activity')}>Activity <ArrowRight size={14} aria-hidden="true" /></button>
          </div>
          {#if filingsProblem}
            <p class="muted">{filingsProblem}</p>
          {:else if filings === null}
            <p class="muted">Reading the activity…</p>
          {:else if filings.length}
            <ul class="filings">
              {#each filings as filing (filing.id)}
                <li>
                  <span class="mono muted d">{filing.id === 'uncommitted' ? 'now' : day(filing.at)}</span>
                  <span>
                    <b>{filing.actor}</b>
                    {#if filing.summary}<span class="muted">{filing.summary}</span>{:else if filing.documents.length}<span class="muted">{filing.documents.length} {filing.documents.length === 1 ? 'document' : 'documents'}</span>{/if}
                  </span>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="muted">No filings yet.</p>
          {/if}
        </section>
      </div>

      <div class="col">
        <section class="card" aria-labelledby="corroborate-title">
          <div class="card-head">
            <h2 id="corroborate-title">Needs <em>corroboration</em></h2>
            <span class="label">{corroborate.length} shown</span>
          </div>
          {#if corroborate.length}
            <ul class="rows" data-testid="needs-corroboration">
              {#each corroborate as entity (entity.id)}
                <li>
                  <button type="button" class="link" onclick={() => open('browse', entity.id)}>{entity.title}</button>
                  <span class="mono muted">{entity.assessment ? `${percent(entity.assessment.confidence)}%` : '-'}</span>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="muted">Every record's evidence carries it past the probable bar.</p>
          {/if}
        </section>

        <section class="card" aria-labelledby="connect-title">
          <div class="card-head">
            <h2 id="connect-title">Connect <em>an agent</em></h2>
            <button type="button" class="more inline" onclick={() => open('mcp')}>MCP <ArrowRight size={14} aria-hidden="true" /></button>
          </div>
          <p class="muted small">Docket's MCP surface for this docket, at <span class="mono">{address}</span>. Add it to an MCP client's settings:</p>
          <pre class="mono snippet">{snippet}</pre>
          <button type="button" class="button small" onclick={copy}>
            {#if copied}<Check size={14} aria-hidden="true" /> Copied{:else}<Copy size={14} aria-hidden="true" /> Copy{/if}
          </button>
        </section>
      </div>
    </div>
  </div>
</div>

<style>
  .display {
    margin: 0 0 0.3rem;
    font: 400 clamp(36px, 4.6vw, 54px) / 0.98 var(--font-serif);
    letter-spacing: -0.015em;
  }
  .lede {
    max-width: 52rem;
  }
  .kpis {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    margin: 1.5rem 0;
    border-top: 1px solid var(--rule);
    border-bottom: 1px solid var(--rule);
  }
  .kpi {
    display: grid;
    gap: 2px;
    padding: 14px 16px;
  }
  .kpi + .kpi {
    border-left: 1px solid var(--rule);
  }
  .kpi b {
    font: 400 38px/1 var(--font-serif);
  }
  .kpi span {
    color: var(--mute);
    font-size: 13px;
  }
  .kpi.flag b {
    color: var(--signal);
  }
  .bento {
    display: grid;
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
    gap: 1rem;
  }
  .col {
    display: grid;
    gap: 1rem;
    align-content: start;
    min-width: 0;
  }
  .card {
    padding: 1rem 1.1rem;
    min-width: 0;
  }
  .card-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
    margin-bottom: 0.6rem;
  }
  .card-head h2 {
    margin: 0;
    font-size: 1.35rem;
  }
  .types,
  .filings,
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.4rem;
  }
  .types li {
    display: grid;
    grid-template-columns: auto minmax(6rem, 10rem) minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.5rem;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
  }
  .type-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .type-bar {
    height: 6px;
    border-radius: 3px;
    background: var(--sunk);
    overflow: hidden;
  }
  .type-bar i {
    display: block;
    height: 100%;
  }
  .filings li {
    display: grid;
    grid-template-columns: 4rem minmax(0, 1fr);
    gap: 0.5rem;
    overflow-wrap: anywhere;
  }
  .rows li {
    display: flex;
    justify-content: space-between;
    gap: 0.5rem;
  }
  .more,
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
    text-decoration: underline;
    text-decoration-color: var(--rule-2);
    text-underline-offset: 3px;
  }
  .more {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    margin-top: 0.8rem;
    font-size: 0.875rem;
  }
  .more.inline {
    margin: 0;
  }
  .snippet {
    margin: 0.5rem 0;
    padding: 0.6rem 0.75rem;
    border-radius: var(--radius);
    background: var(--sunk);
    font-size: 0.8rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .small {
    font-size: 0.8125rem;
    overflow-wrap: anywhere;
  }
  @media (max-width: 760px) {
    .kpis {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .bento {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
