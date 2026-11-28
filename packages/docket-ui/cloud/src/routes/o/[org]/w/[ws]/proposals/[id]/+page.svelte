<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { apiForms, type Result } from '$lib/forms'
  import { decisionActions } from '$lib/proposals'
  import Proposals from '$platform/components/trust/proposals.svelte'

  let { data } = $props()
  let form = $state<Result | null>(null)
  // Decisions on the proposal shown in full.
  const actions = decisionActions(() => ({ acct: data.org.slug, docket: data.workspace.slug, id: data.detail?.id ?? null }))
</script>

<div use:apiForms={{ actions, done: (result) => (form = result) }}>
  <Proposals {data} {form} />
</div>
