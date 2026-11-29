<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import type { Snippet } from 'svelte'

  import DocketMark from '$platform/components/shell/docket-mark.svelte'
  import { href } from '$platform/href'

  import './quickstart.css'

  /** The quick start's own frame: the site's header and footer, no app shell, as a first visit sees Docket. */
  let { signedIn = false, children }: { signedIn?: boolean; children: Snippet } = $props()
</script>

<div class="qs">
  <header class="site-head">
    <a class="brand" href={href('/quickstart')}><DocketMark size={26} /> Docket</a>
    <nav aria-label="Quick start">
      <a href={href('/quickstart')}>How it works</a>
      <a href={href('/quickstart/agent')}>For your AI</a>
      {#if signedIn}
        <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
        <a href={href('/')}>Your Docket</a>
      {:else}
        <a href={href('/quickstart/signin')}>Sign in</a>
      {/if}
    </nav>
  </header>
  <main>
    {@render children()}
  </main>
  <footer class="foot">Docket keeps a record your assistant writes to and reads from, with where every fact came from.</footer>
</div>

<style>
  .site-head {
    display: flex;
    align-items: center;
    gap: 1rem;
    max-width: 72rem;
    margin: 0 auto;
    padding: 1.1rem 1.25rem;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 0.55rem;
    font: 600 16px/1 var(--font-sans);
    letter-spacing: -0.01em;
    text-decoration: none;
    color: var(--ink);
  }
  nav {
    display: flex;
    gap: 1.2rem;
    margin-left: auto;
    font-size: 14px;
    color: var(--ink-2);
  }
  nav a {
    text-decoration: none;
    color: inherit;
  }
  nav a:hover {
    color: var(--ink);
  }
  .foot {
    max-width: 72rem;
    margin: 0 auto;
    padding: 2rem 1.25rem 3rem;
    color: var(--mute);
    font-size: 12.5px;
    border-top: 1px solid var(--rule);
  }
  @media (max-width: 760px) {
    nav a:not(:last-child) {
      display: none;
    }
  }
</style>
