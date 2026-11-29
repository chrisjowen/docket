<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { MailCheck, UserPlus } from '@lucide/svelte'

  import { text, useActions } from '$lib/actions'
  import { ApiError, call } from '$lib/api'
  import AuthFrame from '$platform/components/auth-frame.svelte'
  import { href } from '$platform/href'

  import AuthPitch from '../signin/auth-pitch.svelte'

  let { data, form } = $props()

  // A sign-up answers alike whether or not the email has an account: either way, the next step is in the mailbox.
  useActions(
    {
      signup: async (form) => {
        const email = text(form, 'email').trim()
        const name = text(form, 'name').trim()
        await call(fetch, 'auth.email.signup', { body: { email, password: text(form, 'password'), ...(name ? { name } : {}), next: data.next } }).catch((cause: unknown) => {
          throw Object.assign(cause instanceof Error ? cause : new Error(String(cause)), { email, name })
        })
        return { sent: email }
      },
    },
    (cause) => ({
      problem: cause instanceof ApiError ? cause.message : 'Sign-up failed. Try again.',
      email: (cause as { email?: string }).email ?? '',
      name: (cause as { name?: string }).name ?? '',
    }),
  )
  const query = $derived(data.next === '/' ? '' : `?next=${encodeURIComponent(data.next)}`)
  const sent = $derived(form && 'sent' in form ? String(form.sent) : null)
</script>

<svelte:head>
  <title>Sign up · Docket Cloud</title>
</svelte:head>

<AuthFrame>
  {#snippet pitch()}<AuthPitch />{/snippet}

  {#if sent}
    <h2>Check your email</h2>
    <div class="notice" data-testid="signup-sent">
      <MailCheck size={16} aria-hidden="true" />
      <div>
        <strong>We sent a link to {sent}</strong>
        <p>Open it to confirm your email and finish signing up. It works once, for 24 hours. Nothing there? Check your spam folder, or sign up again.</p>
      </div>
    </div>
    <p class="fine"><a href={`${href('/signin')}${query}`}>Back to sign in</a></p>
  {:else if !data.emailSignup}
    <h2>Sign up</h2>
    <p class="alert" role="alert">This server does not offer sign-up with an email.</p>
    <p class="fine"><a href={`${href('/signin')}${query}`}>Sign in another way</a></p>
  {:else}
    <h2>Create an account</h2>
    <p class="muted">Sign up with your email and a password. We email you a link to confirm the address.</p>
    <form method="POST" action="?/signup" class="fields" data-testid="email-signup">
      <label>
        <span>Name <em>(optional)</em></span>
        <input name="name" autocomplete="name" maxlength="200" value={form && 'name' in form ? String(form.name) : ''} />
      </label>
      <label>
        <span>Email</span>
        <input name="email" type="email" autocomplete="email" required maxlength="254" value={form && 'email' in form ? String(form.email) : ''} placeholder="you@example.com" />
      </label>
      <label>
        <span>Password</span>
        <input name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="1024" aria-describedby="password-hint" />
      </label>
      <small id="password-hint" class="muted hint">At least 10 characters.</small>
      {#if form && 'problem' in form}<p class="alert" role="alert">{form.problem}</p>{/if}
      <button class="button primary" type="submit"><UserPlus size={16} aria-hidden="true" /> Sign up</button>
    </form>
    {#if !data.signupOpen}
      <p class="fine">This server is invite-only: once your email is confirmed, you get in if someone here invited it.</p>
    {/if}
    <p class="switch">Have an account? <a href={`${href('/signin')}${query}`}>Sign in</a></p>
  {/if}
</AuthFrame>
