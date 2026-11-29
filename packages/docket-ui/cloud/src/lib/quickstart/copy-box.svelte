<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { Check, Copy } from '@lucide/svelte'

  /** The one thing to copy: shown in full, with a Copy button that says when it worked. */
  let { text, wrap = false, testid }: { text: string; wrap?: boolean; testid?: string } = $props()
  let copied = $state(false)

  async function copy(event: MouseEvent) {
    event.preventDefault()
    event.stopPropagation()
    try {
      await navigator.clipboard.writeText(text)
      copied = true
      setTimeout(() => (copied = false), 1400)
    } catch {
      // No clipboard (an insecure page, a denied permission): the text is there to select.
      const code = (event.currentTarget as HTMLElement).parentElement?.querySelector('code')
      if (code) window.getSelection()?.selectAllChildren(code)
    }
  }
</script>

<div class="copybox" data-testid={testid}>
  <code class:wrap>{text}</code>
  <button class="button small" type="button" onclick={copy} aria-label={copied ? 'Copied' : `Copy ${text}`}>
    {#if copied}<Check size={15} aria-hidden="true" /> Copied{:else}<Copy size={15} aria-hidden="true" /> Copy{/if}
  </button>
</div>

<style>
  .copybox {
    display: flex;
    gap: 0.5rem;
    align-items: stretch;
    min-width: 0;
  }
  code {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    padding: 0.75rem 0.9rem;
    border-radius: var(--radius);
    background: var(--code-block-bg);
    color: var(--code-block-fg);
    font: 13.5px/1.4 var(--font-mono);
    overflow-x: auto;
    white-space: nowrap;
  }
  code.wrap {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .button {
    min-height: auto;
    flex: none;
  }
</style>
