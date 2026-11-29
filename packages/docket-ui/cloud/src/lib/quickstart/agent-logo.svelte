<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import type { Agent } from '$lib/quickstart'

  /** An assistant's tile: a neutral letter in its colour, never the vendor's own artwork. */
  let { agent, size = 44 }: { agent: Pick<Agent, 'color' | 'letter'>; size?: number } = $props()
</script>

<span class="logo" aria-hidden="true" style:background={agent.color} style:width="{size}px" style:height="{size}px" style:border-radius="{Math.round(size / 4)}px" style:font-size="{Math.round(size * 0.4)}px"
  >{agent.letter}</span
>

<style>
  .logo {
    flex: none;
    display: grid;
    place-items: center;
    color: #fff;
    font-weight: 600;
    font-family: var(--font-sans);
    line-height: 1;
  }
</style>
