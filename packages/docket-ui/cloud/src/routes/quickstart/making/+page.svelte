<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { Check } from '@lucide/svelte'
  import { goto } from '$app/navigation'
  import { onMount } from 'svelte'

  import { ApiError, call } from '$lib/api'
  import Frame from '$lib/quickstart/frame.svelte'
  import Steps from '$lib/quickstart/steps.svelte'
  import { href } from '$platform/href'

  /**
   * "Setting up your Docket…": their personal account and its Me docket, made now (`personal.ensure`) or found when
   * they already have them, then on to picking their assistant.
   */
  let { data } = $props()
  let made = $state<{ account: string; docket: string | null; number: string | null } | null>(null)
  let on = $state(1)
  let problem = $state('')
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

  onMount(async () => {
    try {
      const [answer] = await Promise.all([call(fetch, 'personal.ensure', { body: {} }), pause(500)])
      made = { account: answer.account?.slug ?? '', docket: answer.docket?.name ?? null, number: answer.docket?.number ?? null }
      for (const step of [2, 3, 4]) {
        on = step
        await pause(450)
      }
      await pause(400)
      await goto(href('/quickstart/assistant'), { replaceState: true })
    } catch (cause) {
      problem = cause instanceof ApiError ? cause.message : 'Your Docket could not be set up. Try again.'
    }
  })
  const host = $derived(typeof location === 'undefined' ? '' : location.host)
</script>

<svelte:head>
  <title>Setting up your Docket · Docket</title>
</svelte:head>

<Frame signedIn>
  <div class="screen frame">
    <Steps current={0} />
    <div class="card panel" data-testid="making">
      <span class="label">Opening your case file</span>
      <h2>Setting up your <em>Docket</em>…</h2>
      {#if problem}
        <p class="alert" role="alert">{problem}</p>
        <div class="row"><a class="button" href={href('/')}>Go to your accounts</a></div>
      {:else}
        <div class="ledger">
          <div class:on={on >= 1}><span class="tick"><Check size={12} aria-hidden="true" /></span><span>Signed in as <b>{data.user?.name ?? data.user?.login}</b></span></div>
          <div class:on={on >= 2}>
            <span class="tick"><Check size={12} aria-hidden="true" /></span><span
              >Made your personal Docket {#if made}<span class="docket-no">{host}/a/{made.account}</span>{/if}</span
            >
          </div>
          <div class:on={on >= 3}>
            <span class="tick"><Check size={12} aria-hidden="true" /></span><span
              >Opened your first docket, <b>{made?.docket ?? 'Me'}</b> {#if made?.number}<span class="docket-no">{made.number}</span>{/if}</span
            >
          </div>
          <div class:on={on >= 4}><span class="tick"><Check size={12} aria-hidden="true" /></span><span>Set it up for people, plans, preferences and decisions</span></div>
        </div>
      {/if}
    </div>
  </div>
</Frame>
