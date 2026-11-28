<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { redirectTo, text, useActions } from '$lib/actions'
  import { ApiError, call } from '$lib/api'
  import Home from '$platform/components/home.svelte'

  let { data, form } = $props()

  // Its forms, as the server's page posted them: me.invites.accept and .decline.
  useActions(
    {
      accept: async (form) => redirectTo((await call(fetch, 'me.invites.accept', { params: { id: text(form, 'invite') } })).landing),
      decline: async (form) => ({ declined: (await call(fetch, 'me.invites.decline', { params: { id: text(form, 'invite') } })).account_name }),
    },
    (cause) => ({ problem: cause instanceof ApiError ? cause.message : 'That could not be done. Try again.' }),
  )
</script>

<Home {data} form={form as { problem?: string; declined?: string } | null} />
