<script lang="ts">
  import { onMount } from 'svelte'
  import { attributesFromForm, evidenceFromForm, type CaptureProblem, type CaptureVocabulary } from '$lib/capture/capture'
  import CapturePanel from '$lib/capture/capture-panel.svelte'
  import { pageSender, OntologyRequestError } from '$lib/schema-client.js'
  import { getWorkspace } from '$lib/workspace.svelte.js'

  /**
   * Docket Cloud's capture forms in the casebook: a new resource, a link, or
   * more evidence, each with the evidence the chosen source asks for. They
   * write through docket open's and docket serve's `/api/records`, the same
   * write an MCP client makes, and the board reads the files again after.
   */
  let { onclose }: { onclose: () => void } = $props()

  type Kind = 'resource' | 'link' | 'evidence'
  type Result = { kind: Kind; id: string; diagnostics: CaptureProblem[]; done?: boolean }

  const workspace = getWorkspace()
  const send = pageSender(workspace.api, '/api/records')
  let vocabulary = $state<CaptureVocabulary | null>(null)
  let canWrite = $state(false)
  let result = $state<Result | null>(null)
  /** What the last capture came to, as Docket Cloud's page says it. */
  let flash = $state<string | null>(null)
  let problem = $state<string | null>(null)

  onMount(() => {
    void send<{
      types: CaptureVocabulary['types']
      relationships: CaptureVocabulary['relationships']
      sources: { name: string; description: string | null; requires: string[]; requires_any: string[] }[]
      location_fields: string[]
      can_write: boolean
    }>('GET', '/vocabulary').then(
      (body) => {
        vocabulary = {
          types: body.types,
          relationships: body.relationships,
          sources: body.sources.map((source) => ({ name: source.name, description: source.description, requires: source.requires, requiresAny: source.requires_any })),
          locationFields: body.location_fields
        }
        canWrite = body.can_write
      },
      (cause: unknown) => (problem = cause instanceof Error ? cause.message : String(cause))
    )
  })

  const field = (form: FormData, name: string) => String(form.get(name) ?? '').trim()

  /** One capture, as Docket Cloud's actions make it from the form's fields. */
  async function oncapture(kind: Kind, form: FormData): Promise<{ ok: boolean }> {
    if (!vocabulary) return { ok: false }
    const id = field(form, 'id')
    const evidence = evidenceFromForm(form, vocabulary.locationFields)
    let body: Record<string, unknown>
    if (kind === 'resource') {
      const type = field(form, 'type')
      const attributes = attributesFromForm(form, vocabulary.types.find((candidate) => candidate.name === type)?.attributes ?? [])
      if (attributes.problems.length) {
        result = { kind, id, diagnostics: attributes.problems, done: false }
        return { ok: false }
      }
      const text = String(form.get('body') ?? '')
      body = { id, type, title: field(form, 'title'), ...(Object.keys(attributes.values).length ? { attributes: attributes.values } : {}), ...(text.trim() ? { body: text } : {}), evidence }
    } else if (kind === 'link') {
      body = { id, rel: field(form, 'rel'), target: field(form, 'target'), evidence }
    } else {
      // `<rel> <target>`: relationship names have no spaces.
      const chosen = field(form, 'link')
      const space = chosen.indexOf(' ')
      body = { id, ...(space > 0 ? { link: { rel: chosen.slice(0, space), target: chosen.slice(space + 1) } } : {}), evidence }
    }
    try {
      const done = await send<{ created: boolean; changed: boolean; diagnostics: CaptureProblem[] }>('POST', `/${kind}`, body)
      const what = kind === 'resource' ? (done.created ? 'Captured' : 'Updated') : kind === 'link' ? 'Linked' : 'Added evidence to'
      result = { kind, id, diagnostics: done.diagnostics, done: true }
      flash = done.changed ? `${what} ${id}. Search picks it up at the next sync.` : `Nothing new: ${id} already holds this.`
      void workspace.load()
      return { ok: true }
    } catch (cause) {
      const diagnostics =
        cause instanceof OntologyRequestError && Array.isArray(cause.body.diagnostics)
          ? (cause.body.diagnostics as CaptureProblem[])
          : [{ severity: 'error' as const, code: 'error', message: cause instanceof Error ? cause.message : 'The capture could not be written.' }]
      result = { kind, id, diagnostics, done: false }
      flash = null
      return { ok: false }
    }
  }
</script>

<div class="schema-page capture-drawer">
  {#if problem}
    <p class="alert" role="alert">{problem}</p>
  {:else if !vocabulary}
    <p class="muted">Reading what the ontology offers…</p>
  {:else if !canWrite}
    <p class="muted">This page cannot write here. <button type="button" class="button small" onclick={onclose}>Close</button></p>
  {:else}
    {#if flash}<p class="flash" role="status">{flash}</p>{/if}
    <CapturePanel
      {vocabulary}
      entities={(workspace.graph?.entities ?? []).map(({ id, type, title }) => ({ id, type, title }))}
      edges={(workspace.graph?.edges ?? []).map(({ source, rel, target }) => ({ source, rel, target }))}
      selected={workspace.selected}
      {result}
      {oncapture}
      {onclose}
    />
  {/if}
</div>

<style>
  .capture-drawer {
    max-height: 100%;
    overflow-y: auto;
  }
</style>
