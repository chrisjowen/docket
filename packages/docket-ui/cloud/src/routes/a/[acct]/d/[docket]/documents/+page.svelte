<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { invalidateAll } from '$app/navigation'

  import { ApiError, call } from '$lib/api'
  import DocumentsList from '$documents/documents-list.svelte'
  import { href } from '$platform/href'

  let { data } = $props()
  const docket = () => ({ acct: data.org.slug, docket: data.workspace.slug })
  const ws = $derived({ acct: data.org.slug, docket: data.workspace.slug })
  const refused = (cause: unknown) => ({ problem: cause instanceof ApiError ? cause.message : 'That could not be done. Try again.' })

  /** `documents.import`, as the page's import form did. */
  async function onimport(files: File[]) {
    try {
      const done = await call(fetch, 'documents.import', {
        params: docket(),
        body: { files: await Promise.all(files.map(async (file) => ({ name: file.name, text: await file.text() }))) },
      })
      await invalidateAll()
      const flash = [done.written.length ? `Wrote ${done.written.length} document${done.written.length === 1 ? '' : 's'}.` : '', done.unchanged ? `${done.unchanged} unchanged.` : '']
        .filter(Boolean)
        .join(' ')
      return done.problems.length ? { problem: done.problems.join('\n'), flash } : { flash: flash || 'Nothing to write.' }
    } catch (cause) {
      return refused(cause)
    }
  }

  /** `documents.retire`, as the page's retire form did. */
  async function onretire(path: string) {
    try {
      const done = await call(fetch, 'documents.retire', { params: docket(), query: { path } })
      await invalidateAll()
      return { flash: `Retired ${done.resource_id}.` }
    } catch (cause) {
      return refused(cause)
    }
  }
</script>

<svelte:head>
  <title>Documents · {data.workspace.name}</title>
</svelte:head>

<h1>Documents</h1>
<DocumentsList
  data={{ documents: data.documents, limit: data.limit, head: data.workspace.head ? { number: data.workspace.head.number } : null, write: data.write }}
  lede="{data.workspace.name}'s canonical documents: docket Markdown, each encrypted with {data.org.name}'s data key, every revision kept."
  importNote="Each file is stored at .docket/resources/<type>/<slug>.md from its frontmatter. A file already there becomes a new revision."
  links={{ document: (path) => href('/a/[acct]/d/[docket]/documents/[...path]', { ...ws, path }) }}
  {onimport}
  {onretire}
/>

<style>
  h1 {
    font-size: 2rem;
    margin: 0 0 0.4rem;
  }
</style>
