<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { ArrowRight } from '@lucide/svelte'

  import { STANDING_INSTRUCTION, agentOf, captureHooks, choiceQuery } from '$lib/quickstart'
  import CopyBox from '$lib/quickstart/copy-box.svelte'
  import Frame from '$lib/quickstart/frame.svelte'
  import Steps from '$lib/quickstart/steps.svelte'
  import { href } from '$platform/href'

  /**
   * Way 1, step 4: how it should remember. A coding tool can capture in the background, through two small hooks its
   * agent adds only after asking (recommended); a chat app cannot, so it gets one standing instruction instead.
   */
  let { data } = $props()
  const agent = $derived(agentOf(data.agentId))
  // svelte-ignore state_referenced_locally
  let capture = $state<'auto' | 'ask'>(data.capture)
  const back = $derived(`${href('/quickstart/connect')}${choiceQuery(data.agentId, data.surface)}`)
  const next = $derived(`${href('/quickstart/done')}${choiceQuery(data.agentId, data.surface, { capture })}`)
</script>

<svelte:head>
  <title>How it remembers · Docket</title>
</svelte:head>

<Frame signedIn>
  <div class="screen frame">
    <Steps current={3} />
    {#if data.surface === 'app'}
      <h2>Help {agent.name} <em>remember</em></h2>
      <div class="card panel">
        <p>{agent.name}’s app can’t run anything in the background, so it saves memories while you chat. Give it one standing instruction so it never forgets to look things up or write them down.</p>
        <span class="label">Paste into {agent.app.instructionsWhere}</span>
        <CopyBox text={STANDING_INSTRUCTION} wrap testid="standing-instruction" />
        <p class="mini">Optional. Docket also tells {agent.name} this when it connects.</p>
      </div>
    {:else}
      <h2>How should it <em>remember</em>?</h2>
      <div class="choice">
        <button class="card" type="button" aria-pressed={capture === 'auto'} onclick={() => (capture = 'auto')} data-testid="capture-auto">
          <span class="badge ok">recommended</span>
          <strong>Everything worth keeping, automatically</strong>
          <span>After each session, a quick review on your computer saves what matters to your Me docket. You never have to ask.</span>
        </button>
        <button class="card" type="button" aria-pressed={capture === 'ask'} onclick={() => (capture = 'ask')} data-testid="capture-ask">
          <strong>Only when it comes up</strong>
          <span>{agent.tool.label} saves things as you talk, or when you say “remember this”. Nothing runs in the background.</span>
        </button>
      </div>
      <div class="card panel" data-testid="what-happens">
        <span class="label">What happens</span>
        {#if capture === 'auto'}
          <p>
            {agent.tool.label} will <b>ask your permission</b>, then add two small steps to <code>{agent.tool.hooksFile}</code>: one after it uses a tool, one
            when a session ends. Each starts a short review in the background, using your existing sign-in. Say “stop capturing to Docket” to turn it off.
          </p>
          <details class="more">
            <summary>Rather add them yourself?</summary>
            <pre class="code">{captureHooks(agent.tool)}</pre>
          </details>
        {:else}
          <p>Nothing is added to {agent.tool.label}. It follows Docket’s instructions to save what you tell it, and you can turn automatic capture on later by asking.</p>
        {/if}
      </div>
    {/if}
    <div class="row between">
      <a class="button ghost" href={back}>Back</a>
      <a class="button primary" href={next} data-testid="continue">{data.surface === 'app' ? 'Done' : 'Continue'} <ArrowRight size={17} aria-hidden="true" /></a>
    </div>
  </div>
</Frame>

<style>
  .choice {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.75rem;
  }
  .choice button {
    text-align: left;
    padding: 1rem 1.1rem;
    display: grid;
    gap: 0.35rem;
    align-content: start;
    cursor: pointer;
    border: 1px solid transparent;
    font: inherit;
    color: inherit;
  }
  .choice button[aria-pressed='true'] {
    border-color: var(--signal);
    box-shadow: 0 0 0 1px var(--signal);
  }
  .choice .badge {
    justify-self: start;
  }
  .choice strong {
    font-size: 15px;
  }
  .choice span:not(.badge) {
    font-size: 13.5px;
    color: var(--ink-2);
  }
  code {
    font-family: var(--font-mono);
    font-size: 0.9em;
  }
  @media (max-width: 640px) {
    .choice {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
