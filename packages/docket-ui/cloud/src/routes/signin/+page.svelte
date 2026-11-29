<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { Github, KeyRound, LogIn, Sprout, Ticket } from '@lucide/svelte'

  import { redirectTo, text, useActions } from '$lib/actions'
  import { ApiError, call } from '$lib/api'
  import AuthFrame from '$platform/components/auth-frame.svelte'
  import { href } from '$platform/href'

  import AuthPitch from './auth-pitch.svelte'
  import GoogleMark from './google-mark.svelte'

  let { data, form } = $props()

  // Its forms, as the server's page posted them: auth.password and auth.demo set the session cookie; then on, the
  // page read afresh as the signed-in user.
  useActions(
    {
      password: async (form) => {
        const login = text(form, 'login')
        await call(fetch, 'auth.password', { body: { login, password: text(form, 'password'), next: data.next } }).catch((cause: unknown) => {
          throw Object.assign(cause instanceof Error ? cause : new Error(String(cause)), { login })
        })
        return redirectTo(data.next)
      },
      demo: async () => {
        await call(fetch, 'auth.demo', { body: { next: data.next } })
        return redirectTo(data.next)
      },
    },
    (cause, name) => {
      const message = cause instanceof ApiError ? cause.message : 'Sign-in failed. Try again.'
      return name === 'password' ? { passwordProblem: message, login: (cause as { login?: string }).login ?? '' } : { demoProblem: message }
    },
  )
  const query = $derived(data.next === '/' ? '' : `?next=${encodeURIComponent(data.next)}`)
  // GitHub is the hosted service's sign-in; a server with other providers says which, and may not offer GitHub at all.
  const others = $derived(data.oidc.length > 0 || data.password || data.emailSignup)
  const google = $derived(data.oidc.find((provider) => provider.name === 'google') ?? null)
  const otherOidc = $derived(data.oidc.filter((provider) => provider.name !== 'google'))
  const passwordForm = $derived(data.password || data.emailSignup)
  const buttons = $derived(data.githubReady || data.oidc.length > 0)
  // What the form's first field takes: a listed person's login, a signed-up email, or either.
  const loginLabel = $derived(data.password && data.emailSignup ? 'Email or login' : data.emailSignup ? 'Email' : 'Login')
  /** "1 docket", "1,000 documents". */
  const count = (n: number, one: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : `${one}s`}`
</script>

<svelte:head>
  <title>Sign in · Docket Cloud</title>
</svelte:head>

<AuthFrame>
  {#snippet pitch()}<AuthPitch />{/snippet}

  <h2>Sign in</h2>
  {#if others}
    <p class="muted">Sign in with an account this server trusts. We ask for your profile and email only.</p>
  {:else}
    <p class="muted">Docket Cloud uses your GitHub identity. We ask for your public profile and email only.</p>
  {/if}
  {#if data.error}
    <p class="alert" role="alert">{data.error}</p>
  {/if}
  {#if data.githubReady}
    <!-- A link, not a form: CSP form-action would refuse the redirect on to GitHub. It is a server route, so a full page load. -->
    <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
    <a class="button github" href={`${href('/auth/github')}${query}`} data-sveltekit-reload>
      <Github size={16} aria-hidden="true" /> Continue with GitHub
    </a>
  {:else if !others}
    <span class="button github" aria-disabled="true"><Github size={16} aria-hidden="true" /> GitHub sign-in is not set up yet</span>
  {/if}
  {#if google}
    <!-- A link, like GitHub's: a server route, so a full page load. -->
    <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
    <a class="button provider" href={`${href('/auth/oidc/[provider]', { provider: google.name })}${query}`} data-sveltekit-reload>
      <GoogleMark size={16} /> Continue with {google.label}
    </a>
  {/if}
  {#each otherOidc as provider (provider.name)}
    <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
    <a class="button provider" href={`${href('/auth/oidc/[provider]', { provider: provider.name })}${query}`} data-sveltekit-reload>
      <LogIn size={16} aria-hidden="true" /> Continue with {provider.label}
    </a>
  {/each}
  {#if passwordForm}
    {#if buttons}<p class="or" aria-hidden="true"><span>or</span></p>{/if}
    <form method="POST" action="?/password" class="fields" data-testid="password-signin">
      <label>
        <span>{loginLabel}</span>
        <input
          name="login"
          type={data.password ? 'text' : 'email'}
          autocomplete={data.password ? 'username' : 'email'}
          required
          value={form && 'login' in form ? String(form.login) : ''}
          placeholder={data.password && !data.emailSignup ? 'jo.bloggs' : 'you@example.com'}
        />
      </label>
      <div class="password-field">
        <label>
          <span>Password</span>
          <input name="password" type="password" autocomplete="current-password" required />
        </label>
        {#if data.emailSignup}<a class="aside" href={`${href('/signin/forgot')}${query}`}>Forgot your password?</a>{/if}
      </div>
      {#if form && 'passwordProblem' in form}<p class="alert" role="alert">{form.passwordProblem}</p>{/if}
      <input type="hidden" name="next" value={data.next} />
      <button class="button primary" type="submit"><KeyRound size={16} aria-hidden="true" /> Sign in with password</button>
      {#if data.emailSignup}
        <p class="switch">New here? <a href={`${href('/signup')}${query}`} data-testid="signup-link">Create an account with your email</a></p>
      {/if}
    </form>
  {/if}
  {#if data.demoLogin}
    <form method="POST" action="?/demo" class="demo" data-testid="demo-signin">
      <p class="demo-title"><strong>Local preview</strong>: no password, one click.</p>
      {#if form && 'demoProblem' in form}<p class="alert" role="alert">{form.demoProblem}</p>{/if}
      <input type="hidden" name="next" value={data.next} />
      <button class="button primary" type="submit">Sign in as demo user ({data.demoLogin})</button>
    </form>
  {/if}
  {#if data.signupOpen}
    <div class="notice" data-testid="signup-open">
      <Sprout size={16} aria-hidden="true" />
      <div>
        {#if data.limits.ai_tier === 'free'}
          <strong>Free to start</strong>
          <p>
            Anyone can sign up and create an account. A free account holds {count(data.limits.dockets, 'docket')} of up to
            {count(data.limits.documents_per_docket, 'document')} and {count(data.limits.seats, 'seat')}, with ${data.limits.ai_monthly_usd.toFixed(2)} of AI
            a month on the cheap model.
          </p>
        {:else}
          <strong>Open sign-up</strong>
          <p>
            Anyone can sign up and create an account. An account holds {count(data.limits.dockets, 'docket')} of up to
            {count(data.limits.documents_per_docket, 'document')} and {count(data.limits.seats, 'seat')}, with ${data.limits.ai_monthly_usd.toFixed(2)} of AI
            a month.
          </p>
        {/if}
      </div>
    </div>
  {:else}
    <div class="notice">
      <Ticket size={16} aria-hidden="true" />
      <div>
        <strong>Invite-only</strong>
        <p>Sign-in works for the people this server's operator allows, and for anyone with a pending invite to an account. Not invited? Ask someone in an account here to invite you.</p>
      </div>
    </div>
  {/if}
  <p class="fine quickstart">New here? <a href={href('/quickstart')}>Give your AI a memory in about a minute</a>.</p>
  <p class="fine">By continuing you agree to the beta terms. Tokens you create are shown once and stored only as hashes.</p>
</AuthFrame>

<style>
  .provider {
    width: 100%;
    justify-content: center;
    margin-top: 0.6rem;
    padding-block: 0.7rem;
  }
  .github + .provider {
    margin-top: -0.4rem;
  }
  .or {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-block: 1.25rem 0;
    font-size: 0.8125rem;
    color: var(--muted-foreground);
  }
  .or::before,
  .or::after {
    content: '';
    flex: 1;
    border-top: 1px solid var(--border);
  }
  /* "Forgot your password?" sits at the field's top right, beside its label rather than in it. */
  .password-field {
    position: relative;
  }
  .aside {
    position: absolute;
    top: 0;
    right: 0;
    font-size: 0.8125rem;
  }
  .demo {
    display: grid;
    gap: 0.6rem;
    margin-top: 1rem;
    padding: 0.9rem 1rem;
    border: 1px dashed var(--gilt);
    border-radius: var(--radius);
  }
  .demo-title {
    margin: 0;
    font-size: 0.875rem;
  }
</style>
