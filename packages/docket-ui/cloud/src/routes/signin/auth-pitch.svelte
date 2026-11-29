<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  /** What the signed-out screens say beside their forms: signing in, signing up, confirming an email, a new password. */
  import { DatabaseZap, Lock, ScrollText } from '@lucide/svelte'
</script>

<h1 class="hero">Your team's memory graph, with the evidence behind every claim.</h1>
<p class="lede">
  Hosted docket for teams: a versioned ontology, Neo4j and mem0 already set up, and MCP your agents connect to
  with OAuth or scoped tokens.
</p>
<ul class="points">
  <li>
    <Lock size={16} aria-hidden="true" />
    <div><strong>Encrypted everywhere</strong><span>TLS on every hop; volumes and backups encrypted; a data key per account.</span></div>
  </li>
  <li>
    <DatabaseZap size={16} aria-hidden="true" />
    <div><strong>Your own databases</strong><span>A Postgres schema, a Neo4j database and Qdrant collections per account.</span></div>
  </li>
  <li>
    <ScrollText size={16} aria-hidden="true" />
    <div><strong>Every call audited</strong><span>OAuth for interactive tools, scoped tokens for CI, instant revocation.</span></div>
  </li>
</ul>
