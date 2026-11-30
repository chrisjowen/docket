<script lang="ts">
  import { onMount } from 'svelte'
  import { pageSender, refusal } from '$lib/schema-client.js'
  import Proposals from '$lib/trust/proposals.svelte'
  import type { ProposalsQueue, ProposalStatusFilter } from '$lib/trust/queue'
  import { getWorkspace } from '$lib/workspace.svelte.js'

  /**
   * The Proposals view: Docket Cloud's Proposals tab over the project's
   * supersede proposals - replacements an agent proposed, awaiting proof -
   * with each one's evidence explained, what would carry it, and the
   * decisions: confirm, reject, or accept regardless. Served by docket open
   * and docket serve at /api/proposals; the filter and the proposal shown are
   * kept in memory, so it works the same inside Wheelhouse.
   */
  const workspace = getWorkspace()
  const send = pageSender(workspace.api, '/api/proposals')

  let status = $state<ProposalStatusFilter | null>(null)
  let chosen = $state<string | null>(null)
  let data = $state<ProposalsQueue | null>(null)
  let problem = $state<string | null>(null)

  async function load(): Promise<void> {
    const query = new URLSearchParams()
    if (status) query.set('status', status)
    if (chosen) query.set('id', chosen)
    try {
      data = await send<ProposalsQueue>('GET', query.size ? `?${query}` : '')
      problem = null
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : String(cause)
    }
  }

  onMount(() => {
    void load()
  })

  async function decide(decision: 'confirm' | 'reject' | 'accept', words: string): Promise<{ flash?: string; problem?: string }> {
    const id = data?.detail?.id
    if (!id) return { problem: 'Choose a proposal first.' }
    try {
      const done = await send<{ flash: string }>('POST', `/${encodeURIComponent(id)}/decide`, decision === 'confirm' ? { decision, note: words } : { decision, reason: words })
      chosen = id
      await load()
      // A decided proposal can change what the casebook shows as current.
      void workspace.load()
      return { flash: done.flash }
    } catch (cause) {
      const outcome = refusal(cause)
      return { problem: outcome.ok ? 'That could not be done.' : outcome.problem }
    }
  }
</script>

<div class="h-full min-h-0 overflow-y-auto">
  <div class="schema-page proposals-page mx-auto max-w-6xl px-4 py-5 sm:px-6">
    {#if problem}
      <p class="alert" role="alert">{problem}</p>
    {:else if !data}
      <p class="muted">Reading the proposals…</p>
    {:else}
      <Proposals
        {data}
        user={null}
        links={{ filter: () => null, proposal: () => null, record: () => null }}
        onfilter={(next) => {
          status = next
          chosen = null
          void load()
        }}
        onopen={(id) => {
          chosen = id
          void load()
        }}
        ondecide={decide}
      />
    {/if}
  </div>
</div>

<style>
  /* The title the component draws, as Docket Cloud's page sets it. */
  .proposals-page :global(h1) {
    margin: 0 0 0.3rem;
    font: 400 clamp(32px, 4.2vw, 50px) / 1 var(--font-serif);
    letter-spacing: -0.015em;
  }
</style>
