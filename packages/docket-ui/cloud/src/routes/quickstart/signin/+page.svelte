<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { Github, KeyRound, LogIn } from '@lucide/svelte'

  import { redirectTo, useActions } from '$lib/actions'
  import { ApiError, call } from '$lib/api'
  import Frame from '$lib/quickstart/frame.svelte'
  import Steps from '$lib/quickstart/steps.svelte'
  import { href } from '$platform/href'

  let { data, form } = $props()
  /** Where every way in comes back to: opening their Docket. */
  const NEXT = '/quickstart/making'
  const query = `?next=${encodeURIComponent(NEXT)}`

  useActions(
    {
      demo: async () => {
        await call(fetch, 'auth.demo', { body: { next: NEXT } })
        return redirectTo(NEXT)
      },
    },
    (cause) => ({ problem: cause instanceof ApiError ? cause.message : 'Sign-in failed. Try again.' }),
  )
</script>

<svelte:head>
  <title>Get started · Docket</title>
</svelte:head>

<Frame>
  <div class="screen frame">
    <Steps current={0} />
    <div class="card panel">
      <span class="label">Get started{data.signupOpen ? ' · free' : ''}</span>
      <h2>Give your AI a memory you can <em>check</em>.</h2>
      <p class="muted">Sign in and we’ll make your own Docket with a docket called <b>Me</b> for everything your assistant learns about you.</p>
      {#if form && 'problem' in form}<p class="alert" role="alert">{form.problem}</p>{/if}
      <div class="signin-buttons">
        {#each data.oidc as provider (provider.name)}
          <!-- A server route: a full page load. -->
          <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
          <a class="button" href={`${href('/auth/oidc/[provider]', { provider: provider.name })}${query}`} data-sveltekit-reload>
            <LogIn size={17} aria-hidden="true" /> Continue with {provider.label}
          </a>
        {/each}
        {#if data.github}
          <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
          <a class="button" href={`${href('/auth/github')}${query}`} data-sveltekit-reload data-testid="quickstart-github">
            <Github size={17} aria-hidden="true" /> Continue with GitHub
          </a>
        {/if}
        {#if data.password}
          <a class="button" href={`${href('/signin')}${query}`}><KeyRound size={17} aria-hidden="true" /> Sign in with a password</a>
        {/if}
        {#if data.demoLogin}
          <form method="POST" action="?/demo" data-testid="quickstart-demo">
            <button class="button" type="submit">Local preview: continue as {data.demoLogin}</button>
          </form>
        {/if}
      </div>
      <p class="fine">
        {#if data.signupOpen}No waitlist, no card. We only ask for your name and email.{:else}This server is invite-only: sign in with the account you were invited with.{/if}
      </p>
    </div>
  </div>
</Frame>

<style>
  .signin-buttons {
    display: grid;
    gap: 0.6rem;
  }
  .signin-buttons .button,
  .signin-buttons form .button {
    justify-content: flex-start;
    padding-left: 1rem;
    min-height: 3rem;
    font-size: 15px;
    width: 100%;
  }
</style>
