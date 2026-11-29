<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { KeyRound } from '@lucide/svelte'
  import { onMount, untrack } from 'svelte'

  import { ApiError, call } from '$lib/api'
  import AuthFrame from '$platform/components/auth-frame.svelte'
  import { href } from '$platform/href'

  import AuthPitch from '../auth-pitch.svelte'

  let { data } = $props()

  // Kept from the address, which then forgets it: the secret stays out of the history.
  const token = untrack(() => data.token)
  let problem = $state<string | null>(untrack(() => data.token) ? null : 'This link has no token. Open the link from your email again.')
  let sending = $state(false)
  // The browser's own call, keeping the router's state: SvelteKit's is not ready on a page's first load.
  onMount(() => history.replaceState(history.state, '', location.pathname))

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    const form = new FormData(event.currentTarget as HTMLFormElement)
    const password = String(form.get('password') ?? '')
    if (password !== String(form.get('confirm') ?? '')) {
      problem = 'The two passwords are not the same.'
      return
    }
    sending = true
    problem = null
    try {
      const { next } = await call(fetch, 'auth.email.reset', { body: { token, password } })
      location.assign(next)
    } catch (cause) {
      problem = cause instanceof ApiError ? cause.message : 'Setting your password failed. Try again.'
      sending = false
    }
  }
</script>

<svelte:head>
  <title>Choose a new password · Docket Cloud</title>
</svelte:head>

<AuthFrame>
  {#snippet pitch()}<AuthPitch />{/snippet}

  <h2>Choose a new password</h2>
  <p class="muted">Setting it signs you in here and out everywhere else, and revokes your API tokens, the service account tokens you created (issue those again afterwards) and the apps you connected to Docket.</p>
  <form class="fields" onsubmit={submit} data-testid="reset-password">
    <label>
      <span>New password</span>
      <input name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="1024" aria-describedby="new-password-hint" />
    </label>
    <small id="new-password-hint" class="muted hint">At least 10 characters.</small>
    <label>
      <span>New password, again</span>
      <input name="confirm" type="password" autocomplete="new-password" required minlength="10" maxlength="1024" />
    </label>
    {#if problem}<p class="alert" role="alert">{problem}</p>{/if}
    <button class="button primary" type="submit" disabled={sending || !token}><KeyRound size={16} aria-hidden="true" /> Set password and sign in</button>
  </form>
  <p class="switch"><a href={href('/signin/forgot')}>Ask for a new link</a> · <a href={href('/signin')}>Sign in</a></p>
</AuthFrame>
