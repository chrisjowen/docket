<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { useActions } from '$lib/actions'
  import { askActions } from '$lib/ask'
  import AskPage from '$platform/components/ask/ask-page.svelte'
  import { href } from '$platform/href'

  let { data, form } = $props()
  // Deleting a chat, as the server's page posted it (`chats.delete`).
  useActions(
    askActions(
      () => (data.docket ? href('/o/[org]/w/[ws]/ask', { org: data.org.slug, ws: data.docket.slug }) : href('/o/[org]/ask', { org: data.org.slug })),
      () => data.org.slug,
    ),
  )
</script>

<AskPage {data} form={form ?? null} />
