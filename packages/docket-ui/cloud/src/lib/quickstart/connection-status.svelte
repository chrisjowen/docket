<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { Check, LoaderCircle } from '@lucide/svelte'
  import { onMount } from 'svelte'

  import { call } from '$lib/api'

  /**
   * Whether the assistant has signed in yet: the person's connections to their personal account
   * (`me.connections.list`), looked at every few seconds while the page is open. A connection made since the page
   * opened is the one they are making now.
   */
  let { account, label, onconnected }: { account: string; label: string; onconnected?: (name: string) => void } = $props()
  let fresh = $state<string | null>(null)
  let earlier = $state<string | null>(null)

  onMount(() => {
    const opened = Date.now() - 5_000
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = async () => {
      try {
        const { connections } = await call(fetch, 'me.connections.list', { query: { account } })
        const newest = [...connections].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
        const made = newest.find((each) => Date.parse(each.created_at) >= opened)
        if (made) {
          fresh = made.name
          onconnected?.(made.name)
          return
        }
        earlier = newest[0]?.name ?? null
      } catch {
        // Looked at again shortly; the page works without it.
      }
      if (!stopped) timer = setTimeout(look, 3_000)
    }
    look()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  })
</script>

<div class="status" class:ok={fresh} role="status" data-testid="connection-status">
  {#if fresh}
    <span class="tick"><Check size={12} aria-hidden="true" /></span>
    <span>Connected: <b>{fresh}</b></span>
  {:else}
    <LoaderCircle size={16} class="spin" aria-hidden="true" />
    <span
      >Waiting for {label} to sign in…{#if earlier}<span class="mini"> Already connected before: {earlier}.</span>{/if}</span
    >
  {/if}
</div>

<style>
  .status {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    padding: 0.7rem 0.9rem;
    border: 1px dashed var(--rule-2);
    border-radius: var(--radius);
    font-size: 14px;
    color: var(--ink-2);
  }
  .status.ok {
    border-style: solid;
    border-color: color-mix(in srgb, var(--ok) 50%, transparent);
    background: var(--ok-soft);
    color: var(--ink);
  }
  .tick {
    flex: none;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--ok);
    color: #fff;
  }
  .status :global(.spin) {
    flex: none;
    animation: spin 1.2s linear infinite;
    color: var(--mute);
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .status :global(.spin) {
      animation: none;
    }
  }
</style>
