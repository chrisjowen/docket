<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { ArrowLeft, ArrowRight, Check } from '@lucide/svelte'
  import { tick } from 'svelte'

  import { agentOf, captureCommand, oneLine } from '$lib/quickstart'
  import AgentLogo from '$lib/quickstart/agent-logo.svelte'
  import Bold from '$lib/quickstart/bold.svelte'
  import Frame from '$lib/quickstart/frame.svelte'
  import { href } from '$platform/href'

  /**
   * Way 2, as it happens: a simulated conversation, clicked through, that follows AGENTS.md step by step - the
   * assistant fetches it, asks, connects (or walks a chat app's person through four clicks), the browser signs in
   * and asks consent, it checks Me and saves a first memory, and a coding tool asks before it turns on capture.
   * Nothing here signs in or connects anything.
   */
  let { data } = $props()
  const agent = $derived(agentOf(data.agentId))
  const surface = $derived(agent[data.surfaceId])
  const host = $derived(typeof location === 'undefined' ? 'docket' : location.host)
  const mcp = $derived(`${typeof location === 'undefined' ? 'https://docket' : location.origin}/mcp`)

  type Line =
    | { who: 'user' | 'agent' | 'event'; text: string; choices?: { label: string; branch?: string }[]; when?: string }
    | { who: 'tool'; lines: { text: string; dim?: boolean; ok?: boolean }[]; when?: string }
    | { who: 'steps'; text: string; steps: string[]; address: string; choices: { label: string }[] }
    | { who: 'browser' }

  const script = $derived.by((): Line[] => {
    const tool = data.surfaceId === 'tool' ? agent.tool : null
    const lines: Line[] = [
      { who: 'user', text: oneLine(host) },
      { who: 'tool', lines: [{ text: `fetch https://${host}/AGENTS.md`, dim: true }, { text: '✓ Set up Docket · 7 steps', ok: true }] },
      {
        who: 'agent',
        text: 'I’m going to connect Docket, a memory I can keep about you and check later. A browser window will open so you can sign in. It takes about a minute, and you can disconnect it any time. OK?',
        choices: [{ label: 'Go ahead' }],
      },
    ]
    if (tool) lines.push({ who: 'tool', lines: [{ text: `$ ${tool.cmd(mcp)}`, dim: true }, { text: '✓ Added MCP server docket (http)', ok: true }, { text: 'Opening your browser to sign in…', dim: true }] })
    else lines.push({ who: 'steps', text: 'I can’t add connectors myself, but it’s four clicks. Copy this address first:', address: mcp, steps: agent.app.steps, choices: [{ label: 'Done, it asked me to sign in' }] })
    lines.push({ who: 'event', text: 'Browser: Docket sign-in' }, { who: 'browser' })
    lines.push(
      { who: 'tool', lines: [{ text: 'docket_list', dim: true }, { text: '✓ me  personal · you can read and write', ok: true }] },
      { who: 'agent', text: 'Connected, and your Me docket is there. Can I save “You set up Docket today” as a first memory, so you can see it working?', choices: [{ label: 'Yes' }] },
      { who: 'tool', lines: [{ text: 'docket_remember({ docket: "me", title: "Set up Docket" })', dim: true }, { text: '✓ recorded · you, as the source', ok: true }] },
    )
    if (tool) {
      lines.push(
        {
          who: 'agent',
          text: 'Docket can also capture automatically: after each session, a quick background review saves anything worth remembering to your Me docket. It runs on your computer, uses your existing sign-in, and you can turn it off any time by asking me. Turn it on?',
          choices: [{ label: 'Turn it on', branch: 'yes' }, { label: 'No thanks', branch: 'no' }],
        },
        {
          who: 'tool',
          when: 'yes',
          lines: [
            { text: `edit ${tool.hooksFile}`, dim: true },
            { text: `+ after a tool runs  → ${captureCommand(tool, 'post-tool')}`, ok: true },
            { text: `+ when a session ends → ${captureCommand(tool, 'session-end')}`, ok: true },
          ],
        },
        { who: 'agent', when: 'yes', text: `Done. Docket is connected and I’ll quietly save what’s worth remembering after each session. Your memories live in the Me docket at ${host}. Ask me “what do you remember about…” any time.` },
        { who: 'agent', when: 'no', text: `No problem. I’ll save things as we talk, and you can say “remember this” any time. Your memories live in the Me docket at ${host}.` },
      )
    } else {
      lines.push({
        who: 'agent',
        text: `One note: ${agent.name}’s app can’t capture in the background, so I’ll look things up in Docket before I answer and offer to save what we figure out at the end of useful chats. Your memories live in the Me docket at ${host}. Ask me “what do you remember about…” any time.`,
      })
    }
    return lines
  })

  let shown = $state(0)
  let branch = $state<string | null>(null)
  let answered = $state<string[]>([])
  let browserStep = $state<'signin' | 'consent' | 'done'>('signin')
  let log: HTMLElement | undefined = $state()

  /** The lines on screen: those reached, skipping the other branch. */
  const visible = $derived(script.slice(0, shown).map((line, index) => ({ line, index })).filter(({ line }) => !('when' in line) || !line.when || line.when === branch))
  const last = $derived(visible.at(-1)?.line)
  const waiting = $derived(Boolean(last && (('choices' in last && last.choices && !answered[visible.at(-1)!.index]) || (last.who === 'browser' && browserStep !== 'done'))))
  /** A line of the branch not taken. */
  const skipped = (line: Line | undefined) => Boolean(line && 'when' in line && line.when && line.when !== branch)
  /** Nothing left to show: every line after these is of the branch not taken. */
  const finished = $derived(script.slice(shown).every((line) => skipped(line)))

  async function advance() {
    if (waiting || finished) return
    shown += 1
    while (shown < script.length && skipped(script[shown - 1])) shown += 1
    await tick()
    log?.lastElementChild?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    // The assistant answers on its own after the person's line and a tool's output.
    const now = script[shown - 1]
    if (now && (now.who === 'user' || now.who === 'tool' || now.who === 'event')) setTimeout(advance, 650)
  }
  function choose(index: number, label: string, chosen?: string) {
    answered[index] = label
    if (chosen) branch = chosen
    setTimeout(advance, 350)
  }
  function browser(step: 'consent' | 'done') {
    browserStep = step
    if (step === 'done') setTimeout(advance, 500)
  }
  function restart() {
    shown = 0
    branch = null
    answered = []
    browserStep = 'signin'
  }
</script>

<svelte:head>
  <title>Set up Docket in {surface.label} · Docket</title>
</svelte:head>

<Frame signedIn={Boolean(data.user)}>
  <div class="screen frame wide">
    <div class="between">
      <a class="button ghost small" href={href('/quickstart/agent')}><ArrowLeft size={14} aria-hidden="true" /> All assistants</a>
      <span class="mini">A simulated {surface.label} conversation · click through</span>
    </div>
    <div class="card chat" data-testid="simulation">
      <div class="chat-head"><AgentLogo {agent} size={26} /><strong>{surface.label}</strong><span class="mini">{surface.where}</span></div>
      <div class="log" bind:this={log} aria-live="polite">
        {#each visible as { line, index } (index)}
          {#if line.who === 'user'}
            <div class="msg user">{line.text}</div>
          {:else if line.who === 'event'}
            <div class="msg event">{line.text}</div>
          {:else if line.who === 'tool'}
            <div class="msg tool">{#each line.lines as part, i (i)}<div class:dim={part.dim} class:okc={part.ok}>{part.text}</div>{/each}</div>
          {:else if line.who === 'steps'}
            <div class="msg bot">
              {line.text}
              <code class="addr">{line.address}</code>
              <ol class="how">{#each line.steps as step (step)}<li><Bold text={step} /></li>{/each}</ol>
              <p class="mini">Tell me when you’re done.</p>
              <div class="choices">
                {#each line.choices as choice (choice.label)}
                  <button class="button small primary" type="button" disabled={Boolean(answered[index])} onclick={() => choose(index, choice.label)}>{choice.label}</button>
                {/each}
              </div>
            </div>
            {#if answered[index]}<div class="msg user">{answered[index]}</div>{/if}
          {:else if line.who === 'browser'}
            <div class="browser" data-testid="simulated-browser">
              <div class="bar"><span class="dots"><i></i><i></i><i></i></span><span class="url">https://{host}{browserStep === 'signin' ? '/signin' : '/oauth/consent/…'}</span></div>
              <div class="body">
                {#if browserStep === 'signin'}
                  <span class="label">{surface.label} wants to connect</span>
                  <h3>Sign in to <em>Docket</em></h3>
                  <p class="mini">First time? We’ll make your Docket and a docket called Me as you sign in.</p>
                  <button class="button" type="button" onclick={() => browser('consent')}>Continue with GitHub</button>
                {:else if browserStep === 'consent'}
                  <div class="asker"><AgentLogo {agent} size={40} /><div><span class="label">Asking for access</span><h3>Let {surface.label} use your <em>Docket</em>?</h3></div></div>
                  <p class="mini">It will be able to look things up and save new memories in:</p>
                  <label class="check"><input type="checkbox" checked disabled /><span><b>Me</b> <span class="mini">your personal docket</span></span></label>
                  <p class="mini">After you allow it, you go back to <b>{surface.redirect}</b>. Only allow this if you just asked {surface.label} to connect.</p>
                  <div class="row end"><button class="button accent" type="button" onclick={() => browser('done')}>Allow</button></div>
                {:else}
                  <p class="connected"><Check size={16} aria-hidden="true" /> You’re connected. You can close this window and go back to {surface.label}.</p>
                {/if}
              </div>
            </div>
          {:else}
            <div class="msg bot">
              {line.text}
              {#if line.choices}
                <div class="choices">
                  {#each line.choices as choice, c (choice.label)}
                    <button class="button small" class:primary={c === 0} type="button" disabled={Boolean(answered[index])} onclick={() => choose(index, choice.label, choice.branch)}>{choice.label}</button>
                  {/each}
                </div>
              {/if}
            </div>
            {#if answered[index]}<div class="msg user">{answered[index]}</div>{/if}
          {/if}
        {/each}
      </div>
      <div class="composer">
        <span class="mini">{finished ? 'That’s the whole flow.' : shown === 0 ? 'Paste the line to start' : waiting ? 'Answer above' : 'Next'}</span>
        {#if finished}
          <button class="button primary small" type="button" onclick={restart}>Start over</button>
        {:else}
          <button class="button primary small" type="button" disabled={waiting} onclick={advance} data-testid="advance">{shown === 0 ? 'Send' : 'Next'} <ArrowRight size={14} aria-hidden="true" /></button>
        {/if}
      </div>
    </div>
  </div>
</Frame>

<style>
  .chat {
    display: grid;
    overflow: hidden;
  }
  .chat-head {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.7rem 1rem;
    border-bottom: 1px solid var(--rule);
    background: var(--sunk);
  }
  .log {
    padding: 1.1rem;
    display: grid;
    gap: 0.85rem;
    min-height: 20rem;
    align-content: start;
  }
  .msg {
    max-width: 88%;
    padding: 0.7rem 0.9rem;
    border-radius: 12px;
    font-size: 14.5px;
    animation: qs-rise 0.35s var(--ease-out) both;
    min-width: 0;
  }
  .msg.user {
    justify-self: end;
    background: var(--ink);
    color: var(--bg);
    border-bottom-right-radius: 4px;
  }
  .msg.bot {
    justify-self: start;
    background: var(--sunk);
    border-bottom-left-radius: 4px;
    display: grid;
    gap: 0.5rem;
  }
  .msg.tool {
    justify-self: start;
    max-width: 100%;
    background: var(--code-block-bg);
    color: var(--code-block-fg);
    font: 12.5px/1.55 var(--font-mono);
    border-radius: 8px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .msg.tool .dim {
    color: #9b968b;
  }
  .msg.tool .okc {
    color: #5cc48f;
  }
  .msg.event {
    justify-self: center;
    background: transparent;
    color: var(--mute);
    font: 500 11px/1.3 var(--font-mono);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    padding: 0.2rem;
  }
  .addr {
    display: block;
    padding: 0.5rem 0.7rem;
    border-radius: var(--radius);
    background: var(--code-block-bg);
    color: var(--code-block-fg);
    font: 13px/1.4 var(--font-mono);
    overflow-wrap: anywhere;
  }
  .choices {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  .composer {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    justify-content: space-between;
    padding: 0.7rem 1rem;
    border-top: 1px solid var(--rule);
  }
  .browser {
    justify-self: center;
    width: min(30rem, 100%);
    border-radius: 12px;
    overflow: hidden;
    box-shadow: var(--shadow-2);
    background: var(--paper);
    animation: qs-rise 0.35s var(--ease-out) both;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.55rem 0.8rem;
    background: var(--sunk);
    border-bottom: 1px solid var(--rule);
  }
  .dots {
    display: flex;
    gap: 5px;
  }
  .dots i {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--rule-2);
  }
  .url {
    flex: 1;
    min-width: 0;
    font: 12px/1 var(--font-mono);
    color: var(--mute);
    background: var(--paper);
    padding: 6px 10px;
    border-radius: 6px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .body {
    padding: 1.4rem;
    display: grid;
    gap: 0.9rem;
  }
  .asker {
    display: flex;
    align-items: center;
    gap: 0.8rem;
  }
  .asker > div {
    display: grid;
    gap: 0.2rem;
  }
  .check {
    display: flex;
    gap: 0.7rem;
    align-items: flex-start;
    padding: 0.75rem 0.85rem;
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    background: var(--bg);
  }
  .connected {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    color: var(--ok);
    font-weight: 600;
  }
</style>
