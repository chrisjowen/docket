<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { useActions } from '$lib/actions'
  import { decisionActions } from '$lib/proposals'
  import Proposals from '$platform/components/trust/proposals.svelte'

  let { data, form } = $props()
  // Decisions on the proposal shown in full; a refusal reads as the server's page worded it.
  useActions(
    decisionActions(() => ({ acct: data.org.slug, docket: data.workspace.slug, id: data.detail?.id ?? null })),
    (cause, decision) => ({ decision, problem: cause instanceof Error ? cause.message : 'That could not be done. Try again.' }),
  )
</script>

<Proposals {data} form={form ?? null} />
