<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { Check } from '@lucide/svelte'

  /** Where the website flow is: Sign in · Your assistant · Connect · Remember · Try it. */
  let { current }: { current: number } = $props()
  const NAMES = ['Sign in', 'Your assistant', 'Connect', 'Remember', 'Try it']
</script>

<div class="steps" aria-label="Progress">
  {#each NAMES as name, i (name)}
    {#if i}<i></i>{/if}
    <span class:on={i === current} class:done={i < current} aria-current={i === current ? 'step' : undefined}>
      {#if i < current}<Check size={10} aria-hidden="true" />{/if}{name}
    </span>
  {/each}
</div>

<style>
  .steps {
    display: flex;
    gap: 0.35rem;
    align-items: center;
    flex-wrap: wrap;
  }
  span {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font: 500 10.5px/1 var(--font-mono);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--mute);
    padding: 5px 7px;
    border-radius: 4px;
  }
  span.on {
    color: var(--signal);
    background: var(--signal-soft);
  }
  span.done {
    color: var(--ok);
  }
  i {
    width: 14px;
    height: 1px;
    background: var(--rule-2);
  }
</style>
