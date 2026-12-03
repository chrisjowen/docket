<script lang="ts">
  import { onMount } from 'svelte'
  import Bot from '@lucide/svelte/icons/bot'
  import Check from '@lucide/svelte/icons/check'
  import Copy from '@lucide/svelte/icons/copy'
  import KeyRound from '@lucide/svelte/icons/key-round'
  import LogIn from '@lucide/svelte/icons/log-in'
  import Plug from '@lucide/svelte/icons/plug'
  import Terminal from '@lucide/svelte/icons/terminal'
  import { pageSender } from '$lib/schema-client.js'
  import { getWorkspace } from '$lib/workspace.svelte.js'

  /**
   * The MCP page: Docket Cloud's "Connect an agent", read only. Where an agent
   * connects to this docket and how: docket open answers this machine alone,
   * with no credential; docket serve takes a bearer token, made, listed and
   * revoked with `docket serve token` on the server - never from this page -
   * or an OAuth sign-in as one, which the client starts itself.
   */
  type Token = { name: string; prefix: string | null; role: string; scopes: string[]; workspaces: string[]; actsFor: string | null; createdAt: string | null; inConfig: boolean }
  type Connection = { id: string; name: string; token: string; scopes: string[]; createdAt: string; expiresAt: string }
  type Mcp = { mcp: string; auth: 'none' | 'token'; you: Token | null; tokens: Token[] | null; connections: Connection[] | null; signIn: boolean }

  const workspace = getWorkspace()
  const read = pageSender(workspace.api, '/api/mcp')

  let page = $state<Mcp | null>(null)
  let problem = $state<string | null>(null)
  let copied = $state<string | null>(null)

  onMount(() => {
    void read<Mcp>('GET', '').then(
      (body) => (page = body),
      (cause: unknown) => (problem = cause instanceof Error ? cause.message : 'How agents connect could not be read.')
    )
  })

  const address = $derived(page ? `${workspace.api.base || location.origin}${page.mcp}` : '')
  const signIn = $derived({
    claude: `claude mcp add --transport http docket ${address}`,
    json: JSON.stringify({ mcpServers: { docket: { type: 'http', url: address } } }, null, 2)
  })
  const snippets = $derived(
    page?.auth === 'token'
      ? {
          claude: `claude mcp add --transport http docket ${address} \\\n  --header "Authorization: Bearer $DOCKET_TOKEN"`,
          json: JSON.stringify({ mcpServers: { docket: { type: 'http', url: address, headers: { Authorization: 'Bearer ${DOCKET_TOKEN}' } } } }, null, 2),
          curl: `curl -s ${address} \\\n  -H "Authorization: Bearer $DOCKET_TOKEN" -H 'Content-Type: application/json' \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"docket_search","arguments":{"query":"orders"}}}'`
        }
      : {
          claude: `claude mcp add --transport http docket ${address}`,
          json: JSON.stringify({ mcpServers: { docket: { type: 'http', url: address } } }, null, 2),
          curl: `curl -s ${address} \\\n  -H 'Content-Type: application/json' \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"docket_search","arguments":{"query":"orders"}}}'`
        }
  )

  async function copy(id: string, text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      copied = id
      setTimeout(() => (copied = copied === id ? null : copied), 1500)
    } catch {
      copied = null
    }
  }

  const day = (value: string | null) => (value ? value.slice(0, 10) : '-')
  const reach = (token: Token) => (token.workspaces.includes('*') ? 'Every workspace' : token.workspaces.join(', '))
  /** A viewer only reads whatever its scopes say; any other role writes only with a scope that does. */
  const access = (token: Token) => (token.role !== 'viewer' && token.scopes.some((scope) => scope.endsWith(':write') || scope === 'ontology:propose') ? 'As its role' : 'Read-only')
</script>

<div class="h-full min-h-0 overflow-y-auto">
  <div class="schema-page mcp mx-auto max-w-5xl px-4 py-5 sm:px-6">
    <h1>Connect <em>an agent</em></h1>
    {#if problem}
      <p class="alert" role="alert">{problem}</p>
    {:else if !page}
      <p class="muted">Reading how agents connect…</p>
    {:else}
      <p class="muted lede">
        {#if page.auth === 'none'}
          Agents read and write this docket over MCP, at the address below. docket open answers this machine alone, so a client here needs no credential: its writes are
          yours.
        {:else}
          Agents read and write this docket over MCP, always as a token: each token has a role - owner, admin, editor or viewer - and can only be narrowed, never
          widened. Every call is audited.
        {/if}
      </p>

      <section class="card endpoint">
        <span class="label">Endpoint</span>
        <code class="mono" data-testid="endpoint">{address}</code>
        <button class="button small" type="button" onclick={() => copy('endpoint', address)}>
          {#if copied === 'endpoint'}<Check size={14} aria-hidden="true" /> Copied{:else}<Copy size={14} aria-hidden="true" /> Copy{/if}
        </button>
      </section>

      <div class="ways">
        {#if page.signIn}
          <section class="card way" data-testid="sign-in">
            <h2><LogIn size={18} aria-hidden="true" /> By signing in</h2>
            <p class="muted small">
              The client opens a browser, you sign in with a token and allow it - read only if you choose. It acts as that token, never beyond it; its access lasts an hour
              and renews for 30 days, and it stops when the token is revoked. For Claude's custom connectors, give the endpoint alone.
            </p>
            <p class="snippet-label">Claude Code</p>
            <pre class="snippet"><code>{signIn.claude}</code></pre>
            <p class="snippet-label">Claude Desktop, Cursor and other clients' JSON</p>
            <pre class="snippet"><code>{signIn.json}</code></pre>
          </section>
        {/if}
        <section class="card way">
          <h2><Bot size={18} aria-hidden="true" /> {page.auth === 'none' ? 'From this machine' : 'With a token'}</h2>
          {#if page.auth === 'token'}
            <p class="muted small">
              Keep the token in a secret store as <span class="mono">DOCKET_TOKEN</span> and send it as a bearer token, never in a URL.
            </p>
          {/if}
          <p class="snippet-label">Claude Code</p>
          <pre class="snippet"><code>{snippets.claude}</code></pre>
          <p class="snippet-label">Claude Desktop, Cursor and other clients' JSON</p>
          <pre class="snippet"><code>{snippets.json}</code></pre>
          <button class="button small" type="button" onclick={() => copy('json', snippets.json)}>
            {#if copied === 'json'}<Check size={14} aria-hidden="true" /> Copied{:else}<Copy size={14} aria-hidden="true" /> Copy{/if}
          </button>
        </section>
        <section class="card way">
          <h2><Terminal size={18} aria-hidden="true" /> Any HTTP client</h2>
          <p class="muted small">One JSON-RPC message per POST (Streamable HTTP), answered as JSON.</p>
          <pre class="snippet"><code>{snippets.curl}</code></pre>
        </section>
      </div>

      {#if page.auth === 'token'}
        <section class="block">
          <h2><KeyRound size={18} aria-hidden="true" /> Tokens</h2>
          <p class="muted small">
            Tokens are made and revoked on the server, never from this page: <span class="mono">docket serve token create &lt;name&gt; --role viewer</span>,
            <span class="mono">docket serve token list</span>, <span class="mono">docket serve token revoke &lt;name&gt;</span>. A new token is shown once, when it is made.
          </p>
          {#if page.you}
            <p class="small" data-testid="you">
              You are signed in as <strong>{page.you.name}</strong>, <span class="badge">{page.you.role}</span>{#if page.you.actsFor}, writing as {page.you.actsFor}{/if}.
            </p>
          {/if}
          {#if page.tokens}
            <div class="card table-wrap">
              <table class="grid" aria-label="Tokens">
                <thead><tr><th>Token</th><th>Role</th><th>Reaches</th><th>Access</th><th>Acts for</th><th>Created</th></tr></thead>
                <tbody>
                  {#each page.tokens as token (token.name)}
                    <tr data-testid="token-row">
                      <td>
                        <strong>{token.name}</strong>{#if token.inConfig} <span class="badge">in config</span>{/if}
                        {#if token.prefix}<br /><span class="mono small muted">{token.prefix}…</span>{/if}
                      </td>
                      <td class="small">{token.role}</td>
                      <td class="small">{reach(token)}</td>
                      <td class="small">{access(token)}</td>
                      <td class="small">{token.actsFor ?? '-'}</td>
                      <td class="small">{day(token.createdAt)}</td>
                    </tr>
                  {:else}
                    <tr><td colspan="6" class="muted">No tokens reach this docket.</td></tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {:else}
            <p class="muted small">Only an owner's or admin's token lists every token; ask one, or run <span class="mono">docket serve token list</span> on the server.</p>
          {/if}
        </section>
      {/if}

      {#if page.connections}
        <section class="block">
          <h2><Plug size={18} aria-hidden="true" /> Connections</h2>
          <p class="muted small">
            Each MCP client signed in with OAuth{page.tokens ? '' : ' as your token'}. End one with <span class="mono">docket serve connection revoke &lt;id&gt;</span>, or every one
            a token made by revoking the token.
          </p>
          <div class="card table-wrap">
            <table class="grid" aria-label="Connections">
              <thead><tr><th>Connection</th><th>As token</th><th>Access</th><th>Signed in</th><th>Renews until</th></tr></thead>
              <tbody>
                {#each page.connections as connection (connection.id)}
                  <tr data-testid="connection-row">
                    <td><strong>{connection.name}</strong><br /><span class="mono small muted">{connection.id}</span></td>
                    <td class="small">{connection.token}</td>
                    <td class="small">{connection.scopes.some((scope) => scope.endsWith(':write') || scope === 'ontology:propose') ? 'As its token' : 'Read-only'}</td>
                    <td class="small">{day(connection.createdAt)}</td>
                    <td class="small">{day(connection.expiresAt)}</td>
                  </tr>
                {:else}
                  <tr><td colspan="5" class="muted">No client has signed in yet.</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        </section>
      {/if}
    {/if}
  </div>
</div>

<style>
  .lede {
    max-width: 52rem;
  }
  .endpoint {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin: 1.25rem 0 1rem;
    padding: 0.75rem 1rem;
    min-width: 0;
  }
  .endpoint code {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .ways {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr));
    gap: 1rem;
  }
  .way {
    padding: 1rem 1.1rem;
    min-width: 0;
  }
  .way h2,
  .block h2 {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin: 0 0 0.5rem;
    font-size: 1.2rem;
  }
  .block {
    margin-top: 1.5rem;
  }
  .snippet-label {
    margin: 0.75rem 0 0.25rem;
    font-size: 0.8rem;
    color: var(--mute);
  }
  .snippet {
    margin: 0 0 0.5rem;
    padding: 0.6rem 0.75rem;
    border-radius: var(--radius);
    background: var(--sunk);
    font-size: 0.8rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  table {
    width: 100%;
  }
  .small {
    font-size: 0.8125rem;
    overflow-wrap: anywhere;
  }
  @media (max-width: 760px) {
    .ways {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
