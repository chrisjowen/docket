<script lang="ts">
  import { onMount } from 'svelte'
  import ArrowRight from '@lucide/svelte/icons/arrow-right'
  import { getNav } from '$lib/nav.svelte.js'
  import { pageSender } from '$lib/schema-client.js'
  import { getWorkspace } from '$lib/workspace.svelte.js'

  /**
   * The Settings page: Docket Cloud's General and Sync settings, read only,
   * over `.docket.yaml` and how the server runs it - where the documents and
   * ontology are, each adapter instance and its roles, how a question is
   * asked and summarised, and how the projections stand. Nothing here
   * changes the file: it is edited where it lives.
   */
  type Settings = {
    configFile: string
    source: { root: string; include: string[]; exclude: string[] }
    ontology: string
    stateDir: string
    adapters: { id: string; module: string; roles: string[]; runtime: string | null }[]
    query: { defaultAdapters: string[] | null; timeoutMs: number; maxConcurrentAdapters: number; synthesis: boolean }
    summarize: { provider: string; model: string | null; url: string | null; timeoutMs: number; from: 'project' | 'server' } | null
    sync: 'page' | 'server'
  }
  type Target = { id: string; state: 'current' | 'behind' | 'unsynced' | 'unknown'; lastSyncedAt?: string }
  type Run = { state: 'running' | 'succeeded' | 'failed'; startedAt: string; finishedAt?: string; results: { id: string; state: string; projected: number; removed: number }[]; fileErrors: number; error?: string }
  type Sync = { run: Run | null; adapters: Target[]; outOfDate: boolean; lastSyncedAt?: string; error?: string }

  const workspace = getWorkspace()
  const nav = getNav()
  const read = pageSender(workspace.api, '/api')

  let settings = $state<Settings | null>(null)
  let problem = $state<string | null>(null)
  let sync = $state<Sync | null>(null)
  let syncProblem = $state<string | null>(null)

  const message = (cause: unknown, fallback: string) => (cause instanceof Error ? cause.message : fallback)

  onMount(() => {
    void read<Settings>('GET', '/settings').then(
      (body) => (settings = body),
      (cause: unknown) => (problem = message(cause, 'The settings could not be read.'))
    )
    void read<Sync>('GET', '/sync').then(
      (body) => (sync = body),
      (cause: unknown) => (syncProblem = message(cause, 'How the projections stand could not be read.'))
    )
  })

  const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`
  const when = (iso: string | undefined) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never')
  const STATES: Record<Target['state'], string> = { current: 'Up to date', behind: 'Behind the files', unsynced: 'Never synced', unknown: 'Unknown' }
</script>

<div class="h-full min-h-0 overflow-y-auto">
  <div class="schema-page settings mx-auto max-w-5xl px-4 py-5 sm:px-6">
    <h1>Settings</h1>
    {#if problem}
      <p class="alert" role="alert">{problem}</p>
    {:else if !settings}
      <p class="muted">Reading the settings…</p>
    {:else}
      <p class="muted lede">
        How this docket is set up, from <span class="mono">{settings.configFile}</span> at the project's root. This page only reads it: edit the file to change
        anything{#if settings.summarize?.from === 'server' || settings.sync === 'server'}, and the server's own configuration for what the server decides{/if}.
      </p>

      <section class="card section" aria-labelledby="docket-heading">
        <h2 id="docket-heading">Docket</h2>
        <dl>
          <dt>Documents</dt>
          <dd><span class="mono">{settings.source.root}</span></dd>
          <dt>Files read</dt>
          <dd class="mono">{settings.source.include.join(', ')}</dd>
          <dt>Files skipped</dt>
          <dd class="mono">{settings.source.exclude.length ? settings.source.exclude.join(', ') : '-'}</dd>
          <dt>Ontology</dt>
          <dd>
            <span class="mono">{settings.ontology}</span>
            <button type="button" class="link" onclick={() => void nav.go('schema')}>Schema <ArrowRight size={13} aria-hidden="true" /></button>
          </dd>
          <dt>Sync manifests</dt>
          <dd class="mono">{settings.stateDir}</dd>
        </dl>
      </section>

      <section class="card section" aria-labelledby="adapters-heading">
        <div class="head">
          <h2 id="adapters-heading">Adapters</h2>
          <button type="button" class="link" onclick={() => void nav.go('adapters')}>Health and freshness <ArrowRight size={13} aria-hidden="true" /></button>
        </div>
        <p class="muted small">Each instance's own configuration stays in the file: it can hold a password or a key.</p>
        <div class="table-wrap">
          <table class="grid" aria-label="Adapter instances">
            <thead><tr><th>Instance</th><th>Module</th><th>Roles</th><th>Runtime</th></tr></thead>
            <tbody>
              {#each settings.adapters as adapter (adapter.id)}
                <tr data-testid="adapter-row">
                  <td><strong>{adapter.id}</strong></td>
                  <td class="mono small">{adapter.module}</td>
                  <td class="small">{adapter.roles.join(', ') || 'none'}</td>
                  <td class="small">{adapter.runtime ?? '-'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>

      <section class="card section" aria-labelledby="queries-heading">
        <h2 id="queries-heading">Questions</h2>
        <dl>
          <dt>Asked of</dt>
          <dd>{settings.query.defaultAdapters ? settings.query.defaultAdapters.join(', ') : 'Every instance with the query role'}</dd>
          <dt>Deadline</dt>
          <dd>{seconds(settings.query.timeoutMs)}, {settings.query.maxConcurrentAdapters} {settings.query.maxConcurrentAdapters === 1 ? 'adapter' : 'adapters'} at a time</dd>
          <dt>Written answer</dt>
          <dd>{settings.query.synthesis ? 'Written over the adapters’ results' : 'Off: the results alone'}</dd>
          <dt>Summary model</dt>
          <dd data-testid="summary-model">
            {#if settings.summarize}
              {settings.summarize.provider === 'claude' ? 'Claude Code' : 'Ollama'}{#if settings.summarize.model}, <span class="mono">{settings.summarize.model}</span>{/if}{#if settings.summarize.url}
                at <span class="mono">{settings.summarize.url}</span>{/if}, within {seconds(settings.summarize.timeoutMs)}
              <span class="badge">{settings.summarize.from === 'server' ? "the server's" : 'the project’s'}</span>
            {:else}
              None on this server: search works, answers are not summarised.
            {/if}
          </dd>
        </dl>
      </section>

      <section class="card section" aria-labelledby="sync-heading">
        <h2 id="sync-heading">Sync</h2>
        <p class="muted small">
          {settings.sync === 'server'
            ? 'The server brings every projection up to date after each write; nothing here starts a sync.'
            : 'A sync projects the documents into each adapter instance. Start one from Sync at the top of the page, or with docket sync.'}
        </p>
        {#if syncProblem}
          <p class="alert" role="alert">{syncProblem}</p>
        {:else if !sync}
          <p class="muted">Reading how the projections stand…</p>
        {:else}
          {#if sync.error}<p class="alert" role="alert">{sync.error}</p>{/if}
          <div class="table-wrap">
            <table class="grid" aria-label="Projections">
              <thead><tr><th>Instance</th><th>State</th><th>Last synced</th></tr></thead>
              <tbody>
                {#each sync.adapters as target (target.id)}
                  <tr data-testid="projection-row">
                    <td><strong>{target.id}</strong></td>
                    <td class="small"><span class="status" class:warn={target.state !== 'current'}><i></i>{STATES[target.state]}</span></td>
                    <td class="small">{when(target.lastSyncedAt)}</td>
                  </tr>
                {:else}
                  <tr><td colspan="3" class="muted">No instance projects the documents.</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
          {#if sync.run}
            <p class="small">
              Latest sync from this page: <strong>{sync.run.state}</strong>, started {when(sync.run.startedAt)}{#if sync.run.finishedAt}, finished {when(sync.run.finishedAt)}{/if}{#if sync.run.fileErrors}, {sync.run.fileErrors} {sync.run.fileErrors === 1 ? 'file' : 'files'} with errors{/if}.
              {#if sync.run.error}<span class="muted">{sync.run.error}</span>{/if}
            </p>
          {/if}
        {/if}
      </section>
    {/if}
  </div>
</div>

<style>
  .lede {
    max-width: 52rem;
  }
  .section {
    margin-top: 1rem;
    padding: 1rem 1.1rem;
    min-width: 0;
  }
  .section h2 {
    margin: 0 0 0.6rem;
    font-size: 1.2rem;
  }
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
  }
  dl {
    display: grid;
    grid-template-columns: minmax(8rem, max-content) minmax(0, 1fr);
    gap: 0.4rem 1rem;
    margin: 0;
  }
  dt {
    color: var(--mute);
    font-size: 0.875rem;
  }
  dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .link {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    margin-left: 0.5rem;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    font-size: 0.875rem;
    cursor: pointer;
    text-decoration: underline;
    text-decoration-color: var(--rule-2);
    text-underline-offset: 3px;
  }
  table {
    width: 100%;
  }
  .small {
    font-size: 0.8125rem;
    overflow-wrap: anywhere;
  }
  @media (max-width: 640px) {
    dl {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
