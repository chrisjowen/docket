# Self-hosting Docket: `docket serve`

> **Run it yourself.** This page is for running your own Docket server. To
> use Docket without installing anything, start with Docket Cloud instead:
> [Get started](../README.md#get-started-with-docket-cloud).

`docket serve` runs a self-hosted, single-tenant Docket server. Several
people and agents connect to it over MCP, from wherever they work: Claude Code
on a laptop, an agent in CI, the MCP Inspector. They all read and write the
same ontology and the same documents. It offers the same MCP surface as Docket
Cloud and as docket's own local MCP server (`docket open`): the same eleven
tools, with the same names, input schemas, annotations, argument checks and
result shapes. A parity test holds all three to it
(`packages/server/src/mcp/parity.test.ts`).

By default it needs no database. Each workspace is a project's own docket,
its Markdown files, indexed by the project's own projections (jsonl, unless
the project sets up others). Postgres is an opt-in, as the canonical store
and as a projection, and so is SQLite as a projection.

`docket serve` is part of `@chrisjowen/docket`'s CLI. It runs on
[`@chrisjowen/docket-server`](../packages/server), the core Docket Cloud is
also built on, so it is installed alongside docket:

```bash
npm install -g @chrisjowen/docket @chrisjowen/docket-server
npm install -g pg     # only for a Postgres database
```

To run it in containers instead, use the image `ghcr.io/chrisjowen/docket`,
with the Docker Compose stack or the Helm chart in this repository. See
[Deploying `docket serve`: Docker Compose and Helm](deploy.md), which also
covers where the state lives, backups and what a self-hosted server does not
include.

## Quick start: no database

In a project that has a docket (`docket init` makes one):

```bash
docket serve token create ada --role owner      # shown once; only its hash is kept
docket serve token create ci-bot --role editor
docket serve                                    # http://127.0.0.1:4390, this machine only
```

```text
docket serve http://127.0.0.1:4390  (the projects' own files - no database)
  platform  MCP http://127.0.0.1:4390/mcp/platform  (/srv/platform)
  MCP also at http://127.0.0.1:4390/mcp
  page  http://127.0.0.1:4390/  (sign in with a token)
  health  http://127.0.0.1:4390/healthz, http://127.0.0.1:4390/readyz
  ontology published over MCP by: owner
  docket_ask is off: no ai model configured (docket_search needs none)
```

The workspace is named after the project's directory. Connect an MCP client
with the token in the `Authorization` header:

```bash
claude mcp add --transport http docket https://docket.example.com/mcp/platform \
  --header "Authorization: Bearer dks_…"
```

```json
{
  "mcpServers": {
    "docket": {
      "type": "http",
      "url": "https://docket.example.com/mcp/platform",
      "headers": { "Authorization": "Bearer ${DOCKET_TOKEN}" }
    }
  }
}
```

A client that connects only with OAuth, such as Claude's custom connectors,
needs the endpoint alone (`https://docket.example.com/mcp/platform`): it signs
in through the server (see [Signing in with OAuth](#signing-in-with-oauth)).

To reach it from other machines, listen on every interface (`--host 0.0.0.0`)
behind a reverse proxy that terminates TLS, and set `publicUrl` to the URL
clients use. `docket serve` speaks plain HTTP itself, and warns when it listens
beyond this machine without an `https` `publicUrl`. A token must never cross a
network in the clear.

The server keeps its own state in `.docket-server/` beside its config (or in
the project, with no config file): the tokens file, the OAuth clients and
connections (`oauth.yaml`) and the audit log. Add it to `.gitignore`.

## Where the documents live

### A project's files (the default)

Each workspace is a project directory with a `.docket.yaml`. Writes go
through the same local tools as `docket open`'s MCP server. A
`docket_remember` merges into the resource's document in place, or makes a
new one beside the project's other documents of its type. Supersessions,
published ontology versions and drafts are files under the docket's root too,
so git keeps their history.

**Several writers.** Writes take turns: inside the server, and across
processes on the project's lock file (`.docket/.cache/write.lock`). So
`docket open`'s MCP server, a second `docket serve` and anyone else writing
through docket wait their turn, and nothing is written over. A publish made
against an ontology version that is no longer the head (`expectedHead`) is
refused, so two people cannot publish over each other's change.

**Search.** The project's projections are synced after every write, one sync
at a time, and once a minute for files changed beside the server (a
`git pull`, say). With no adapters configured beyond `docket init`'s, that is
the jsonl index in `.docket/.index`. To use SQLite or Postgres for search, add
it to the project as usual (`docket adapter add sqlite`).

### Postgres (opt in)

Set `database.url`, or `DOCKET_DATABASE_URL`:

```bash
DOCKET_DATABASE_URL=postgres://docket:…@db:5432/docket docket serve
```

The canonical store is then the same store Docket Cloud runs, in one schema
(`database.schema`, `public` by default), migrated on start. Writes are
serialised by the store's row locks and `expectedHead`. Each configured
workspace is created on first start. Its first ontology is its `ontology`
file, else its project's (when it has a `path` with a docket), else docket's
default (`sdlc`). An outbox loop projects every write into the configured
`projections`, in-process:

| `projections` entry | Where the index lives | Needs |
| --- | --- | --- |
| `jsonl` (the default) | `<dataDir>/index/<workspace>/.index` | nothing |
| `sqlite` | one file under `<dataDir>/index/<workspace>/` | `better-sqlite3` |
| `postgres` | its own schema in the same database (`urlEnv: DOCKET_DATABASE_URL`) | `pg` |
| `{ id, module, config }` | any docket adapter, configured as in `.docket.yaml` | its package |

Document bodies are stored as plaintext by default. With
`codec: { localKey: { file: ./docket.key } }` (or `DOCKET_CODEC_KEY_FILE`),
they are sealed with AES-256-GCM under one key: 32 random bytes, or their hex
or base64, kept outside the database (`openssl rand -hex 32 > docket.key`).
The search index is plaintext either way.

The page's graph is read from the store. Its questions, adapter status and
evidence views are not yet served over Postgres: ask over MCP.

## Configuration

`docket serve` reads `--config <file>`, else `$DOCKET_SERVE_CONFIG`, else
`docket-server.yaml` in the working directory if there is one. The environment
overrides the file, and the command line overrides both. Paths in the file
resolve from its directory.

```yaml
# docket-server.yaml
listen: { host: 0.0.0.0, port: 4390 }
publicUrl: https://docket.example.com      # what clients reach it at; links and challenges use it
dataDir: ./state                           # tokens and the audit log (and a Postgres server's projections)

workspaces:
  - slug: platform                         # /mcp/platform
    path: /srv/platform                    # files: the project; Postgres: where a new workspace's ontology comes from
  - slug: research
    path: /srv/research
    # ontology: ./research.yaml            # Postgres: the ontology a new workspace starts with

# database:                                # leave out for no database
#   url: postgres://docket:…@db:5432/docket   # or urlEnv: DATABASE_URL
#   schema: public
# codec: { localKey: { file: ./docket.key } }
# projections: [jsonl]                     # Postgres only: jsonl, sqlite, postgres, or { id, module, config }

auth:
  tokensFile: ./state/tokens.yaml          # where `docket serve token` keeps hashes
  tokens: []                               # or tokens given here, read-only: { name, sha256, role, scopes, workspaces, actsFor }

ontology:
  mcpWriters: [owner]                      # roles whose tokens may publish the ontology over MCP

# people:                                  # who tokens act for, and what policies may trust about them
#   dana: { name: Dana Ruiz, aliases: [dana@acme.com], role: lead, team: payments, flags: [reviewer] }
#   tom: { role: intern }

# ai: { provider: claude, model: haiku }   # or { provider: ollama, model: qwen2.5:7b, url: http://ollama:11434 }
ui: true                                   # the page, behind a token sign-in
```

| Variable | Sets |
| --- | --- |
| `DOCKET_SERVE_CONFIG` | the config file |
| `DOCKET_SERVE_HOST`, `DOCKET_SERVE_PORT` | `listen` |
| `DOCKET_PUBLIC_URL` | `publicUrl` |
| `DOCKET_DATA_DIR` | `dataDir` |
| `DOCKET_WORKSPACES` | `workspaces`: `platform,research`, or `platform=/srv/platform,…` |
| `DOCKET_DATABASE_URL`, `DOCKET_DATABASE_SCHEMA` | `database`: opts into Postgres |
| `DOCKET_CODEC_KEY_FILE` | `codec: { localKey: { file } }` |
| `DOCKET_PROJECTIONS` | `projections`: `jsonl,sqlite` |
| `DOCKET_TOKENS_FILE` | `auth.tokensFile` |
| `DOCKET_ONTOLOGY_MCP_WRITERS` | `ontology.mcpWriters`: `owner,admin` |
| `DOCKET_SERVE_UI` | `ui`: `false` turns the page off |

## Tokens, roles and scopes

There are no accounts. Every caller holds a static bearer token, each with a
role, or signs in with one through OAuth (see
[Signing in with OAuth](#signing-in-with-oauth)):

| Role | May |
| --- | --- |
| `viewer` | search, get, ask, read the ontology |
| `editor` | also write (remember, update notes, add evidence, retire, supersede) and propose ontology changes |
| `admin`, `owner` | the same, and rebuild the projections; publish the ontology over MCP when `ontology.mcpWriters` names their role |

```bash
docket serve token create ada --role owner
docket serve token create ci-bot --role editor --workspace platform --scopes docket:read,docket:write
docket serve token create dana-agent --role editor --acts-for dana
docket serve token list
docket serve token revoke ci-bot
```

- A token is shown once, when it is made, and the server keeps only its
  SHA-256. Tokens begin `dks_`.
- Its role and its scopes are both upper bounds. On every call the server cuts
  the token's scopes to what its role allows now. `ontology:write` (publishing)
  is effective only while `ontology.mcpWriters` names the role, so by default
  only owners publish over MCP. An editor's token simply does not list
  `docket_publish_ontology_change`, and a call to it is refused with
  `403 insufficient_scope`. The publish itself checks the role again before it
  writes, so a mis-wired setting cannot let an editor through.
- `--workspace` limits a token to some workspaces. Without it, it opens every
  workspace the server serves.
- The tokens file is re-read when it changes, so a revoked token, or one
  whose role changed, takes effect on its next call. No restart is needed.
- Tokens go in the `Authorization: Bearer` header only. A request with a token
  in its URL is refused with 400, since URLs end up in logs. Thirty refused
  credentials in a minute from one address are answered with 429 for the rest
  of that minute.
- Tokens can also be given in the config file (`auth.tokens`, with their
  `sha256`), for a deployment that mounts its secrets. The token commands do
  not change those.
- `--acts-for <person>` (`actsFor` in the config) names the person a token
  acts for, as `people` names them. Its writes are stamped with that person
  (`principal` on each piece of evidence), and evidence it gives without a
  source is that person's, scored by their role, team and flags under the
  ontology's person policies. A token that acts for no one must name a source
  for every piece of evidence. Evidence that cites someone else counts as the
  token's person until that one confirms it with evidence of their own.
- `people` is the server's people directory, for every workspace: who each
  person is, the other names they go by (`aliases`), and the attributes the
  ontology's person source lets the directory set. It takes the place of a
  files workspace's own `.docket/people.yaml`. Only whoever edits the server's
  config can change it, which is what lets policies trust it.

Every request that authenticates is recorded in `<dataDir>/audit.jsonl`: who,
what, the outcome, the latency and the resource it named. Its arguments are
recorded only as a digest, since they hold the workspace's content. Refused
credentials are recorded too.

## Signing in with OAuth

MCP clients that connect only with OAuth sign in through the server, as the
MCP authorization spec describes. The client finds the server from the MCP
endpoint's `401` (`WWW-Authenticate: Bearer resource_metadata=…`), registers
itself (`POST /oauth/register`, open, public clients only, with redirect URIs
that are `https` or `http` on the client's own machine) and sends the person
to `/oauth/authorize`. There they sign in with one of the server's tokens, or
are signed in already on the page, and allow the client, read only if they
choose. The client trades the code for tokens at `/oauth/token`, with PKCE
(`S256` only), for the workspace its `resource` names.

A server with no accounts lets a connection act as a token, never beyond it:

- Its scopes are what was asked for and allowed, cut to the token's on every
  call; its role is the token's, read on every call.
- Revoking the token ends every connection made with it.
- Access tokens (`dka_…`) last an hour; refresh tokens (`dkr_…`) last 30 days
  and are replaced each time they are used.
- `docket serve connection list` lists connections, and
  `docket serve connection revoke <id>` ends one. The MCP page lists them too:
  every one to an owner or admin, each token's own to the rest.
- Only hashes are kept, in `<dataDir>/oauth.yaml`; codes are kept in memory
  for a minute. Writes made through a connection are labelled
  `<client> as <token> via docket serve`, and each sign-in is audited as
  `oauth.authorize`.

Serve it over `https` (an `https` `publicUrl`), as for tokens: the issuer and
every endpoint the metadata names come from it.

## Endpoints

| | |
| --- | --- |
| `POST /mcp/{workspace}` | the workspace's MCP endpoint: Streamable HTTP, one JSON-RPC message per POST, JSON answers, no sessions (as in [docs/mcp.md](mcp.md)) |
| `POST /mcp` | the same, when the server serves one workspace |
| `POST /mcp/{org}/{workspace}` | the same, at Docket Cloud's path; the org is ignored |
| `GET /.well-known/oauth-protected-resource/mcp/…` | the resource's metadata (RFC 9728): bearer tokens in the header, and this server as its authorization server |
| `GET /.well-known/oauth-authorization-server` | the authorization server's metadata (RFC 8414) |
| `POST /oauth/register`, `/oauth/authorize`, `POST /oauth/token` | OAuth sign-in for MCP clients: registration (RFC 7591), the person's consent, and tokens |
| `GET /healthz` | the process is up: `{ status, service, version, store }` |
| `GET /readyz` | it can answer: its projects can be read, or its database reached (503 otherwise) |
| `/api/w/{workspace}/me`, `…/documents`, `…/documents/push` | the documents API `docket cloud` calls; also at `/api/o/{org}/w/{workspace}/…` |
| `POST /api/w/{workspace}/rebuild` | an owner or admin resets the workspace's projections and projects everything again |
| `/login`, `/logout`, `/` | `docket open`'s page, after signing in with a token |

## `docket cloud` against `docket serve`

The documents API is the same as Docket Cloud's, for one tenant, so
`docket cloud link`, `push`, `pull` and `status` work against the server with
a token in an environment variable:

```bash
docket cloud link self/platform --url https://docket.example.com --token-env DOCKET_TOKEN
DOCKET_TOKEN=dks_… docket cloud push              # this checkout's files, validated as one push
DOCKET_TOKEN=dks_… docket cloud pull --resources  # what was written on the server
```

Any org name will do: the server has one tenant. `docket cloud login` is for
Docket Cloud's sign-in, which a self-hosted server does not have, so use
`--token-env`.

Over files, a push writes the checkout's documents into the project at their
paths, and `<root>/pushed.yaml` records which checkout each came from. A
checkout's next push updates or removes only its own documents. A path that
already holds another document is refused, unless the text is the same. A
document must be under the project's docket root, and every changed document
is validated against the ontology before anything is written. Over Postgres,
pushed documents are `cli` documents keyed by the checkout, as in Docket Cloud.

## The page

With `ui` on (the default), the server serves `docket open`'s page. The
browser signs in at `/login` with a token, which is checked there and never
kept: the browser gets an opaque, `HttpOnly`, `SameSite=Lax` session cookie
for twelve hours, which ends early if the token is revoked or its scopes
narrow below `docket:read`. It browses the graph, asks and searches, and
shows evidence and how the index stands. It never starts a sync, since the
server keeps the index in sync itself. On a files workspace its Schema page
also edits the ontology as the signed-in token's scopes allow:
`ontology:propose` saves drafts, and `ontology:write` (as `ontology.mcpWriters`
leaves it) publishes and rolls back. Each such change is recorded in the audit
log. Its Proposals page decides supersede proposals, and its Documents page
imports and retires documents, with `docket:write` (see the README's
`/api/proposals` and `/api/documents`); these are audited too. Its Browse
page's capture forms write a new resource, a link or more evidence, also
with `docket:write` and audited (the README's `/api/records`). Its Activity
page reads the docket's changes back (the README's `/api/activity`). Its
Overview page gives the docket's key figures and latest filings, and the
workspace's own MCP address (`/mcp/{workspace}`, as its `GET /api/health`
reports it) for connecting an agent. Its MCP page shows that address with
client snippets, the signed-in token's name and role and, to an owner's or
admin's token, every token that reaches the workspace (names, roles, scopes
and prefixes only, never a token), and the MCP clients signed in with OAuth;
tokens are still made and revoked only with `docket serve token`, and
connections ended with `docket serve connection revoke`. Its Settings page shows the project's
`.docket.yaml` read only (adapter instances without their own configuration),
with the server's `ai` model in place of its `summarize`. Over Postgres the Schema, Proposals,
Documents, Activity and Settings pages, the Overview's latest filings and
Browse's capture forms are not served yet. The rest of the page reads only. Its answers are summarised with the server's `ai` model, and
not at all without one.

## `docket_ask`

`docket_ask` writes a summary with a model. Without `ai` set, it answers that
asking is off on this server, and `docket_search`, which needs no model,
works as before. Set `ai` to the same model sections `.docket.yaml`'s
`summarize` takes: the `claude` CLI (`{ provider: claude, model: haiku }`,
signed in on the server), or an Ollama model
(`{ provider: ollama, model: qwen2.5:7b, url: http://ollama:11434 }`).

## Running it

- **Health.** Point the load balancer at `/readyz` and the liveness check at
  `/healthz`.
- **Rebuilding.** `docket serve --rebuild` resets every workspace's
  projections and projects everything again before it answers.
  `POST /api/w/{workspace}/rebuild` with an owner's or admin's token does one
  workspace while the server runs. Projections are derived data and can be
  rebuilt from the canonical documents at any time.
- **Backups.** Over files, the project is the backup: commit it, or snapshot
  the volume. Over Postgres, `pg_dump` the database, and keep the codec key
  with it.
- **Stopping.** `SIGINT` or `SIGTERM` stops taking requests, waits for the
  sync in hand (or, over Postgres, the workspace being projected), then
  exits.

## The multi-tenant server

Everything above is the single-tenant server. The same two commands also run
the multi-tenant Docket server, the one the hosted Docket Cloud runs: accounts
with their dockets and members, sign-in with GitHub, Google, any OpenID
Connect provider, a password you give someone or an email and password they
sign up with, Docket's own OAuth for MCP
clients and the CLI's device sign-in, per-account encryption keys, the
hash-chained audit log, rate limits and AI budgets, enrichment and
consolidation, repository sync, and the web app. Its source is in
[`platform/`](../platform), licensed AGPL-3.0-only (see
[`LICENSING.md`](../LICENSING.md)).

A `docket-server.yaml` with `version: 1` and `mode: multi-tenant` selects it:

```bash
docket serve --config docket-server.yaml          # an install: production unless the file says otherwise
docket open  --config docket-server.yaml          # a local preview: development, and opens the browser
docket serve --config docket-server.yaml --no-ui  # headless: the API, MCP and OAuth, no pages (host the web UI apart)
docket serve --config docket-server.yaml --no-worker  # the API without the worker in this process
docket serve worker --config docket-server.yaml   # the worker alone, as a separate process
```

One process serves the API (`/api/v1`), MCP (`/mcp` for the signed-in
person's own account, `/mcp/{account}` for every docket of an account,
`/mcp/{account}/{docket}` for one), OAuth, sign-in, the setup instructions
AI assistants follow (`/AGENTS.md`) and the web app on one port, and runs the worker beside them, which projects
every docket into the graph and vector stores and answers `docket_search` and
`docket_ask`. A file without `mode` is the single-tenant server, unchanged;
`docket open` without `--config` is unchanged too.

The [multi-tenant Compose and Helm profiles](deploy.md#multi-tenant-installs)
run the same file with backing services and an optional separate worker.

### Its configuration

Every source is named and typed, and every secret is a reference to a mounted
file (`{ file: <path> }`) or a named environment variable
(`{ env: <NAME> }`), never the value itself. The file is checked whole before
anything starts: an unknown setting, a missing file or variable, or a
combination this release does not support is an error that says what to
change.

```yaml
version: 1
mode: multi-tenant
# environment: production         # the default for docket serve; docket open defaults to development
listen: { host: 0.0.0.0, port: 4390 }
publicUrl: https://docket.example.com   # needed beyond loopback: the origin behind your TLS proxy
ui: { enabled: true }              # false, or --no-ui: headless
worker: { mode: inline }           # or off: the API alone

sources:
  pg:
    type: postgres
    provisioning: external         # an operator-run Postgres (bundled: one the installer runs)
    url: { file: /run/secrets/docket/pg-app-url }          # the request role
    migrationUrl: { file: /run/secrets/docket/pg-admin-url } # the role that migrates and makes each account's role
    tlsCa: { file: /run/secrets/docket/pg-ca }
    encryptionKey: { file: /run/secrets/docket/kek }      # 32 random bytes, base64; back it up with the database
  graph:
    type: neo4j
    provisioning: managed          # a Neo4j pod per account, through the Kubernetes API
    driver: kubernetes
    kubernetes: { namespace: docket, storageClass: standard, issuer: docket-internal-ca }
  vectors: { type: qdrant, provisioning: bundled, url: https://qdrant:6333, apiKey: { file: /run/secrets/docket/qdrant-key } }
  embed: { type: embedder, provider: ollama, url: https://embedder:11434, model: nomic-embed-text, dimensions: 768 }
  # rank: { type: reranker, url: https://reranker:8443 }
  # cognee: { type: cognee, url: https://cognee:8443, apiKey: { file: … }, gatewayKey: { file: … } }

defaults:
  stores: { records: pg, graph: graph, search: vectors, embedder: embed }  # optional with one source of each type

ai:
  providers:
    primary: { kind: openrouter, apiKey: { file: /run/secrets/docket/openrouter-key } }  # or provisioningKey: a key per account
    # local: { kind: openai-compatible, url: http://ollama:11434/v1 }   # OpenAI, Ollama, vLLM, LiteLLM...
  # primary: local                 # which one the server calls, when there are several
  # models: { cypher: [qwen2.5:7b], synthesis: [llama3.1:8b] }   # what accounts may choose; needed for openai-compatible

auth:                              # turn on any of these, together or alone
  github: { clientId: Iv1.example, clientSecret: { file: /run/secrets/docket/github-client-secret } }
  google: { clientId: 1234.apps.googleusercontent.com, clientSecret: { file: /run/secrets/docket/google-client-secret } }
  oidc:
    sso:                           # any OpenID Connect provider; the name is in its callback URL
      issuer: https://identity.example.com
      clientId: docket
      clientSecret: { file: /run/secrets/docket/oidc-client-secret }
      label: Example SSO           # "Continue with Example SSO"
  password:
    users:                         # people you give a password; the list is the config's
      - { login: ops.admin, email: ops@example.com, password: { file: /run/secrets/docket/ops-admin-password } }
    selfService: true              # and anyone may sign up with an email, choosing a password on the emailed link
  access:
    signup: invite-only                       # the default; open: anyone who signs in may create an account
    allow: [ada, '@example.com', ops.admin]   # invite-only: besides members and invitees, GitHub logins, emails, @domains, other logins
    admins: [ada, ops.admin]                  # platform administrators: logins or emails

mail:                              # how invite and sign-in emails are sent; email sign-up needs it
  smtp: smtp://smtp.example.com:587   # STARTTLS; smtps://host:465 for TLS from the start
  from: 'Docket <docket@example.com>'
  user: docket
  password: { file: /run/secrets/docket/smtp-password }

integrations:
  github:
    app: { id: 123456, slug: docket-example, privateKey: { file: /run/secrets/docket/github-app.pem }, webhookSecret: { file: /run/secrets/docket/github-webhook } }

# limits: { accounts: 200 }
# proxy: { addressHeader: x-forwarded-for, xffDepth: 1 }
```

| Setting | What it is |
| --- | --- |
| `sources.<name>` | `postgres` (required: every account lives in it), `neo4j`, `qdrant`, `embedder`, `reranker`, `cognee`. `provisioning` says who runs it: `external` (you), `bundled` (your installer, beside the server) or `managed` (the server makes one per account: Neo4j on Kubernetes). |
| `defaults.stores` | Which source each role uses: `records`, `graph`, `search`, `embedder`, `reranker`, `cognee`. Needed only when there are two sources of a type. |
| `worker.mode` | `inline` needs a graph, a search and an embedder source. `off` runs the API alone; search, Ask and projections wait for a worker. Use `docket serve worker --config docket-server.yaml` and a TLS-protected query listener when the worker runs separately. |
| `limits.accounts` | The account limit: 8 unless set; 200 with `auth.access.signup: open`. A bundled Neo4j enforces a limit of one. |
| `ai.providers` | `openrouter`, with a shared `apiKey` and/or a `provisioningKey` that gives each account a key capped at its budget; or `openai-compatible`, any OpenAI-style chat completions API at a `url`, with an optional `apiKey`. `ai.primary` picks one when there are several. Without one, AI is off and search still works. |
| `ai.models` | The models accounts may choose from, for `cypher` (graph queries, extraction) and `synthesis` (answers), the first of each the default. Optional for OpenRouter, which has its own list; needed for `openai-compatible`. |
| `auth.github` | Sign-in with a GitHub OAuth App of your own, called back at `<publicUrl>/auth/github/callback`. |
| `auth.google` | Sign-in with Google: an OAuth client of your own, `clientId` and `clientSecret`. Called back at `<publicUrl>/auth/oidc/google/callback`. Always Google's own issuer, accounts.google.com; `issuer` stands a test's fake issuer on this machine in for it, outside production only. |
| `auth.oidc.<name>` | Sign-in with an OpenID Connect provider: `issuer`, `clientId`, `clientSecret`, and optionally `label` and `scopes` (default `profile email`). Called back at `<publicUrl>/auth/oidc/<name>/callback`. |
| `auth.password.users` | People who sign in with a login and a password you give them: `login`, `password`, and optionally `name` and `email`. |
| `auth.password.selfService` | `true`: anyone may sign up with an email, choose their password on the page an emailed link opens, and reset a forgotten password by another. `users` may then be left out. Default `false`. |
| `auth.local` | `{ login }`: one-click sign-in as that login, with no provider: on loopback and outside production only, for a local preview. |
| `auth.access` | `signup`: `invite-only` (the default), or `open`, where anyone a sign-in provider vouches for may sign in and create an account. `allow`: on an invite-only server, who may sign in and create accounts besides members and invitees: GitHub logins, emails, `@domain`s and other providers' logins. `admins`: platform administrators, by login or email. A login email sign-up or Google gives (`ada.email`, `ada.google`) is refused in both: anyone may choose it, so list those people by email. |
| `mail` | How invite and sign-in emails are sent: `smtp` (`smtp://host[:port]` or `smtps://host[:port]`), `from`, and optionally `user` and `password` (a secret). Without it, the `DOCKET_MAIL` variables below, if set. |
| `integrations.github.app` | The GitHub App repository sync and export pull requests run as; separate from sign-in. |

The documented deployment keys `DOCKET_SERVE_CONFIG`, `DOCKET_SERVE_HOST`,
`DOCKET_SERVE_PORT`, `DOCKET_PUBLIC_URL` and `DOCKET_SERVE_UI` override the
file, and the command line overrides both.

**Production** refuses plaintext Postgres, a shared Neo4j, an OIDC issuer
over plain HTTP and the local sign-in. For a local preview, a Postgres container, one Neo4j and Qdrant
(`isolation: shared`), `tls: false` and `auth.local` are fine under
`docket open --config`, or with `environment: development`:

```yaml
version: 1
mode: multi-tenant
worker: { mode: off }     # or inline, with graph, vectors and embed sources as above
sources:
  pg:
    type: postgres
    url: { env: DOCKET_PG_URL }
    migrationUrl: { env: DOCKET_PG_ADMIN_URL }
    tls: false
    encryptionKey: { file: ./kek, create: true }   # made on first start
  # graph: { type: neo4j, isolation: shared, url: bolt://127.0.0.1:7687, password: { file: ./neo4j-password } }
auth:
  local: { login: ada }
```

### Sign-in

Every way of signing in leads to the same users: memberships, roles, tokens,
OAuth grants and the audit log do not care how someone signed in. A person's
identity is the provider's own stable id for them (GitHub's account id, an
OIDC issuer and `sub`, a password login, an email sign-up's own id), never
their email. A new identity
is a new user: two identities are never joined because their emails match,
so moving a person from one provider to another is an explicit step, not a
guess.

Turn on as many ways in as you like: the sign-in page shows a button for each
provider and, with passwords, one form for a login or an email. Each one is
off until the config names it.

- **GitHub** works as before. Create an OAuth App with the callback
  `<publicUrl>/auth/github/callback`.
- **Google** needs only an OAuth client: in the Google Cloud console, create
  an OAuth client ID of type *Web application* with the authorized redirect
  URI `<publicUrl>/auth/oidc/google/callback`, and give its id and secret as
  `auth.google`. It is OpenID Connect against `https://accounts.google.com`,
  as below, under the provider name `google`, so a first sign-in gets a login
  like `sam.google`, and a Google account's email counts only when Google says
  it is verified.
- **OpenID Connect** works with any provider that publishes a discovery
  document, such as Okta, Entra ID, Google, Keycloak, Authentik or Dex. Register a confidential web client with the callback
  `<publicUrl>/auth/oidc/<name>/callback`, and give its issuer exactly as the
  provider's discovery document states it. Docket uses the authorization
  code flow with PKCE, a state and a nonce, and checks the ID token's
  signature against the provider's keys. Someone signing in for the first
  time gets the login `<username>.<name>`, from their preferred username or
  email, with a number added if that is taken. Only an email the provider
  says is verified is kept. List an email under `admins` only for a provider
  you trust to verify emails.
- **Passwords you give** are for the people you list. Each password is a
  secret reference, and the server stores only a salted scrypt hash. The list
  is the config's: the server makes each listed user on first start, sets a
  new hash when you change their secret and restart, and stops the password
  of anyone you take off the list. A password login has a `.` or `_` in it,
  like `jo.bloggs` or `ops_admin`, so no GitHub account can ever have it.
  Attempts are limited per address, and per login from each address (10,
  then one every 6 minutes), so wrong guesses from one place, or a few, never
  lock the person out from another, with a ceiling per login across every
  address (100, then 100 an hour).
- **Email sign-up** (`selfService: true`) lets anyone make their own password
  sign-in: they give an email alone, and the server emails them a link. The
  page it opens asks for a password of at least 10 characters and optionally
  a name, and nothing is sent until they submit it: their account exists only
  once the mailbox's owner has chosen its password there. Signing up takes no
  password, so someone who signs up with another person's email never learns
  the password of the account that person makes. They then sign in with the
  email and password on the same form, and a forgotten password is reset by
  an emailed link, which also ends every session they had and revokes every
  API token they own, every service account token they created (issue
  those again afterwards) and every OAuth grant (connected app) they approved.
  Passwords are kept only as salted scrypt
  hashes and each link only as a SHA-256 hash; a link works once, a
  confirmation for 24 hours and a reset for one hour. The pages and the API
  answer a sign-up or a reset alike whether or not the email has an account,
  and an email that has one gets a note saying so instead of a link. Sign-up
  and reset requests are limited per address and per email (three emails to
  one address, then one every 20 minutes), and password attempts as a
  login's are: per address, per email from each address, and per email
  across every address. Signing in this way gives a login like `ada.email`.
  Turning `selfService` off turns email sign-in off too. Its emails go
  through `mail` (or `DOCKET_MAIL`), below: set it to an SMTP server, or
  nobody outside a local preview receives them. Anyone may sign up with any
  email, so the login it gives (`ada.email`) cannot be listed under
  `auth.access.allow` or `admins`; list the person's email instead, which
  counts once they confirm it. The same holds for Google's logins
  (`ada.google`), since anyone may make a Google account. Logins from an OIDC
  provider you run, from a password user you list and from GitHub may be
  listed as before.

A person who signs in in two ways, say with Google and with an email sign-up
for the same address, is two users, even though both emails are verified:
Docket never merges them by email. Invite and add each one you mean to, or
ask people to keep to one way in.

Who may sign in: with sign-up invite-only (`auth.access.signup:
invite-only`, the default): members of an account, anyone with an open
invite (by GitHub login, or by an email a provider has verified), anyone
holding an open invite's link (an invite by email; one to a GitHub login only
for that login), and whoever `auth.access.allow` names; only those on `allow`
may create accounts. Anyone else who signs in is told the server is
invite-only. An email confirmed by email sign-up counts as verified here, as
a provider's does: someone may sign up on an invite-only server, and once
their email is confirmed they get in if it is invited or allowed. With
`signup: open`, anyone a sign-in provider you configured vouches for may sign
in and create accounts. Someone signing in for the first time, with no
account or invite, starts the quick start (`/quickstart`): a personal account
of their own with a docket called Me, made at once, then connecting their
assistant; `/start` still walks them through setting up a team account's
first space, docket, AI client and invites. A GitHub OAuth App
lets any GitHub account in, so open sign-up with GitHub is open to everyone
on GitHub, each spending your AI key.

Every account is held to the limits below unless you set others in the
server's and the worker's environment. A limit only refuses something new: an
account already past one keeps everything it has. The operator console
(`/admin/accounts`) sets one account's own seats and dockets.

| Variable | Default | What it limits |
| --- | --- | --- |
| `DOCKET_ACCOUNTS_PER_PERSON` | none; `1` with open sign-up | Accounts one person may own, not counting their personal account. Someone who already owns more keeps them; platform admins (`auth.access.admins`) are exempt. |
| `DOCKET_ACCOUNT_SEATS` | `25` | Seats per account: people, system accounts and open invites. |
| `DOCKET_ACCOUNT_DOCKETS` | `5` | Dockets per account. |
| `DOCKET_DOCUMENTS_PER_DOCKET` | `10000` | Documents per docket. |
| `DOCKET_AI_MONTHLY_USD` | `20` | Each account's monthly AI budget on the server's key, in US dollars, unless its owner set one. Search never uses AI. |
| `DOCKET_AI_MAX_MONTHLY_USD` | the budget when it is set, else `100` | The most an owner may set the account's budget to. |
| `DOCKET_AI_TIER` | `full` | `full`: every model, and enrichment, the consolidation that follows it, and cognee may be turned on. `free`: every use runs on the cheap models (`ai.models.cypher`), and those cannot be turned on. |
| `DOCKET_BETA_ORG_LIMIT` | `8`; `200` with open sign-up | Accounts on the server; `limits.accounts` sets it from the file. |

To open sign-up with free limits, as Docket Cloud does, set
`auth.access.signup: open` and give the server and the worker:

```sh
DOCKET_ACCOUNT_SEATS=3
DOCKET_ACCOUNT_DOCKETS=1
DOCKET_DOCUMENTS_PER_DOCKET=1000
DOCKET_AI_MONTHLY_USD=0.50
DOCKET_AI_TIER=free
```

Accounts that existed before this release keep the AI they had whatever
`DOCKET_AI_TIER` and `DOCKET_AI_MONTHLY_USD` say: one without a budget of
its own gets the old default of $20 written down, and every one keeps the
whole model list, its model choices and the background AI. Only accounts
made after it take the server's AI allowance.

Invites go by link and by email. `mail` in `docket-server.yaml` (above)
names the SMTP server they are sent through. A server started without one
reads the same from its environment, where `DOCKET_MAIL` picks how emails
are sent:

```sh
DOCKET_MAIL=smtp://smtp.example.com:587   # STARTTLS; smtps://host:465 for TLS from the start
DOCKET_MAIL_FROM='Docket <docket@example.com>'
DOCKET_SMTP_USER=docket
DOCKET_SMTP_PASSWORD_FILE=/run/secrets/smtp-password   # or DOCKET_SMTP_PASSWORD
```

With `smtp://` the server upgrades to TLS by STARTTLS, and refuses to send to
one that does not offer it, unless it runs on the same machine
(`localhost`); the user and password are only ever sent over TLS. Neither the
password nor an email's body is logged. Without an SMTP server,
`DOCKET_MAIL=log` (the default) writes each invite email's address and
subject to the log, never its link, and `DOCKET_MAIL=none` sends nothing.
Either way, whoever invites sees the link once and passes it on. Outside
production, `log` writes the whole of an email sign-up's emails too (the
link that confirms an email, and the one that resets a password), so a local
preview can follow them, and `DOCKET_MAIL=dir:<path>` writes every email
whole to a JSON file in that directory, for a test or a preview to read.

A container started without a `docket-server.yaml` reads the same sign-in
settings from its environment:

| Variable | Setting |
| --- | --- |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | `auth.github` |
| `DOCKET_GOOGLE_CLIENT_ID`, `DOCKET_GOOGLE_CLIENT_SECRET` (or `DOCKET_GOOGLE_CLIENT_SECRET_FILE`, a mounted file) | `auth.google` |
| `DOCKET_OIDC_PROVIDERS` | `auth.oidc`: a JSON list, `[{ name, label, issuer, clientId, clientSecret \| clientSecretFile, scopes }]` |
| `DOCKET_PASSWORD_USERS` | `auth.password.users`: a JSON list, `[{ login, name, email, password \| passwordFile }]` |
| `DOCKET_PASSWORD_SELF_SERVICE` | `auth.password.selfService`: `true` or `false` |
| `DOCKET_SIGNUP` | `auth.access.signup` |

```yaml
# Single sign-on only, for a company's own install.
auth:
  oidc:
    sso: { issuer: https://identity.example.com, clientId: docket, clientSecret: { env: DOCKET_OIDC_SECRET }, label: Example SSO }
  access:
    signup: invite-only
    allow: ['@example.com']        # everyone with a verified example.com email
    admins: [it-admin@example.com]
```

### Data stores and models

Each source says who runs it. The server never runs a container itself
except for `managed` sources, which it makes through the Kubernetes API.

| Source | Bring your own (`external`) | Provisioned |
| --- | --- | --- |
| `postgres` (required) | A Postgres you run, over TLS. Give the request role's URL and the migration role's URL. | `bundled`: the installer's own Postgres. The server makes each account's schema, role and data key either way. |
| `neo4j` | One Neo4j for every account (`isolation: shared`), kept apart by docket scope: for local and evaluation installs, refused in production. | `managed` with `driver: kubernetes`: a Neo4j pod, credentials and volume for each account. |
| `qdrant` | Your Qdrant URL and API key. | `bundled`: the installer's Qdrant. |
| `embedder` | An Ollama endpoint: `model` and `dimensions` must match what it serves. | `bundled`: the installer's Ollama. |
| `reranker` | A cross-encoder endpoint. It is optional. | `bundled`. |
| `cognee` | A cognee service URL, its API key, and the gateway key it calls models through. | `bundled`. |

For models, `openrouter` meters every call's cost against each account's
budget. A `provisioningKey` also gives each account an OpenRouter key capped
at that budget. An `openai-compatible` endpoint is called with plain OpenAI
requests. The server records the tokens of every call, but such an endpoint
reports no cost, so budgets in dollars do not bind there. For a local model:

```yaml
ai:
  providers:
    local: { kind: openai-compatible, url: http://ollama:11434/v1 }
  models: { cypher: [qwen2.5:7b], synthesis: [llama3.1:8b, qwen2.5:14b] }
```

### Its database

The server migrates its own schema and makes each account's schema, role and
data key. It needs a database and two roles before it starts: one that owns
the database and may create roles (`migrationUrl`), and one it runs every
request as (`url`):

```sql
CREATE ROLE docket_owner LOGIN CREATEROLE PASSWORD '…';
CREATE ROLE docket_app LOGIN PASSWORD '…';
CREATE DATABASE docket OWNER docket_owner;
```

Back up the database and the platform key together: the documents cannot be
read without it. The graph and vector stores are projections the worker
rebuilds from Postgres.

### Not yet

- **Linking identities.** A person who signs in with a second provider is a
  second user until an account settings page can link the two.
- **Password changes** for the users the config lists happen in the config.
  There is no page for changing your own password yet; an email sign-up's
  password is reset by email.
- **Per-space stores and models.** Every account uses the stores and models
  in the config. Choosing them per space is not built yet.
