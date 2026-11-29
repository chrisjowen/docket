<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { boldParts } from '$lib/quickstart'

  /** A step's text with its `**bold**` parts in bold. */
  let { text }: { text: string } = $props()
</script>

{#each boldParts(text) as part, i (i)}{#if part.bold}<b>{part.text}</b>{:else}{part.text}{/if}{/each}
