# Changelog

Changes to `@chrisjowen/docket-server`.

## 0.15.1

The peer stays `@chrisjowen/docket` `>=0.16.0 <0.19.0`.

- `docket_get` scores the record with the store's confidence port
  (`StoreContext.confidence`) when it has one, as the store already scores
  supersede proposals and the ontology change check: the record's valid
  documents are validated as before, then merged with the port's model in
  place of docket's `confidenceModel` over the people directory. Evidence
  from a source the deployment rates differently - a registered source, a
  connected repository - now reads with the same confidence in `docket_get`
  as everywhere else. Without a port the answer is 0.15.0's.

## 0.15.0

The peer stays `@chrisjowen/docket` `>=0.16.0 <0.19.0`. A host can run its
MCP endpoints on `handleMcp` and its worker on `./runtime` without changing
how they answer, as Docket Cloud's account and personal endpoints and worker
need. Every addition is optional: a host that sets none of them gets 0.14.0's
behaviour, which `src/mcp/handler-0.14.test.ts` checks byte for byte.

- `Authorizer.allowedScopes(principal)` grants per workspace: when present
  it replaces `roleScopes(role, writers)` in `effectiveScopes`, which then
  reads neither `role` nor `ontologyWriters`. It is asked on every request
  and never cached, intersects with the credential's (implied) scopes, and
  an empty list is refused 401. `ToolContext.role()` still answers
  `Authorizer.role`, the subject's role. `unionScopes(principal, ids,
  authorizer)` is what any of several workspaces allows.
- `checkScope(effective, needed, wording?)` and `McpHandlerOptions.wording`
  word the 401s (`grantsNothing`, `denied`) and an empty account's answers.
  `GRANTS_NOTHING` and `DENIED` are docket's words.
- `handleMcp` reads a body as a stream: a declared length over
  `MAX_BODY_BYTES` is not read, and a stream past it is cancelled, answered
  413 as before. `Authenticator.isLive(bearer)` refuses a credential that is
  live nowhere before the body is read. `protocolCheck: 'before-limit'`
  checks `mcp-protocol-version` before the rate limit and the scopes.
- `McpHandlerOptions.resource` may be a `ResourceResolver`: the body is read
  first, and `locate(bearer, message)` answers with the principal and where
  the call landed (`Located`): `chosen`; `unchosen`, offered the union of its
  candidates' scopes, refused by its store, queries, model gate, role and
  source until it names a workspace (`unchosenSource` replaces the source),
  and audited with no workspace; or `empty`, answered without tools, a store or
  a source (`emptyListTool`, `EMPTY_LIST_TOOL`, `EMPTY_ACCOUNT`,
  `EMPTY_ACCOUNT_CALL`). `registry(offered, located)`, and `instructions`
  and `serverInfo` as functions of `located`, word each. `Limiter.check` is
  told where the call landed.
- `McpHandlerOptions.toolOptions(principal)` (`ToolOptions`): `docket_get`'s
  link (`resourceViewer`), its pending proposals in brief (`pendingView`)
  and on a record already superseded (`pendingWhenSuperseded`);
  `docket_add_evidence`'s audit target for proposal evidence
  (`auditProposalTargets: 'both'`: the record and its replacement, or the
  supersession id when the proposal is not found); and `wording` for
  `docket_retire`'s description and `docket_search`'s behind note.
- `writerLabel` may answer `{ label, principal }`, naming the person the
  writer acts for, so that lookup waits for a write too.
- `AskQuery.summary: false` answers `docket_ask` with the grounded retrieval,
  its changes and pending proposals, and no synthesis call.
  `QueryServiceDeps.models` may answer asynchronously, read as the question
  is answered.
- `BoardOptions.pendingOver` and `QueryServiceDeps.pendingOver`: `matches`
  reports a search's open proposals on its matches alone;
  `matches-and-replaced` (the default) also on the records they replaced.
- `StoreScope.label` names a store in the outbox loop's log lines in place of
  its id; the advisory lock keys keep the id. `ReconcileDeps.storesName`
  words the recorded error when the stores cannot be reached ("the stores"
  by default).

## 0.14.0

The peer stays `@chrisjowen/docket` `>=0.16.0 <0.19.0`. The Postgres store's
supersede proposals behave as Docket Cloud's do, so a host can delegate them
to it.

- `overrideProposal` accepts a pending proposal regardless of its score, with
  a reason: the older record goes out of date as if the score had carried it,
  `decidedBy` reads `override:<who>`, the reason is kept sealed with the
  proposal as `override`, and the activity log records it. The caller checks
  the role. It refuses a decided or unknown proposal, a missing reason, and a
  replacement that is itself out of date.
- `confirmProposal` adds the caller's own confirmation to a pending proposal,
  scored like any other evidence (`note`, `Confirmed.` by default).
- Accepting a proposal sets its `updatedAt`, whether its score or an override
  carries it.
- `rejectProposal` records its activity-log event, a `supersede` write
  reading `Rejected the proposal that <by> replaces it: <reason>`, and
  returns its `ingestId`.
- `Supersession` carries `override`, when one was accepted regardless, and
  `liftedAt`, null while it stands.
- A proposal given by id or prefix is trimmed first, and a prefix must be 8
  to 35 characters of hex and dashes: anything else, LIKE's wildcards
  included, names no proposal.
- `appendNotes` stamps its evidence for `the new notes for <id>`, so a
  refusal or warning about that evidence says so.
- `pushDocuments`' advisory lock key starts with `StoreContext.pushLockPrefix`
  where the store sets one (`postgresStore({ pushLockPrefix })`), and with
  `docket:push:` (`PUSH_LOCK_PREFIX`) as before where it does not.

## 0.13.0

The peer stays `@chrisjowen/docket` `>=0.16.0 <0.19.0`. Every addition is
optional: a host that sets none of them scores and words its limits as
before.

- `StoreContext.confidence`, a `ConfidencePort`: `(ontology, workspaceId)`
  returns the confidence model the Postgres store scores with, or a promise of
  it. Supersede proposals (`supersedeResource`, `addProposalEvidence`,
  `pendingProposals`, `openProposals`, `liveSupersessions`,
  `promoteProposals`), the ontology change check's `rescored`, `proposals`
  and classification (`evaluate`, `checkDraft`, `publish`) and publish-time
  promotion all take their model from it, so a host with a source registry
  of its own, as Docket Cloud's trust registry is, scores with that. Without
  it the store scores with docket's `confidenceModel` over `people`, as
  before. `postgresStore` takes `confidence` beside `people`.
- `StoreLimits.messages` (`LimitMessages`): `documents(limit)` and
  `workspaces(limit)` word the refusals at the document limit (`putDocument`
  and the write tools' `document-limit`, `pushDocuments`' `document-limit`)
  and at the workspace limit (`createWorkspace`). `insertWorkspace` takes
  `limitMessage`. Without them the store's own wording stands.

## 0.12.0

The peer is now `@chrisjowen/docket` `>=0.16.0 <0.19.0`. `docket serve`'s
newer options need docket 0.18 or later and are ignored on 0.16 and 0.17.

### The auth entry

- `@chrisjowen/docket-server/auth` exports the scope and role vocabulary on
  its own: `ROLES`, `isRole`, `Role`, `SCOPES`, `SCOPE_LABELS`, `isScope`,
  `impliedScopes`, `parseScopeString`, `roleScopes`, `Scope`,
  `effectiveScopes`, `checkScope` and `Refusal`, the same values the root
  entry exports. It imports no package and no Node built-in and runs nothing
  when it loads, so a browser bundle can use it; the root entry is unchanged.

### The multi-tenant docket-server.yaml

- `loadPlatformConfig` reads and checks a `version: 1`, `mode: multi-tenant`
  `docket-server.yaml`: named, typed sources (Postgres, Neo4j, Qdrant, an
  embedder, a re-ranker, cognee) with who provisions each, the store each
  role uses, model providers, GitHub and local sign-in, the GitHub App, and
  the API-only or inline worker. Secrets are file or environment references,
  never values; every reference is checked before anything starts.
  `readServerConfigFile` and `serverMode` tell the two kinds of file apart.
- `loadServeConfig` refuses a multi-tenant file and a `version` it does not
  read; a file without either reads as before.
- Sign-in beside GitHub: `auth.oidc` names OpenID Connect providers (issuer,
  client id, a client secret reference, a label, scopes), `auth.password`
  lists the people who sign in with a password the operator gives them (each
  a secret reference, and a login with a `.` or `_` so it is never a GitHub
  login), and `auth.access` takes emails, `@domain`s and those logins beside
  GitHub logins. `OidcProvider` and `PasswordUser` describe them.
- Model providers: `openai-compatible` (OpenAI, Ollama, vLLM, LiteLLM or any
  OpenAI-style chat completions API, at a `url`, with an optional key) beside
  `openrouter`, and `ai.models`, the models accounts may choose from for each
  use (`MODEL_USES`: `cypher`, `synthesis`), required for an
  `openai-compatible` provider.

## 0.11.0

Needs `@chrisjowen/docket` 0.16.0: confidence from policies about sources,
people as sources, and supersede as a scored proposal, as its changelog
describes.

### People and who a token acts for

- `docket-server.yaml` takes a `people:` directory - who each person is, the
  names they go by, and the attributes (role, team, flags) the ontology's
  person policies score them by - for every workspace, over files or Postgres.
  A Postgres store takes it as `postgresStore({ people })`, and its canonical
  source and writes read it from the store context.
- A token acts for a person: `docket serve token create --acts-for <person>`,
  or `actsFor` in the config. Its writes stamp that person on each piece of
  evidence (`principal`), evidence it gives without a source is theirs, and a
  `Principal` carries `actsFor`. A token that acts for no one must name a
  source for every piece of evidence.

### Supersede proposals

- `supersedeResource` records a proposal scored by the workspace's policies:
  accepted when its evidence clears `trust.accept`, otherwise pending, the
  older record current. `addProposalEvidence`, `rejectProposal`,
  `promoteProposals` (run after a publish), `openProposals` and
  `pendingProposals` manage them; `liveSupersessions` returns accepted ones and
  pending ones a policy or role now carries.
- `docket_add_evidence` takes `supersession`; `docket_get`, search and ask
  show pending proposals beside the records they touch.
- Migration `core_0002_supersede_proposals` adds the proposal's status, score,
  bar and decision. Every supersession recorded before stays accepted and is
  marked `grandfathered`; a record holds at most one accepted and one pending
  proposal.

### The ontology change check

A change that moves confidence and nothing else is `rescore`, published without
`acceptNarrowing`; the check lists every resource and link it re-scores, and
the supersede proposals it would decide differently. The starter templates
carry the person source and its policies.

## 0.10.0

### `docket_get` draws a resource as its card

`docket_get` carries docket's MCP app, as `docket_search` does, so a host
that draws MCP apps shows the resource it read as its card. The tool's
definition and the app come from `@chrisjowen/docket`, so this needs
`@chrisjowen/docket` 0.15.0.

## 0.9.0

### `docket serve` in containers

`loadServeConfig` takes an environment variable set to nothing as unset, as
Docker Compose and Helm pass an option left out: `DOCKET_PUBLIC_URL=""` or
`DOCKET_PROJECTIONS=""` no longer fail, and `DOCKET_DATABASE_URL=""` serves
from files. A Postgres-backed server also sets an empty `DOCKET_DATABASE_URL`
to its own URL for the postgres projection. Needs `@chrisjowen/docket`
0.14.0. `docket serve`'s image, Compose stack and Helm chart are in docket's
repository ([docs/deploy.md](../../docs/deploy.md)).

## 0.8.0

### `docket serve`

`@chrisjowen/docket-server/serve` is `docket serve`, the self-hosted,
single-tenant Docket server docket's CLI runs
([docs/self-hosting.md](../../docs/self-hosting.md)): the eleven MCP tools at
`/mcp/<workspace>`, static bearer tokens with a role, scopes and workspaces
each (`createToken`, `listTokens`, `revokeToken`, `tokenAuth`), health and
readiness, the documents API `docket cloud` calls at its single-tenant paths,
`docket open`'s page behind a token sign-in, and an audit log of every call.
It keeps its workspaces in projects' own files by default
(`filesBackend`, with no database) or in this package's Postgres store
(`postgresBackend`, with the outbox loop projecting into jsonl, SQLite or
Postgres and the search pipeline answering in-process). `pg` becomes an
optional peer dependency, used only by a Postgres-backed server. It needs
`@chrisjowen/docket` 0.13.0 or later.

### The endpoint and the store

- `handleMcp` takes `tools` and `source`, for a deployment that keeps its
  documents outside this store and offers its own tools with the same names,
  schemas and scopes.
- `pushDocuments` and `checkoutProblem` (`@chrisjowen/docket-server/postgres`):
  `docket cloud push` into the store, ported from Docket Cloud, with the
  store's document limit read from `StoreContext.limits`.

## 0.7.0

### Postgres and SQLite instances in search fusion

`SIGNALS` reads a `postgres` or `sqlite` projection instance's scores as a
`lexical` signal, as it does Neo4j's full-text scores: docket 0.12.0's
Postgres and SQLite adapters rank by full-text unless set to `search:
semantic`, when a deployment names the instance `semantic` in `signals`.
`@chrisjowen/docket` 0.12.0 satisfies the peer dependency as well as 0.11.

## 0.6.0

### One MCP surface with docket's own server

docket's local MCP server now offers the same eleven tools as this core, so
the surface each tool presents - its name, input schema, annotations,
argument checks and answers - is defined once, in docket
(`@chrisjowen/docket/mcp/surface`), and the server's tools are built on it.
The workspace core they write through - how a write becomes a document,
evidence, supersession, and the ontology's change check, migrations and
proposals - moved to docket too (`@chrisjowen/docket/workspace`), so docket
writes a project's files by the same rules. Everything this package exported
is still exported, unchanged, except that:

- `Origin` gains `'local'`, a project's own file as docket's local MCP server
  writes it; a migration rewrites a `local` document as it does a `cloud`
  one.
- `writeAnswer` takes `viewer: string | null` and leaves the revision out of
  its text when there is none.

`src/mcp/parity.test.ts` lists docket's tools beside the server's and fails
when they drift. `@chrisjowen/docket` (`^0.11.0`) is the peer dependency.

## 0.5.0

### The reconcile and search loops

The fifth release moves Docket Cloud's worker loops into the core, at
`@chrisjowen/docket-server/runtime`, completing the shared core.

- **Reconciliation**: `reconciler({ projections })` brings a workspace's
  projections up to its canonical documents from the outbox - manifests in
  Postgres, acknowledged changes only, backoff per instance, a queued rebuild
  resetting each instance once, deleted workspaces purged - over any
  `StoreScope` and a deployment's `ProjectionSet`. `projectInstance`,
  `recordStatus` and `backoffMs` are its parts.
- **The outbox loop**: `outboxLoop` drains every store a `ScopeSource`
  names, one workspace at a time under an advisory lock, woken by
  `NOTIFY docket_outbox` or `kick()`, sweeping on an interval besides.
- **The search pipeline**: `queryService` answers `docket_search` and
  `docket_ask` over the projections through docket's coordinator, with
  reciprocal rank fusion, a cross-encoder re-ranker (`rerankerClient`), the
  fitted relevance cut (`CUT_MODEL`, `RETRIEVAL_CUT_MODEL`, `cut`), the
  unknown-name gate, supersession notes, and a model's summary when one is
  set up. `searchBoard`, `searchCandidates`, `rankCandidates`,
  `changesFound` and `askProjections` are its parts; `fitCut`, `macroScores`
  and `ndcgAt` refit and score it.
- **In the Postgres store**: the sync history (`recordSyncRun`,
  `listSyncRuns`, `syncStanding`, `requestRecheck`) and each projection's
  standing (`indexStatus`, `instanceStatuses`).

## 0.4.0

### The MCP tools and endpoint

The fourth release moves Docket Cloud's MCP tools and its endpoint's
request pipeline into the core, at `@chrisjowen/docket-server/mcp`.

- **The eleven tools**: `docket_search`, `docket_get`, `docket_ask` and
  `docket_ontology` to read; `docket_remember`, `docket_update_notes`,
  `docket_add_evidence`, `docket_retire`, `docket_supersede`,
  `docket_propose_ontology_change` and `docket_publish_ontology_change` to
  write. Each names the scope a call needs (`readTools`, `writeTools`,
  `serverTools`, `registryFor`, `scopeOf`, `isWriteTool`), and runs with a
  `ToolContext`: the workspace, its `StoreRunner`, a `QueryClient` for search
  and ask, a model gate, the writer and role, and `audited` for a write.
- **`handleMcp(request, options)`**: the endpoint as one `Request` to
  `Response` function with no web framework. It refuses a credential in the
  URL, answers a missing or unknown bearer with an RFC 9728 challenge, runs
  the deployment's `Limiter`, cuts the credential to its subject's role now,
  refuses a tool out of reach with `403 insufficient_scope`, and audits each
  request once, a write inside its own transaction. `bearerOf`,
  `credentialInUrl`, `bearerChallenge`, `protectedResourceMetadataUrl`,
  `PROTOCOL_VERSIONS` and `CORS_HEADERS` go with it.
- **The query protocol**: `SearchQuery`, `AskQuery`, `WorkspaceSearch`,
  `AskResponse`, `QueryError`, and `queryClient`, `queryKey` and
  `queryAuthorised` for a query service in another process.

## 0.3.0

### The canonical store on Postgres

The third release moves Docket Cloud's canonical store into the core, at
`@chrisjowen/docket-server/postgres`. It imports no driver: a deployment
passes its own pool.

- **Migrations**: `migrate(pool, { schema })` applies the core tables -
  workspaces, documents and their revisions, ontology versions, adapter
  manifests, the outbox, projection standing, the activity log, workspace
  deletions, sync runs and supersessions - to `public` or any schema, from
  `{{schema}}`-templated SQL, recording them in the schema's own
  `docket_migrations` ledger and refusing one whose text has changed.
  `postgresStore({ pool, schema, codec, limits })` is a `StoreRunner` over
  it.
- **Documents**: `putDocument`, `retireDocument`, `readDocument(s)`,
  `listDocuments`, `listDocumentPage`, `documentHistory` and the rest, every
  body sealed by the store's codec and hash-checked when read.
- **Writes**: `writeResource`, `addEvidence`, `appendNotes`,
  `writeInference`, `retireResource` and `describeResource`, validated
  against the ontology head held `FOR SHARE` in the transaction they commit
  in, with `lockOntologyHead` and `lockResource`.
- **The ontology**: `createDraft`, `updateDraft`, `discardDraft`,
  `checkDraft`, `evaluate`, `publish`, `rollback`, `proposeOntologyChange`,
  `publishOntologyChange` and `createWorkspace`, with `headOf`,
  `listPublished`, `listDrafts` and `versionBy*`.
- **The activity log, supersessions, workspaces and the outbox**:
  `recordIngest`, `listIngests`, `supersedeResource`, `liveSupersessions`,
  `insertWorkspace`, `deleteWorkspace`, `pendingDeletions`,
  `setOntologyMcpRoles`, `enqueue` and others.
- **docket's ports over the store**: `postgresSource` (a `CanonicalSource`)
  and `postgresManifests` (a `ManifestStore`).

In the root entry point:

- **Codecs**: `plaintextCodec()` and `localKeyCodec({ key, keyVersion,
  aad })`, AES-256-GCM with one local key.
- **Document rules**: `pathProblem`, `cloudDocumentPath`, `checkDocument`,
  `DocumentError` and `DOCUMENT_BYTES`.
- **Supersession notes**: `currentRecord`, `changeNote` and `dayOf`.
- **Ports**: `SealedBody` gains an optional `keyVersion`, which the store
  keeps beside each sealed body so a deployment that rotates keys opens each
  with its own; `StoreContext` gains optional `limits` (`StoreLimits`).

## 0.2.0

### The ontology lifecycle, and how writes become documents

The second release moves Docket Cloud's pure logic into the core: everything
here works on values, with no store.

- **The ontology lifecycle**: `checkDraft` and `evaluateDraft` re-validate a
  workspace's documents against a draft, diff the diagnostics with the
  published head's, classify the change as safe, narrowing or breaking, and
  apply a migration's rewrites of server-written documents first. They take
  the workspace as a `WorkspaceSnapshot` and its `StoredDocument`s, which a
  store reads. With them come `compare`, `classify`, `parseDraft`,
  `diffOntologies`, the migrations (`rewriteDocument`, `migrationProblems`,
  `migrationSteps`, `describeMigration`), `importYaml`, `exportYaml` and
  `lintOntology`, `proposedText` and `mergePatch` for proposals, the starter
  `TEMPLATES` (SDLC, a lean service catalogue and blank, generated from
  docket's default ontology), and the lifecycle's errors
  (`OntologyInvalid`, `OntologyBreakingChange`, `OntologyNarrowingChange`,
  `MigrationInvalid`, `StaleDraft` and others).
- **Write building**: `composeDocument` merges a change to one resource into
  its document's Markdown, or makes a new one, keeping the existing layout
  and comments and adding only evidence it does not already hold.
  `stampEvidence` stamps a client's evidence with the writer, the request and
  the time; `appendedNotes`, `sameMeaning`, `splitDocument` and
  `renderDocument` go with it, and the write inputs, `WriteResult` and
  `WRITE_LIMITS` describe a write.
- **Write tool arguments**: `argumentsOf`, `parseEvidence`,
  `parseAttributes`, `requiredText`, `optionalText`, the `EVIDENCE_SCHEMA`
  the write tools publish, and `writeAnswer`, how a write's result reads.

`@chrisjowen/docket` (`^0.10.0`) is now a peer dependency: the core parses
and validates with the host's own docket, so a server validates exactly as
`docket validate` does. `yaml` is a dependency.

## 0.1.0

### The first release: ports, and the scope and role vocabulary

`@chrisjowen/docket-server` is the core a Docket server is built on, shared
by Docket Cloud and a self-hosted, single-tenant server. This first release
carries:

- **Ports**, the interfaces a deployment plugs its storage, auth and tenancy
  into: `Tx`, `DocumentCodec`, `StoreContext`, `StoreRunner`, `ScopeSource`,
  `Principal`, `McpResource`, `Authenticator`, `Authorizer`, `AuditSink`,
  `Limiter`, `ModelGate` and `QueryBackend`.
- **The scope and role vocabulary**: `SCOPES`, `SCOPE_LABELS`, `roleScopes`,
  `impliedScopes`, `parseScopeString`, `isScope`, `ROLES` and `isRole`.
- **Effective permission**: `effectiveScopes` cuts a credential's scopes to
  its subject's role now, read through the `Authorizer` port on every call,
  and `checkScope` answers a 401 or a 403 `insufficient_scope`.

The ontology lifecycle, the Postgres store, the MCP tools and handler, and
the reconcile and search loops follow in later releases.
