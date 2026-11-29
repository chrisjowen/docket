<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { UserCheck } from '@lucide/svelte'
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

  // Nothing is sent until the reader chooses a password and submits it: opening the link alone makes no account,
  // and the account it makes has the password typed here, never one chosen by whoever signed the email up.
  async function submit(event: SubmitEvent) {
    event.preventDefault()
    const form = new FormData(event.currentTarget as HTMLFormElement)
    const password = String(form.get('password') ?? '')
    if (password !== String(form.get('confirm') ?? '')) {
      problem = 'The two passwords are not the same.'
      return
    }
    const name = String(form.get('name') ?? '').trim()
    sending = true
    problem = null
    try {
      const { next } = await call(fetch, 'auth.email.verify', { body: { token, password, ...(name ? { name } : {}) } })
      // A full load: the page is drawn afresh as the signed-in user.
      location.assign(next)
    } catch (cause) {
      problem = cause instanceof ApiError ? cause.message : 'Finishing your sign-up failed. Try again.'
      sending = false
    }
  }
</script>

<svelte:head>
  <title>Choose your password · Docket Cloud</title>
</svelte:head>

<AuthFrame>
  {#snippet pitch()}<AuthPitch />{/snippet}

  <h2>Choose your password</h2>
  <p class="muted">Your email is confirmed once you set a password here. Then you sign in with your email and this password.</p>
  <form class="fields" onsubmit={submit} data-testid="verify-password">
    <label>
      <span>Name <em>(optional)</em></span>
      <input name="name" autocomplete="name" maxlength="200" />
    </label>
    <label>
      <span>Password</span>
      <input name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="1024" aria-describedby="password-hint" />
    </label>
    <small id="password-hint" class="muted hint">At least 10 characters.</small>
    <label>
      <span>Password, again</span>
      <input name="confirm" type="password" autocomplete="new-password" required minlength="10" maxlength="1024" />
    </label>
    {#if problem}<p class="alert" role="alert" data-testid="verify-problem">{problem}</p>{/if}
    <button class="button primary" type="submit" disabled={sending || !token}><UserCheck size={16} aria-hidden="true" /> Create account and sign in</button>
  </form>
  <p class="switch"><a href={href('/signin')}>Sign in</a> · <a href={href('/signup')}>Sign up again</a></p>
</AuthFrame>
