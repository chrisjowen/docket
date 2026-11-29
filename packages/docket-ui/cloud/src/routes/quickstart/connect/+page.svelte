<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { ArrowRight, ExternalLink } from '@lucide/svelte'

  import { agentOf, choiceQuery, oneLine } from '$lib/quickstart'
  import Bold from '$lib/quickstart/bold.svelte'
  import ConnectionStatus from '$lib/quickstart/connection-status.svelte'
  import CopyBox from '$lib/quickstart/copy-box.svelte'
  import Frame from '$lib/quickstart/frame.svelte'
  import Steps from '$lib/quickstart/steps.svelte'
  import { href } from '$platform/href'

  /**
   * Way 1, step 3: the one thing to copy. A chat app gets the address (it cannot add a connector itself, so they
   * click through its settings); a coding tool gets the one line, and connects itself, opening the browser to sign in.
   */
  let { data } = $props()
  const agent = $derived(agentOf(data.agentId))
  const host = $derived(new URL(data.personal.mcpUrl).host)
  const next = $derived(`${href('/quickstart/remember')}${choiceQuery(data.agentId, data.surface)}`)
  let connected = $state(false)
</script>

<svelte:head>
  <title>Connect {data.surface === 'app' ? agent.app.label : agent.tool.label} · Docket</title>
</svelte:head>

<Frame signedIn>
  <div class="screen frame">
    <Steps current={2} />
    {#if data.surface === 'app'}
      <h2>Add Docket to <em>{agent.name}</em></h2>
      <div class="card panel">
        <span class="label">The one thing to copy</span>
        <CopyBox text={data.personal.mcpUrl} testid="mcp-address" />
        <ol class="how">
          {#each agent.app.steps as step (step)}<li><Bold text={step} /></li>{/each}
        </ol>
        <p class="mini">{agent.app.plan}{#if agent.app.unverified}<span class="unverified"> ({agent.app.unverified}: from vendor guides, Nov 2026.)</span>{/if}</p>
        <div class="row">
          <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
          <a class="button" href={agent.app.settingsUrl} target="_blank" rel="noopener noreferrer">Open {agent.name} settings <ExternalLink size={15} aria-hidden="true" /></a>
          {#if agent.app.oneClick}<span class="badge" title={agent.app.oneClick}>One-click coming</span>{/if}
        </div>
      </div>
    {:else}
      <h2>Connect <em>{agent.tool.label}</em></h2>
      <div class="card panel">
        <span class="label">The one thing to copy · paste it into {agent.tool.label}</span>
        <CopyBox text={oneLine(host)} testid="one-line" />
        <p class="muted">{agent.tool.label} reads our setup instructions, connects Docket, and opens your browser so you can say yes. It asks before changing anything else.</p>
        <details class="more">
          <summary>Rather run it yourself?</summary>
          <pre class="code">{agent.tool.cmd(data.personal.mcpUrl)}</pre>
          <p class="mini" style="margin-top: 0.5rem">{agent.tool.after}{#if agent.tool.unverified}<span class="unverified"> ({agent.tool.unverified}: from third-party guides.)</span>{/if}</p>
        </details>
      </div>
    {/if}
    <ConnectionStatus account={data.personal.account.slug} label={data.surface === 'app' ? agent.app.label : agent.tool.label} onconnected={() => (connected = true)} />
    <div class="row between">
      <a class="button ghost" href={`${href('/quickstart/assistant')}${choiceQuery(data.agentId, data.surface)}`}>Back</a>
      <a class="button" class:primary={connected} href={next} data-testid="continue">
        {connected ? 'Continue' : data.surface === 'app' ? `${agent.name} is connected` : 'My browser said yes'}
        <ArrowRight size={17} aria-hidden="true" />
      </a>
    </div>
  </div>
</Frame>
