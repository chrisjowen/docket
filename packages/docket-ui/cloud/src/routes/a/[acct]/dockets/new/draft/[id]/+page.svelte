<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { ArrowLeft, Sparkles } from '@lucide/svelte'

  import { fail, redirectTo, text, useActions } from '$lib/actions'
  import { ApiError, call } from '$lib/api'
  import { editorClient, refusal, usePlace, type SchemaTrust } from '$lib/schema'
  import Steps from '$platform/components/onboarding/steps.svelte'
  import SchemaEditor from '$schema/schema-editor.svelte'
  import { href } from '$platform/href'
  import { afterFirstDocket, stepNumber } from '$platform/onboarding'
  import { ONBOARDING_DRAFT_COOKIE } from '$lib/onboarding'

  let { data, form } = $props()
  const here = () => ({ acct: data.org.slug, id: data.pending.id })
  const base = $derived(`/api/v1/accounts/${encodeURIComponent(data.org.slug)}/docket-drafts/${encodeURIComponent(data.pending.id)}`)
  const message = (form: FormData) => text(form, 'message').trim() || null
  /** Back to New docket: its space's, when the draft's space is known. */
  const picker = () =>
    data.pending.space ? href('/a/[acct]/s/[space]/new', { acct: data.org.slug, space: data.pending.space.slug }) : href('/a/[acct]/dockets/new', { acct: data.org.slug })

  // The editor's forms, as the server's page posted them: the docket-drafts.* operations.
  const guarded =
    <T,>(action: (form: FormData) => Promise<T>) =>
    async (form: FormData) => {
      try {
        return await action(form)
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 401) throw cause
        return fail(cause instanceof ApiError ? cause.status : 500, refusal(cause))
      }
    }
  useActions({
    save: guarded(async (form) => {
      await call(fetch, 'docket-drafts.update', { params: here(), body: { yaml: text(form, 'yaml'), message: message(form) } })
      return { flash: 'Draft saved.' }
    }),
    discard: guarded(async () => {
      await call(fetch, 'docket-drafts.delete', { params: here() })
      return redirectTo(picker())
    }),
    // "Create docket": made with the editor's text as its first version, and the draft goes.
    publish: guarded(async (form) => {
      const made = await call(fetch, 'docket-drafts.accept', { params: here(), body: { yaml: text(form, 'yaml'), message: message(form) } })
      // Its initial access, chosen on New docket; anything that could not be given shows on its Access tab.
      if (made.problem) return redirectTo(`${href('/a/[acct]/d/[docket]/access', { acct: data.org.slug, docket: made.docket })}?problem=${encodeURIComponent(made.problem)}`)
      // Described during signing up (step 4): on to step 5.
      if (data.onboarding) {
        document.cookie = `${ONBOARDING_DRAFT_COOKIE}=; path=${location.pathname}; max-age=0; samesite=lax`
        return redirectTo(afterFirstDocket(data.org.slug, made.docket))
      }
      return redirectTo(href('/a/[acct]/d/[docket]/ontology', { acct: data.org.slug, docket: made.docket }))
    }),
  })
  const { place, onplace } = usePlace()
  const client = $derived(editorClient({ draft: data.pending.id, csrf: data.csrf, urls: { check: `${base}/check`, score: `${base}/score`, convert: `${base}/convert` }, org: data.org.slug }))
  const template = $derived(data.pending.message?.replace(/^Drafted by AI from /, '') ?? null)
</script>

<svelte:head>
  <title>Review the draft · {data.pending.name}</title>
</svelte:head>

{#if data.onboarding}<Steps current={stepNumber('docket')} />{/if}

<div class="head">
  <div>
    <p class="caption"><span class="label"><Sparkles size={13} aria-hidden="true" /> New docket · drafted by AI</span></p>
    <h1>Review <em>{data.pending.name}</em></h1>
    <p class="muted state" data-testid="draft-status">
      AI drafted this ontology{template ? ` from ${template}` : ''}. Nothing exists yet: change what you like, and
      <strong>Create docket</strong> makes <span class="mono">/d/{data.pending.slug}</span> with it as its first version. Discard
      it to start again.
    </p>
  </div>
  <div class="toolbar">
    {#if data.pending.space}
      <a class="button small" href={href('/a/[acct]/s/[space]/new', { acct: data.org.slug, space: data.pending.space.slug })}><ArrowLeft size={14} aria-hidden="true" /> New docket</a>
    {:else}
      <a class="button small" href={href('/a/[acct]/dockets/new', { acct: data.org.slug })}><ArrowLeft size={14} aria-hidden="true" /> New docket</a>
    {/if}
  </div>
</div>

{#if form && 'flash' in form && form.flash}<p class="flash" role="status">{form.flash}</p>{/if}

<SchemaEditor
  initial={data.pending.yaml}
  draft={{ id: data.pending.id, parentNumber: 0, message: data.pending.message, author: data.pending.author, source: data.pending.source }}
  head={null}
  canPublish={true}
  {client}
  {place}
  {onplace}
  usage={data.usage}
  vocabulary={data.vocabulary}
  trust={data.trust as unknown as SchemaTrust}
  problem={form && 'problem' in form ? (form.problem ?? null) : null}
  diagnostics={form && 'diagnostics' in form && Array.isArray(form.diagnostics) ? (form.diagnostics as string[]) : null}
  publishLabel="Create docket"
/>

<style>
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: start;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 0.5rem;
  }
  h1 {
    margin: 0 0 0.3rem;
    font: 400 clamp(32px, 4.2vw, 50px) / 1 var(--font-serif);
    letter-spacing: -0.015em;
  }
  h1 em {
    color: var(--signal);
  }
  .caption {
    margin: 0 0 8px;
  }
  .caption .label {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }
  .state {
    margin: 0;
    max-width: 48rem;
    font-size: 14px;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
</style>
