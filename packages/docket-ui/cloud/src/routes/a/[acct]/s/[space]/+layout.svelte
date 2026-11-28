<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import SpaceFrame from '$platform/components/shell/space-frame.svelte'

  let { data, children } = $props()
</script>

<SpaceFrame {data}>
  {@render children()}
</SpaceFrame>
