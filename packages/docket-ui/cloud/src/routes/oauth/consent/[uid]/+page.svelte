<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { Building2, Check, KeyRound, Laptop, ShieldAlert, ShieldCheck } from '@lucide/svelte'
  import { invalidateAll } from '$app/navigation'
  import { onMount } from 'svelte'

  import { text, useActions } from '$lib/actions'
  import { ApiError, call } from '$lib/api'
  import AuthFrame from '$platform/components/auth-frame.svelte'
  import Csrf from '$platform/components/csrf.svelte'

  let { data, form } = $props()

  // The bare address (quick start) for someone with no personal account yet: it is made here, before they are
  // asked, as "Opening your case file", so the screen can show Me ticked. Allowing would make it too.
  let making = $state<'idle' | 'making' | 'failed'>('idle')
  let makingProblem = $state('')
  onMount(async () => {
    if (!data.personal || data.target) return
    making = 'making'
    try {
      await call(fetch, 'personal.ensure', { body: {} })
      await invalidateAll()
      if (data.target) making = 'idle'
      else {
        making = 'failed'
        makingProblem = 'Your Docket was set up, but its Me docket could not be opened.'
      }
    } catch (cause) {
      making = 'failed'
      makingProblem = cause instanceof ApiError ? cause.message : 'Your Docket could not be set up. Try again.'
    }
  })
  /** Where the browser goes back to, as a person reads it. */
  const backTo = $derived(data.client.localApp ? `${data.client.redirectHost} (this computer)` : (data.client.redirectHost ?? 'your assistant'))

  // Its forms, as the server's page posted them: oauth.consent.approve and .deny record the answer, then the browser
  // goes on to the authorization server, which sends it back to the client.
  const onward = (to: string) => {
    window.location.assign(to)
    return { continueTo: to }
  }
  useActions({
    approve: async (form) => {
      const answered = await call(fetch, 'oauth.consent.approve', {
        params: { uid: data.uid },
        body: {
          name: text(form, 'name'),
          read_only: form.get('readOnly') === 'on',
          reach: form.get('reach') === 'all' ? 'all' : 'chosen',
          dockets: form.getAll('docket').map(String),
        },
      })
      return onward(answered.continue_to)
    },
    deny: async () => onward((await call(fetch, 'oauth.consent.deny', { params: { uid: data.uid } })).continue_to),
  })

  // A docket's address starts with that docket; the account's (one address for every docket) with every docket.
  // svelte-ignore state_referenced_locally
  let reach = $state<'chosen' | 'all'>(data.target?.account ? 'all' : 'chosen')
  /** The dockets to choose from, under their space's name at the account's address. */
  const groups = $derived.by(() => {
    const out: { key: string; space: string; dockets: NonNullable<typeof data.target>['dockets'] }[] = []
    for (const docket of data.target?.dockets ?? []) {
      const last = out.at(-1)
      if (data.target?.account && last?.key !== docket.spaceId) out.push({ key: docket.spaceId, space: docket.space, dockets: [docket] })
      else if (last) last.dockets.push(docket)
      else out.push({ key: '', space: '', dockets: [docket] })
    }
    return out
  })

  // The server recorded the answer; the browser goes on to the authorization server, which sends it back to the client.
</script>

<svelte:head>
  <title>Allow access · Docket Cloud</title>
</svelte:head>

<AuthFrame>
  {#snippet pitch()}
    {#if data.personal}
      <h1 class="hero">Your assistant is asking to use your <em>Docket</em>.</h1>
      <p class="lede">
        Docket is a memory you both can check: it looks things up there before it asks you again, and writes down what
        it learns with where it learned it. You can see every memory, and disconnect it any time from Your tokens &
        connections.
      </p>
    {:else}
    <h1 class="hero">An MCP client is asking to connect as you.</h1>
    <p class="lede">
      It becomes a named connection that acts as you: never more than you can do, and narrower if you choose. Its
      tokens last 15 minutes at a time, renewed for up to 30 days. You can rename or revoke it at any time on Your
      tokens & connections.
    </p>
    {/if}
  {/snippet}

  {#if form && 'continueTo' in form}
    <h2>Sending you back</h2>
    <p class="muted">
      Your answer is recorded. If nothing happens,
      <!-- The authorization server's resume URL, which sends the browser on to the client: not an app route. -->
      <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
      <a href={String(form.continueTo)} data-sveltekit-reload>continue to the client</a>.
    </p>
  {:else if data.personal && !data.target && making !== 'failed'}
    <div class="personal" data-testid="consent-making">
      <span class="label">Opening your case file</span>
      <h2>Setting up your <em>Docket</em>…</h2>
      <div class="ledger">
        <div class="on"><span class="tick"><Check size={12} aria-hidden="true" /></span><span>Signed in as <b>{data.user?.name ?? data.user?.login}</b></span></div>
        <div class:on={making === 'making'}><span class="tick"><Check size={12} aria-hidden="true" /></span><span>Made your personal Docket</span></div>
        <div class:on={making === 'making'}><span class="tick"><Check size={12} aria-hidden="true" /></span><span>Opened your docket, <b>Me</b></span></div>
      </div>
    </div>
  {:else if data.personal && data.target}
    <div class="personal" data-testid="consent-personal">
      <div class="asker">
        <span class="logo" aria-hidden="true">{data.client.name.slice(0, 1).toUpperCase()}</span>
        <div>
          <span class="label">Asking for access</span>
          <h2>Let {data.client.name} use your <em>Docket</em>?</h2>
        </div>
      </div>
      {#if form && 'problem' in form}<p class="alert" role="alert">{form.problem}</p>{/if}
      <form method="POST" action="?/approve" class="stack">
        <Csrf token={data.csrf} />
        <input type="hidden" name="reach" value="chosen" />
        <p class="muted small">It will be able to look things up and save new memories in:</p>
        <div class="checks" data-testid="consent-dockets">
          {#each data.target.dockets as docket (docket.id)}
            <label class="check">
              <input type="checkbox" name="docket" value={docket.id} checked={docket.slug === 'me'} />
              <span><b>{docket.name}</b><span class="muted small">{docket.slug === 'me' ? 'your personal docket' : docket.space}</span></span>
            </label>
          {/each}
        </div>
        {#if data.client.device}
          <p class="small" data-testid="device-sign-in">It signs in on <b>the device that showed you the code</b>. Only allow this if you just asked it to connect.</p>
        {:else}
          <p class="small" data-testid="redirect-host">
            After you allow it, you go back to <b class="host-inline">{backTo}</b>. Only allow this if you just asked {data.client.name} to connect.
          </p>
        {/if}
        <details class="fold">
          <summary>More options</summary>
          <label>
            Name this connection
            <input name="name" value={data.suggestedName} maxlength="80" required autocomplete="off" data-testid="connection-name" />
          </label>
          <label class="choice">
            <input type="checkbox" name="readOnly" data-testid="connection-read-only" />
            <span>Only let it read, never save</span>
          </label>
        </details>
        <div class="actions end">
          <button class="button ghost" type="submit" formaction="?/deny" formnovalidate>Cancel</button>
          <button class="button accent" type="submit">Allow</button>
        </div>
      </form>
    </div>
  {:else}
    <h2>Allow <span class="client">{data.client.name}</span>?</h2>

    {#if data.client.device}
      <!-- A device sign-in redirects nowhere: the terminal that showed the code collects the token. -->
      <div class="redirect" data-testid="device-sign-in">
        <Laptop size={18} aria-hidden="true" />
        <div>
          <p class="label">It will receive your authorization on</p>
          <p class="host">the device that showed you the code</p>
        </div>
      </div>
    {:else}
      <div class="redirect" class:local={data.client.localApp} data-testid="redirect-host">
        {#if data.client.localApp}
          <Laptop size={18} aria-hidden="true" />
        {:else}
          <ShieldCheck size={18} aria-hidden="true" />
        {/if}
        <div>
          <p class="label">It will receive your authorization at</p>
          <p class="host mono">{data.client.redirectHost}</p>
        </div>
      </div>
    {/if}
    {#if data.client.localApp && !data.client.device}
      <p class="alert warning" role="alert" data-testid="local-app-warning">
        <ShieldAlert size={16} aria-hidden="true" />
        <span>
          <strong>Local app.</strong> This goes to a program on your own computer, and any program there could claim
          {data.client.metadataDocument ? `to be the client described at ${data.client.metadataHost}` : 'this name'}.
          Allow it only if you just started this sign-in from your own MCP client.
        </span>
      </p>
    {/if}
    <p class="muted small">
      {#if data.client.preRegistered}
        Docket Cloud's own client for the docket CLI.
      {:else if data.client.metadataDocument}
        Identified by its metadata at <span class="mono">{data.client.metadataHost}</span>.
      {:else}
        Registered itself with this server; its name is its own claim.
      {/if}
    </p>

    {#if form && 'problem' in form}<p class="alert" role="alert">{form.problem}</p>{/if}

    {#if data.target}
      {#if data.target.account}
        <p class="workspace" data-testid="consent-account">
          <Building2 size={16} aria-hidden="true" />
          <span>
            Account <strong>{data.target.orgName}</strong>: one address for its dockets, each call naming the docket it
            uses. Your access on the whole account: <span class="badge">{data.target.role}</span>
          </span>
        </p>
      {:else}
        <p class="workspace">
          <KeyRound size={16} aria-hidden="true" />
          <span>
            Docket <strong>{data.target.orgName} / {data.target.workspaceName}</strong>. Your access there:
            <span class="badge">{data.target.role}</span>
          </span>
        </p>
      {/if}
      <form method="POST" action="?/approve" class="stack">
        <Csrf token={data.csrf} />
        <label>
          Name this connection
          <input name="name" value={data.suggestedName} maxlength="80" required autocomplete="off" data-testid="connection-name" />
          <span class="muted small">How it shows on Your tokens & connections, and in each docket's activity as you “via” this name.</span>
        </label>
        <fieldset>
          <legend>It may use</legend>
          <label class="choice">
            <input type="radio" name="reach" value="chosen" bind:group={reach} data-testid="reach-chosen" />
            <span>{data.target.account ? 'Only the dockets I choose' : 'These dockets'}</span>
          </label>
          {#if reach === 'chosen'}
            <div class="dockets" data-testid="consent-dockets">
              {#each groups as group (group.key)}
                {#if group.space}<p class="space">{group.space}</p>{/if}
                {#each group.dockets as docket (docket.id)}
                  <label class="choice">
                    <input
                      type="checkbox"
                      name="docket"
                      value={docket.id}
                      checked={docket.id === data.target.workspaceId}
                      disabled={docket.id === data.target.workspaceId}
                    />
                    <span>
                      {docket.name}
                      {#if docket.id === data.target.workspaceId}<span class="muted small">the docket it asked for</span>{/if}
                      {#if docket.readOnly}<span class="muted small">you only read it</span>{/if}
                    </span>
                  </label>
                {/each}
              {/each}
            </div>
          {/if}
          <label class="choice">
            <input type="radio" name="reach" value="all" bind:group={reach} />
            <span>Every docket of {data.target.orgName} you can reach, now and later</span>
          </label>
        </fieldset>
        <label class="choice">
          <input type="checkbox" name="readOnly" data-testid="connection-read-only" />
          <span>
            Read-only
            <span class="muted small"
              >Search, read and ask; never write{data.target.readOnlyHere
                ? data.target.account
                  ? '. You only read these dockets anyway.'
                  : '. You only read this docket anyway.'
                : '.'}</span
            >
          </span>
        </label>
        <div class="actions">
          <button class="button primary" type="submit">Allow</button>
          <button class="button" type="submit" formaction="?/deny" formnovalidate>Deny</button>
        </div>
      </form>
    {:else}
      <p class="alert" role="alert">
        {#if data.personal}
          {makingProblem || 'Your Docket could not be set up.'} You can only deny this request.
        {:else}
          This client asks for a docket, or an account, you do not have access to{data.resource ? ` (${data.resource})` : ''}.
          You can only deny it.
        {/if}
      </p>
      <form method="POST" action="?/deny">
        <Csrf token={data.csrf} />
        <button class="button" type="submit">Deny</button>
      </form>
    {/if}
  {/if}
</AuthFrame>

<style>
  .personal {
    display: grid;
    gap: 1rem;
  }
  .personal h2 {
    font-family: var(--font-serif);
    font-weight: 400;
    font-size: 1.6rem;
    line-height: 1.1;
    margin: 0;
  }
  .personal h2 em {
    font-style: italic;
    color: var(--signal);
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
  .logo {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 10px;
    background: var(--ink);
    color: var(--bg);
    font-weight: 600;
  }
  .checks {
    display: grid;
    gap: 0.5rem;
  }
  .check {
    display: flex;
    gap: 0.7rem;
    align-items: flex-start;
    padding: 0.75rem 0.85rem;
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    background: var(--bg);
    font-weight: 400;
  }
  .check input {
    margin-top: 0.2rem;
    accent-color: var(--signal);
  }
  .check > span {
    display: grid;
    gap: 0.1rem;
  }
  .host-inline {
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }
  .fold {
    font-size: 0.8125rem;
    color: var(--mute);
  }
  .fold summary {
    cursor: pointer;
  }
  .fold label {
    margin-top: 0.6rem;
    color: var(--ink);
  }
  .actions.end {
    justify-content: flex-end;
  }
  .ledger {
    display: grid;
  }
  .ledger > div {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    padding: 0.7rem 0;
    border-bottom: 1px solid var(--rule);
    opacity: 0.25;
    transition: opacity 0.4s;
  }
  .ledger > div:last-child {
    border-bottom: 0;
  }
  .ledger > div.on {
    opacity: 1;
  }
  .tick {
    flex: none;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: 1.5px solid var(--rule-2);
  }
  .ledger > div.on .tick {
    background: var(--ok);
    border-color: var(--ok);
    color: #fff;
  }
  .client {
    color: var(--primary);
  }
  .redirect {
    display: flex;
    gap: 0.75rem;
    align-items: flex-start;
    margin-block: 1rem 0.5rem;
    padding: 0.9rem 1rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--muted);
  }
  .redirect.local {
    border-color: color-mix(in srgb, var(--warn) 60%, transparent);
    background: color-mix(in srgb, var(--warn) 10%, transparent);
  }
  .redirect .label {
    margin: 0;
    font-size: 0.8125rem;
    color: var(--muted-foreground);
  }
  .redirect .host {
    margin: 0.15rem 0 0;
    font-size: 1.15rem;
    font-weight: 600;
    word-break: break-all;
  }
  .warning {
    display: flex;
    gap: 0.5rem;
    border-color: color-mix(in srgb, var(--warn) 60%, transparent);
    background: color-mix(in srgb, var(--warn) 12%, transparent);
  }
  .small {
    font-size: 0.8125rem;
  }
  .workspace {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
  }
  .workspace :global(svg) {
    flex: none;
    margin-top: 0.2rem;
  }
  fieldset {
    display: grid;
    gap: 0.5rem;
    margin: 0;
    padding: 0.8rem 1rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  legend {
    padding-inline: 0.3rem;
    font-size: 0.8125rem;
    font-weight: 600;
  }
  label {
    display: grid;
    gap: 0.3rem;
  }
  .choice {
    display: flex;
    gap: 0.6rem;
    align-items: flex-start;
    font-weight: 400;
  }
  .choice > span {
    display: grid;
    gap: 0.1rem;
  }
  .dockets {
    display: grid;
    gap: 0.4rem;
    padding-left: 1.6rem;
  }
  .space {
    margin: 0.35rem 0 0;
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted-foreground);
  }
  .space:first-child {
    margin-top: 0;
  }
  .choice > span {
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
  }
</style>
