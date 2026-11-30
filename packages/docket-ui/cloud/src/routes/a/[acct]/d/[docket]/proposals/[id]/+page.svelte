<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { useActions } from '$lib/actions'
  import { decisionActions, proposalsPage } from '$lib/proposals'
  import Proposals from '$trust/proposals.svelte'

  let { data } = $props()
  // Decisions on the proposal shown in full; a refusal reads as the server's page worded it.
  useActions(
    decisionActions(() => ({ acct: data.org.slug, docket: data.workspace.slug, id: data.detail?.id ?? null })),
    (cause, decision) => ({ decision, problem: cause instanceof Error ? cause.message : 'That could not be done. Try again.' }),
  )
  const page = $derived(proposalsPage({ acct: data.org.slug, docket: data.workspace.slug }, () => data.status))
</script>

<svelte:head>
  <title>Proposals · {data.workspace.name}</title>
</svelte:head>

<Proposals {data} user={data.user?.login ?? null} links={page.links} ondecide={page.ondecide} />
