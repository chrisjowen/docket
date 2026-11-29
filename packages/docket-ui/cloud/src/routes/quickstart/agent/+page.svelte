<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { MessageSquare, Terminal } from '@lucide/svelte'

  import { AGENTS, oneLine } from '$lib/quickstart'
  import AgentLogo from '$lib/quickstart/agent-logo.svelte'
  import CopyBox from '$lib/quickstart/copy-box.svelte'
  import Frame from '$lib/quickstart/frame.svelte'
  import { href } from '$platform/href'

  /** Way 2: the one line to paste into any assistant, which then follows this server's AGENTS.md. */
  let { data } = $props()
  const host = $derived(typeof location === 'undefined' ? 'docket' : location.host)
</script>

<svelte:head>
  <title>Ask your AI · Docket</title>
</svelte:head>

<Frame signedIn={Boolean(data.user)}>
  <div class="screen">
    <section class="hero">
      <span class="label">Way 2 · in your assistant</span>
      <h1>Already talking to an AI? Just <em>ask it</em>.</h1>
      <p class="lede">Paste this into Claude, ChatGPT, Grok or Muse. It reads our instructions, connects Docket, and asks you before it changes anything.</p>
      <div class="card oneline">
        <span class="label">The one line</span>
        <CopyBox text={oneLine(host)} testid="agent-one-line" />
        <p class="mini">
          You’ll sign in once, in your browser. No keys, no settings files to edit.
          <!-- A server route, not a page: plain Markdown. -->
          <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
          <a href="/AGENTS.md" target="_blank" rel="noopener" data-sveltekit-reload>Read exactly what your assistant reads</a>.
        </p>
      </div>
    </section>
    <span class="label">See it happen in</span>
    <div class="agent-grid">
      {#each AGENTS as agent (agent.id)}
        <div class="card agent">
          <AgentLogo {agent} />
          <strong>{agent.name}</strong>
          <div class="row">
            <a class="button small" href={href('/quickstart/agent/[agent]/[surface]', { agent: agent.id, surface: 'app' })}><MessageSquare size={14} aria-hidden="true" /> {agent.app.label}</a>
            <a class="button small" href={href('/quickstart/agent/[agent]/[surface]', { agent: agent.id, surface: 'tool' })}><Terminal size={14} aria-hidden="true" /> {agent.tool.label}</a>
          </div>
        </div>
      {/each}
    </div>
  </div>
</Frame>

<style>
  .oneline {
    display: grid;
    gap: 1rem;
    padding: 1.6rem;
  }
  .oneline > * {
    min-width: 0;
  }
  .agent-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.75rem;
    margin-top: 0.7rem;
  }
  .agent {
    display: grid;
    gap: 0.55rem;
    justify-items: center;
    text-align: center;
    padding: 1.2rem 0.6rem;
  }
  .agent .row {
    justify-content: center;
  }
  @media (max-width: 760px) {
    .agent-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
</style>
