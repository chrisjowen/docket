<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import '@fontsource/instrument-serif/latin-400.css'
  import '@fontsource/instrument-serif/latin-400-italic.css'
  import '@fontsource-variable/geist/wght.css'
  import '@fontsource-variable/geist-mono/wght.css'
  import '$platform/../app.css'

  import { redrawn } from '$lib/actions'
  import AppShell from '$platform/components/shell/app-shell.svelte'

  let { data, children } = $props()
</script>

{#if data.user}
  <AppShell user={data.user} orgs={data.orgs} csrf={data.csrf} theme={data.theme}>
    {#key $redrawn}
      {@render children()}
    {/key}
  </AppShell>
{:else}
  <!-- Signed out (signing in): no shell, as the server's pages drew it. -->
  {#key $redrawn}
    {@render children()}
  {/key}
{/if}
