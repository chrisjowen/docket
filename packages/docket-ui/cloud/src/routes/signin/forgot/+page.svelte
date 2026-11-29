<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { Mail, MailCheck } from '@lucide/svelte'

  import { text, useActions } from '$lib/actions'
  import { ApiError, call } from '$lib/api'
  import AuthFrame from '$platform/components/auth-frame.svelte'
  import { href } from '$platform/href'

  import AuthPitch from '../auth-pitch.svelte'

  let { data, form } = $props()

  // The answer is the same whether or not the email has an account: the page never says which.
  useActions(
    {
      forgot: async (form) => {
        const email = text(form, 'email').trim()
        await call(fetch, 'auth.email.reset.request', { body: { email, next: data.next } }).catch((cause: unknown) => {
          throw Object.assign(cause instanceof Error ? cause : new Error(String(cause)), { email })
        })
        return { sent: email }
      },
    },
    (cause) => ({ problem: cause instanceof ApiError ? cause.message : 'That did not work. Try again.', email: (cause as { email?: string }).email ?? '' }),
  )
  const query = $derived(data.next === '/' ? '' : `?next=${encodeURIComponent(data.next)}`)
  const sent = $derived(form && 'sent' in form ? String(form.sent) : null)
</script>

<svelte:head>
  <title>Forgot your password · Docket Cloud</title>
</svelte:head>

<AuthFrame>
  {#snippet pitch()}<AuthPitch />{/snippet}

  <h2>Forgot your password?</h2>
  {#if sent}
    <div class="notice" data-testid="reset-sent">
      <MailCheck size={16} aria-hidden="true" />
      <div>
        <strong>Check your email</strong>
        <p>If {sent} has an account here, we sent it a link to choose a new password. It works once, for an hour.</p>
      </div>
    </div>
  {:else if !data.emailSignup}
    <p class="alert" role="alert">This server does not offer email sign-in, so there is no password to reset here. Ask its operator.</p>
  {:else}
    <p class="muted">Enter the email you signed up with, and we will email you a link to choose a new password.</p>
    <form method="POST" action="?/forgot" class="fields" data-testid="reset-request">
      <label>
        <span>Email</span>
        <input name="email" type="email" autocomplete="email" required maxlength="254" value={form && 'email' in form ? String(form.email) : ''} placeholder="you@example.com" />
      </label>
      {#if form && 'problem' in form}<p class="alert" role="alert">{form.problem}</p>{/if}
      <button class="button primary" type="submit"><Mail size={16} aria-hidden="true" /> Email me a link</button>
    </form>
  {/if}
  <p class="switch"><a href={`${href('/signin')}${query}`}>Back to sign in</a></p>
</AuthFrame>
