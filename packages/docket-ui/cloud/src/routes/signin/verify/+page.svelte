<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { LoaderCircle, TriangleAlert } from '@lucide/svelte'
  import { onMount } from 'svelte'

  import { ApiError, call } from '$lib/api'
  import AuthFrame from '$platform/components/auth-frame.svelte'
  import { href } from '$platform/href'

  import AuthPitch from '../auth-pitch.svelte'

  let { data } = $props()

  /** Confirming, then off to where sign-up started; or why not. */
  let problem = $state<string | null>(null)

  onMount(() => {
    // The link's secret leaves the address bar (and the history) once read.
    const token = data.token
    // The browser's own call, keeping the router's state: SvelteKit's is not ready on a page's first load.
    history.replaceState(history.state, '', location.pathname)
    if (!token) {
      problem = 'This link has no token. Open the link from your email again.'
      return
    }
    call(fetch, 'auth.email.verify', { body: { token } })
      .then(({ next }) => {
        // A full load: the page is drawn afresh as the signed-in user.
        location.assign(next)
      })
      .catch((cause: unknown) => {
        problem = cause instanceof ApiError ? cause.message : 'Confirming your email failed. Try the link again.'
      })
  })
</script>

<svelte:head>
  <title>Confirm your email · Docket Cloud</title>
</svelte:head>

<AuthFrame>
  {#snippet pitch()}<AuthPitch />{/snippet}

  <h2>Confirm your email</h2>
  {#if problem}
    <div class="notice" role="alert" data-testid="verify-problem">
      <TriangleAlert size={16} aria-hidden="true" />
      <div><p>{problem}</p></div>
    </div>
    <p class="fine"><a href={href('/signin')}>Sign in</a> · <a href={href('/signup')}>Sign up</a></p>
  {:else}
    <p class="muted waiting"><LoaderCircle size={16} aria-hidden="true" /> Confirming your email and signing you in…</p>
  {/if}
</AuthFrame>

<style>
  .waiting {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
</style>
