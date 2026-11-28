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
      () => (data.docket ? href('/a/[acct]/d/[docket]/ask', { acct: data.org.slug, docket: data.docket.slug }) : href('/a/[acct]/ask', { acct: data.org.slug })),
      () => data.org.slug,
    ),
  )
</script>

<AskPage {data} form={form ?? null} />
