<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { ArrowRight, Check, Copy } from '@lucide/svelte'
  import { onMount } from 'svelte'

  import { call } from '$lib/api'
  import { TRY_SAYING, agentOf } from '$lib/quickstart'
  import Frame from '$lib/quickstart/frame.svelte'
  import Steps from '$lib/quickstart/steps.svelte'
  import { href } from '$platform/href'

  /**
   * Way 1, step 5: "You're on the record." Their Me docket as it fills: its records (`documents.list`), read again
   * every few seconds while the page is open, so what they tell their assistant shows up here, each with who saved it.
   */
  let { data } = $props()
  const agent = $derived(agentOf(data.agentId))
  const label = $derived(data.surface === 'app' ? agent.app.label : agent.tool.label)
  type Row = { path: string; resource_type: string; title: string | null; resource_id: string; created_by: string }
  let records = $state<Row[] | null>(null)
  let copied = $state<string | null>(null)
  const acct = $derived(data.personal.account.slug)
  const docket = $derived(data.personal.docket?.slug ?? 'me')

  onMount(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = async () => {
      try {
        records = (await call(fetch, 'documents.list', { params: { acct, docket } })).documents
      } catch {
        records ??= []
      }
      if (!stopped) timer = setTimeout(look, 4_000)
    }
    look()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  })

  async function say(text: string) {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // Nothing to copy to: the words are on the button.
    }
    copied = text
    setTimeout(() => (copied = null), 1400)
  }
</script>

<svelte:head>
  <title>You’re on the record · Docket</title>
</svelte:head>

<Frame signedIn>
  <div class="screen frame wide">
    <Steps current={4} />
    <div class="between">
      <h2>You’re on the <em>record</em>.</h2>
      <span class="badge ok"><Check size={11} aria-hidden="true" /> {label} {data.surface === 'tool' && data.capture === 'auto' ? 'connected · capturing' : 'connected'}</span>
    </div>
    <div class="card me-docket" data-testid="me-docket">
      <aside>
        <span class="label">{acct}</span>
        <a class="on" href={href('/a/[acct]/d/[docket]', { acct, docket })}>{data.personal.docket?.name ?? 'Me'}</a>
        <a href={href('/a/[acct]/d/[docket]/graph', { acct, docket })}>Record</a>
        <a href={href('/a/[acct]/tokens', { acct })}>Connections</a>
      </aside>
      <section>
        <div class="between">
          <div><span class="label">Docket {data.personal.docket?.number ?? ''}</span><h3>{data.personal.docket?.name ?? 'Me'}</h3></div>
          <span class="mini" data-testid="record-count">{records === null ? 'Looking…' : `${records.length} ${records.length === 1 ? 'record' : 'records'}`}</span>
        </div>
        <div class="try">
          <span class="label">Try it · say this to {label}</span>
          {#each TRY_SAYING as line (line)}
            <button type="button" onclick={() => say(line)} title="Copy it, then paste it into your assistant">
              <span>“{line}”</span>
              {#if copied === line}<Check size={14} aria-hidden="true" />{:else}<Copy size={14} aria-hidden="true" />{/if}
            </button>
          {/each}
        </div>
        {#if records && records.length}
          {#each records as record (record.path)}
            <a class="exhibit-card" href={href('/a/[acct]/d/[docket]/documents/[...path]', { acct, docket, path: record.path })}>
              <div class="meta"><span class="badge">{record.resource_type}</span><span>saved by {record.created_by}</span></div>
              <strong>{record.title ?? record.resource_id}</strong>
            </a>
          {/each}
        {:else if records}
          <p class="empty" data-testid="me-empty">Nothing here yet. Tell {label} something worth remembering; it shows up here, with where it came from.</p>
        {/if}
      </section>
    </div>
    <div class="row end">
      <a class="button primary" href={href('/a/[acct]/d/[docket]', { acct, docket })}>Open your Me docket <ArrowRight size={17} aria-hidden="true" /></a>
    </div>
  </div>
</Frame>

<style>
  .me-docket {
    display: grid;
    grid-template-columns: 15rem minmax(0, 1fr);
    min-height: 22rem;
    overflow: hidden;
  }
  aside {
    background: var(--side);
    border-right: 1px solid var(--rule);
    padding: 1rem;
    display: grid;
    gap: 0.3rem;
    align-content: start;
    font-size: 14px;
  }
  aside .label {
    padding: 0.35rem 0.5rem;
  }
  aside a {
    text-decoration: none;
    padding: 0.35rem 0.5rem;
    border-radius: 6px;
    color: var(--ink-2);
  }
  aside a.on {
    background: var(--paper);
    color: var(--ink);
    box-shadow: var(--shadow-1);
  }
  section {
    padding: 1.2rem 1.3rem;
    display: grid;
    gap: 0.9rem;
    align-content: start;
    min-width: 0;
  }
  .try {
    display: grid;
    gap: 0.5rem;
  }
  .try button {
    display: flex;
    justify-content: space-between;
    gap: 0.6rem;
    align-items: center;
    text-align: left;
    font: inherit;
    font-size: 14px;
    padding: 0.6rem 0.8rem;
    border-radius: var(--radius);
    border: 1px dashed var(--rule-2);
    background: transparent;
    cursor: pointer;
    color: var(--ink-2);
  }
  .try button:hover {
    border-color: var(--signal);
    color: var(--ink);
  }
  .try button :global(svg) {
    flex: none;
    color: var(--mute);
  }
  .exhibit-card {
    padding: 0.9rem 1rem;
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    display: grid;
    gap: 0.4rem;
    background: var(--paper);
    text-decoration: none;
    color: inherit;
    animation: qs-rise 0.5s var(--ease-out) both;
  }
  .meta {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
    align-items: center;
    font: 11.5px/1.3 var(--font-mono);
    color: var(--mute);
  }
  .empty {
    padding: 1.6rem;
    text-align: center;
    border: 1px dashed var(--rule-2);
    border-radius: var(--radius);
    color: var(--mute);
    font-size: 14px;
  }
  @media (max-width: 760px) {
    .me-docket {
      grid-template-columns: minmax(0, 1fr);
    }
    aside {
      display: none;
    }
  }
</style>
