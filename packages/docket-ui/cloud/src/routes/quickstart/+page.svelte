<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { ArrowRight } from '@lucide/svelte'

  import { AGENTS, oneLine } from '$lib/quickstart'
  import CopyBox from '$lib/quickstart/copy-box.svelte'
  import Frame from '$lib/quickstart/frame.svelte'
  import { href } from '$platform/href'

  /** The quick start's hub: two ways in, both about a minute. */
  let { data } = $props()
  const host = $derived(typeof location === 'undefined' ? 'docket' : location.host)
  // Signed in already: the website flow starts by opening their own Docket, not by signing in.
  const start = $derived(data.user ? href('/quickstart/making') : href('/quickstart/signin'))
</script>

<svelte:head>
  <title>Docket · a memory for your AI</title>
</svelte:head>

<Frame signedIn={Boolean(data.user)}>
  <div class="screen">
    <section class="hero">
      <span class="label">Docket · a memory for your AI</span>
      <h1>Your AI forgets. <em>Docket</em> keeps the record.</h1>
      <p class="lede">
        Docket is a memory your assistant writes to and reads from, with a note of where every fact came from. You can open it,
        check it, and correct it. Two ways to start, both about a minute.
      </p>
    </section>
    <div class="paths">
      <a class="card path" href={start} data-testid="way-website">
        <div class="exhibit"><span class="docket-no">WAY 1</span><span class="badge">on this website</span></div>
        <h2>Start <em>here</em></h2>
        <p class="muted">Sign in, pick the assistant you use, copy one thing into it.</p>
        <ol>
          <li>Sign in</li>
          <li>Your own Docket and a “Me” docket are ready at once</li>
          <li>Pick Claude, ChatGPT, Grok or Muse</li>
          <li>Copy one thing, sign in once, done</li>
        </ol>
        <span class="button primary">Start on the website <ArrowRight size={17} aria-hidden="true" /></span>
      </a>
      <a class="card path" href={href('/quickstart/agent')} data-testid="way-agent">
        <div class="exhibit"><span class="docket-no">WAY 2</span><span class="badge">in your assistant</span></div>
        <h2>Just <em>ask</em> your AI</h2>
        <p class="muted">Already chatting with an assistant? Paste one line and it sets Docket up, asking you before it changes anything.</p>
        <CopyBox text={oneLine(host)} wrap testid="hub-one-line" />
        <span class="button">See it happen <ArrowRight size={17} aria-hidden="true" /></span>
      </a>
    </div>
    <div class="agents-row">
      <span class="label">Works with</span>
      {#each AGENTS as agent (agent.id)}<span class="badge">{agent.name}</span>{/each}
      <span class="badge">anything that speaks MCP</span>
    </div>
    {#if data.user}
      <p class="mini team">Setting Docket up for a team instead? <a href={href('/start')}>Set up a team</a>.</p>
    {/if}
  </div>
</Frame>

<style>
  .paths {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1.1rem;
  }
  .path {
    padding: 1.4rem 1.4rem 1.3rem;
    display: grid;
    gap: 0.85rem;
    align-content: start;
    min-width: 0;
    text-decoration: none;
    color: inherit;
    transition:
      box-shadow 0.2s,
      transform 0.2s;
  }
  .path:hover {
    box-shadow: var(--shadow-2);
    transform: translateY(-2px);
  }
  .path .button {
    justify-self: start;
  }
  .exhibit {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  ol {
    margin: 0;
    padding-left: 1.2rem;
    color: var(--ink-2);
    display: grid;
    gap: 0.25rem;
  }
  .agents-row {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
    align-items: center;
    margin-top: 1.6rem;
  }
  .team {
    margin-top: 1rem;
  }
  @media (max-width: 760px) {
    .paths {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
