<script lang="ts">
  import { onMount } from 'svelte'
  import Bot from '@lucide/svelte/icons/bot'
  import FileText from '@lucide/svelte/icons/file-text'
  import GitBranch from '@lucide/svelte/icons/git-branch'
  import Globe from '@lucide/svelte/icons/globe'
  import Network from '@lucide/svelte/icons/network'
  import { getNav } from '$lib/nav.svelte.js'
  import { pageSender } from '$lib/schema-client.js'
  import { getWorkspace } from '$lib/workspace.svelte.js'

  /**
   * The Activity view: Docket Cloud's Activity tab, read back from what the
   * project already records - the commits git has of the docket by their
   * authors, the files not yet committed, the ontology versions published,
   * and the supersede proposals made and decided. Newest first; filtered by
   * channel and by who, here in the page. Served at /api/activity.
   */
  interface Event {
    id: string
    at: string
    channel: 'repo' | 'ontology' | 'mcp' | 'ui'
    action: string
    actor: string
    summary: string | null
    documents: { path: string; change: string }[]
    resourceId: string | null
    ontology: { number: number; classification: string } | null
  }

  const workspace = getWorkspace()
  const nav = getNav()
  const send = pageSender(workspace.api, '/api/activity')

  let events = $state<Event[] | null>(null)
  let actors = $state<string[]>([])
  let channels = $state<Event['channel'][]>([])
  let channel = $state('')
  let actor = $state('')
  let problem = $state<string | null>(null)

  onMount(() => {
    void send<{ events: Event[]; actors: string[]; channels: Event['channel'][] }>('GET', '').then(
      (body) => {
        events = body.events
        actors = body.actors
        channels = body.channels
      },
      (cause: unknown) => (problem = cause instanceof Error ? cause.message : String(cause))
    )
  })

  const shown = $derived((events ?? []).filter((event) => (!channel || event.channel === channel) && (!actor || event.actor === actor)))
  const CHANNELS: Record<Event['channel'], string> = { repo: 'Git', ontology: 'Ontology', mcp: 'MCP', ui: 'This page' }
  const ICONS = { repo: GitBranch, ontology: Network, mcp: Bot, ui: Globe }
  const ACTIONS: Record<string, string> = {
    commit: 'committed',
    uncommitted: '',
    publish: 'published',
    supersede: 'proposed a replacement for',
    carried: 'carried the proposal on',
    accept: 'accepted the proposal on',
    'accept-regardless': 'accepted regardless the proposal on',
    reject: 'rejected the proposal on'
  }
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<div class="h-full min-h-0 overflow-y-auto">
  <div class="schema-page mx-auto max-w-5xl px-4 py-5 sm:px-6">
    <h1 class="title">Activity</h1>
    <p class="muted lede">
      Every change to the project's knowledge, newest first, from what it already records: each commit of its documents and who made it, the
      files not yet committed, the ontology versions published, and the replacements proposed and decided.
    </p>

    {#if problem}<p class="alert" role="alert">{problem}</p>{/if}

    <div class="filters" aria-label="Filter activity">
      <label>
        Channel
        <select class="small" bind:value={channel}>
          <option value="">All channels</option>
          {#each channels as each (each)}<option value={each}>{CHANNELS[each]}</option>{/each}
        </select>
      </label>
      <label>
        Who
        <select class="small" bind:value={actor}>
          <option value="">Everyone</option>
          {#each actors as each (each)}<option value={each}>{each}</option>{/each}
        </select>
      </label>
    </div>

    {#if events === null && !problem}
      <p class="muted">Reading the activity…</p>
    {:else if shown.length === 0}
      <section class="card empty">
        <p>No activity {channel || actor ? 'matches these filters' : 'yet'}.</p>
        <p class="muted small">Commits of the docket's files, ontology publishes and supersede proposals appear here.</p>
      </section>
    {:else}
      <ol class="events" data-testid="activity">
        {#each shown as entry (entry.id)}
          {@const Icon = ICONS[entry.channel]}
          <li class="card event" class:pending={entry.id === 'uncommitted'} data-channel={entry.channel}>
            <header>
              <span class="channel"><Icon size={15} aria-hidden="true" /> {CHANNELS[entry.channel]}</span>
              <span class="who">
                <strong>{entry.actor}</strong>
                {ACTIONS[entry.action] ?? entry.action}
                {#if entry.resourceId}
                  <button type="button" class="link mono" onclick={() => void nav.go('browse').then(() => workspace.select(entry.resourceId as string, { focus: true }))}>{entry.resourceId}</button>
                {/if}
                {#if entry.ontology}<span class="mono">v{entry.ontology.number}</span> <span class="badge {entry.ontology.classification}">{entry.ontology.classification}</span>{/if}
              </span>
              {#if entry.id !== 'uncommitted'}<time class="muted" datetime={entry.at}>{when(entry.at)}</time>{/if}
            </header>
            {#if entry.summary}<p class="summary">{entry.summary}</p>{/if}
            {#if entry.documents.length}
              <ul class="documents">
                {#each entry.documents as document, i (`${document.path}:${i}`)}
                  <li><FileText size={13} aria-hidden="true" /> <span class="mono">{document.path}</span> <span class="muted">{document.change}</span></li>
                {/each}
              </ul>
            {/if}
          </li>
        {/each}
      </ol>
    {/if}
  </div>
</div>

<style>
  .title {
    font-size: 2rem;
    margin: 0 0 0.4rem;
  }
  .lede {
    max-width: 52rem;
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
    margin: 1rem 0;
  }
  .filters label {
    display: grid;
    gap: 0.25rem;
  }
  .events {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.75rem;
  }
  .event {
    padding: 0.85rem 1rem;
    min-width: 0;
  }
  .event.pending {
    border-style: dashed;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.4rem 0.8rem;
  }
  .channel {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font-size: 0.8125rem;
    color: var(--mute);
  }
  .who {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .summary {
    margin: 0.4rem 0 0;
    overflow-wrap: anywhere;
  }
  .documents {
    list-style: none;
    margin: 0.5rem 0 0;
    padding: 0;
    display: grid;
    gap: 0.15rem;
    font-size: 0.8125rem;
  }
  .documents li {
    overflow-wrap: anywhere;
  }
  .empty {
    padding: 1rem 1.1rem;
  }
  .small {
    font-size: 0.8125rem;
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
</style>
