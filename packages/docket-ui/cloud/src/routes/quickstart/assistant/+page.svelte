<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { ArrowRight } from '@lucide/svelte'
  import { goto } from '$app/navigation'

  import { AGENTS, agentOf, choiceQuery, type AgentId, type Surface } from '$lib/quickstart'
  import AgentLogo from '$lib/quickstart/agent-logo.svelte'
  import Frame from '$lib/quickstart/frame.svelte'
  import Steps from '$lib/quickstart/steps.svelte'
  import { href } from '$platform/href'

  /** Way 1, step 2: which assistant they use, and whether in its app or its coding tool. */
  let { data } = $props()
  // svelte-ignore state_referenced_locally
  let chosen = $state<AgentId>(data.agentId)
  // svelte-ignore state_referenced_locally
  let surface = $state<Surface>(data.surface)
  const agent = $derived(agentOf(chosen))
  // The choice stays in the address, so Back and a reload keep it.
  const remember = () => goto(`${href('/quickstart/assistant')}${choiceQuery(chosen, surface)}`, { replaceState: true, noScroll: true, keepFocus: true })
</script>

<svelte:head>
  <title>Your assistant · Docket</title>
</svelte:head>

<Frame signedIn>
  <div class="screen frame wide">
    <Steps current={1} />
    <div class="between">
      <h2>Which assistant do you <em>use</em>?</h2>
      <span class="badge ok" data-testid="me-ready">{data.personal.docket ? `${data.personal.docket.name} docket ready` : 'Your Docket is ready'}</span>
    </div>
    <div class="agent-grid">
      {#each AGENTS as each (each.id)}
        <button
          class="card agent"
          type="button"
          aria-pressed={chosen === each.id}
          data-testid={`agent-${each.id}`}
          onclick={() => {
            chosen = each.id
            remember()
          }}
        >
          <AgentLogo agent={each} />
          <strong>{each.name}</strong>
          <small>{each.maker}</small>
        </button>
      {/each}
    </div>
    <div class="card panel">
      <span class="label">Where do you use {agent.name}?</span>
      <div class="seg" role="group" aria-label={`Where do you use ${agent.name}?`}>
        <button
          type="button"
          aria-pressed={surface === 'app'}
          data-testid="surface-app"
          onclick={() => {
            surface = 'app'
            remember()
          }}>{agent.app.label} app · {agent.app.where}</button
        >
        <button
          type="button"
          aria-pressed={surface === 'tool'}
          data-testid="surface-tool"
          onclick={() => {
            surface = 'tool'
            remember()
          }}>{agent.tool.label} · {agent.tool.where}</button
        >
      </div>
      <div class="row end">
        <a class="button ghost" href={href('/quickstart/agent')}>Something else? Send it our instructions</a>
        <a class="button primary" href={`${href('/quickstart/connect')}${choiceQuery(chosen, surface)}`} data-testid="continue">Continue <ArrowRight size={17} aria-hidden="true" /></a>
      </div>
    </div>
    <p class="mini">Setting Docket up for a team instead? <a href={href('/start')}>Set up a team</a>.</p>
  </div>
</Frame>

<style>
  .agent-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.75rem;
  }
  .agent {
    display: grid;
    gap: 0.55rem;
    justify-items: center;
    text-align: center;
    padding: 1.2rem 0.6rem;
    cursor: pointer;
    border: 1px solid transparent;
    font: inherit;
    color: inherit;
    transition:
      border-color 0.2s,
      box-shadow 0.2s;
  }
  .agent:hover {
    box-shadow: var(--shadow-2);
  }
  .agent[aria-pressed='true'] {
    border-color: var(--signal);
    box-shadow: 0 0 0 1px var(--signal);
  }
  .agent strong {
    font-size: 15px;
  }
  .agent small {
    color: var(--mute);
    font-size: 12px;
  }
  .seg {
    display: inline-flex;
    padding: 3px;
    background: var(--sunk);
    border-radius: 9px;
    gap: 2px;
    flex-wrap: wrap;
    justify-self: start;
  }
  .seg button {
    font: inherit;
    font-size: 13.5px;
    font-weight: 600;
    border: 0;
    background: transparent;
    padding: 0.45rem 0.85rem;
    border-radius: 7px;
    cursor: pointer;
    color: var(--mute);
    text-align: left;
    line-height: 1.3;
  }
  .seg button[aria-pressed='true'] {
    background: var(--paper);
    color: var(--ink);
    box-shadow: var(--shadow-1);
  }
  @media (max-width: 760px) {
    .agent-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
</style>
