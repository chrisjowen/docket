<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import DocumentView from '$documents/document-view.svelte'
  import { href } from '$platform/href'

  let { data } = $props()
  const ws = $derived({ acct: data.org.slug, docket: data.workspace.slug })
  const doc = $derived({ ...ws, path: data.document.path })
</script>

<svelte:head>
  <title>{data.document.title ?? data.document.resourceId} · {data.workspace.name}</title>
</svelte:head>

<DocumentView
  {data}
  links={{
    list: () => href('/a/[acct]/d/[docket]/documents', ws),
    record: (id) => `${href('/a/[acct]/d/[docket]/graph', ws)}#${encodeURIComponent(id)}`,
    revision: (revision) => (revision === null ? href('/a/[acct]/d/[docket]/documents/[...path]', doc) : `${href('/a/[acct]/d/[docket]/documents/[...path]', doc)}?rev=${revision}`),
  }}
/>
