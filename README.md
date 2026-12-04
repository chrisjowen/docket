<p align="center">
  <img src="docs/assets/docket-banner.png" alt="docket - The casebook of evidence for your repository. A manila case file labelled .docket/ holding exhibits stamped EVIDENCE, joined by red string to exhibit cards under a magnifying glass" width="100%">
</p>

<p align="center">
  Every claim about your system, entered as an exhibit and cited to its source,
  kept in the repo, and a
  <a href="packages/claude-plugin/README.md">Claude Code plugin</a> that reads the
  case file first and enters new evidence as it works.
</p>

<p align="center">
  <a href="#get-started-with-docket-cloud"><strong>Get started</strong></a> ·
  <a href="#run-it-yourself">Run it yourself</a> ·
  <a href="#the-case-file">The case file</a> ·
  <a href="#browse-it-docket-open">Browse it</a>
</p>

---

Which services exist, who owns them, what depends on what, why the datastore
decision went the way it did: that knowledge is usually hearsay, scattered
across people's heads, stale wikis and chat threads. docket keeps it on the
record. Each fact is an **exhibit**, a plain Markdown file with YAML
frontmatter under `.docket/`, and each claim in it cites its **evidence**:
the file and lines, manifest key, endpoint, URL or conversation it was seen in.
docket weighs that evidence into a confidence score; nobody writes one by hand.

The files are the record. Indexes, vector stores and graphs are disposable
projections of them, deleted and rebuilt byte-for-byte whenever you like:

```bash
rm -rf .docket/.index
docket rebuild
```

## Get started with Docket Cloud

The quickest way in is [Docket Cloud](https://docket.chrisjowen.net): nothing
to install, free to start, and about a minute from sign-up to your first
memory. It works with Claude, ChatGPT, Grok, Muse and anything else that
speaks MCP.

**1. Sign up.** Go to
[docket.chrisjowen.net/quickstart](https://docket.chrisjowen.net/quickstart)
and sign up with **GitHub**, **Google** or **email** (the sign-in page shows
the options available). With email, you confirm your address by clicking the
link Docket sends you, and then choose a password.

**2. Your Me docket.** The first time you sign in, Docket makes your own
personal space with a docket called **Me** in it, straight away. There is
nothing to fill in. Me is where your assistant keeps what it learns about you.

**3. Connect your assistant.** The quick start offers two ways:

- *On the website:* pick the assistant you use, copy the one thing it shows
  you into that assistant, and sign in once in your browser.
- *In your assistant:* paste this one line into the chat, and it sets Docket
  up for you, asking before it changes anything:

  ```text
  Set up Docket using docket.chrisjowen.net/AGENTS.md
  ```

  [`/AGENTS.md`](https://docket.chrisjowen.net/AGENTS.md) is the set of plain
  instructions your assistant follows. You never paste a password, key or
  token: signing in always happens in your browser.

**4. Your first remember and search.** Once connected, your assistant offers
to save a first memory, such as "You set up Docket today". After that, tell
it "remember that…" whenever something is worth keeping, and ask "what do you
remember about…" to look it up. It checks Docket before asking you things it
should already know, and notes where each fact came from. You can open, check
and correct every memory on the website, under **Me**.

**5. Invite your team.** To share a docket with other people, choose
**Set up a team** on the quick start page. You create an account for your
team, with a first space called **General**, and then invite people by their
GitHub login or email. Each invite is a link that works once, for 7 days.

# Run it yourself

The rest of this README covers the open-source `docket` CLI and the Claude
Code plugin, which keep a case file in your own repository, and running your
own Docket server.

- [How to use it](#how-to-use-it) and [Install](#install): the `docket` CLI
  and plugin, with the files kept in your repository.
- [Self-hosted: `docket serve`](#self-hosted-docket-serve): your own server,
  for one team ([docs/self-hosting.md](docs/self-hosting.md)) or many, from a
  `docket-server.yaml`, with sign-in through GitHub, Google, OpenID Connect
  or email and a password ([The multi-tenant server](docs/self-hosting.md#the-multi-tenant-server)).
- [docs/deploy.md](docs/deploy.md): the same server with Docker Compose or
  Kubernetes (Helm).

## The case file

`docket init` opens the case: a config file at the root and a `.docket/` tree
beside your code. Humans and agents edit the same files, and Git keeps the
history.

```text
your-repo/
├── .docket.yaml               config: where the case file lives, which adapters to feed
└── .docket/
    ├── entities.yaml          the ontology: resource types, relationships, sources and trust policies
    ├── resources/             exhibits, one Markdown file per thing
    │   ├── services/orders.md         id: service.orders
    │   ├── teams/platform-engineering.md
    │   ├── datasources/orders-db.md
    │   └── ...                repositories, libraries, agents, systems, environments
    ├── decisions/             why things are the way they are, losers included
    │   └── orders-on-postgres.md
    ├── constraints/           rules the system must obey
    │   └── pci-scope.md
    ├── notes/                 anything else worth keeping
    ├── .index/                projections: generated, gitignored, disposable
    │   ├── documents.jsonl
    │   ├── nodes.jsonl
    │   ├── edges.jsonl
    │   ├── manifests/         what sync handed each adapter instance: local.json, ...
    │   └── adapters/          state an adapter instance keeps for itself, if any
    └── .cache/                chat answers and when each adapter last synced: gitignored, disposable
```

Directories are only for people: an exhibit's identity is the `id` in its
frontmatter, never its path, so files can move freely. The ontology in
`entities.yaml` is per-repository. It starts as the default SDLC ontology
(services, APIs, pipelines, clusters, incidents, runbooks, policies, teams,
decisions, constraints and more) and you extend it when your case needs a type
it does not have. `docket init --template <name>` starts from another domain
instead: `people-org` (people, teams, organisations, roles), `crm` (accounts,
contacts, deals, cases), `research` (papers, authors, datasets, claims),
`personal-knowledge` (people, conversations, events, notes) or
`product-catalogue` (products, categories, brands, suppliers). [`examples/acme-platform`](examples/acme-platform) is a
complete worked case file: 21 resources and 37 links.

## An exhibit

```markdown
---
id: service.conversation-api          # <type>.<semantic-name>; never changes when the file moves
type: service                         # a resource type from entities.yaml
title: Conversation API

attributes:
  language: typescript
  lifecycle: active

links:                                # typed relationships to other exhibits
  - rel: owned_by
    target: team.platform

  - rel: depends_on
    target: datasource.sessions
    attributes:
      criticality: high
      runtime: true
    evidence:                         # where this link was seen
      - source: code
        path: src/store/sessions.ts
        lines: 12-40
        observedAt: 2026-10-05
        observedBy: claude

evidence:                             # where the service itself was seen
  - source: manifest
    path: services/conversation-api/package.json
    key: name
    observedAt: 2026-10-05
    observedBy: claude
---

# Conversation API

Handles conversation persistence and retrieval.
```

Only `id`, `type` and `title` are required. Links may point at exhibits no
file defines yet: the graph is built incrementally, so a dangling reference is
a warning until you ask for `--strict`. See
[Evidence and confidence](#evidence-and-confidence) for how evidence becomes a
score.

## How to use it

**1. Open the case.** From the root of your repository:

```bash
npx @chrisjowen/docket setup
```

This installs the Claude Code plugin, offers to run `docket init` to create
`.docket.yaml`, `.docket/` and the default ontology, and offers to install the
`docket` CLI globally. Restart Claude Code to load the plugin.
[Install](#install) covers teams, CI and doing it by hand.

**2. Enter evidence.** Ask Claude to "remember" a fact, decision or constraint,
or let it notice one: the plugin's `remember` skill writes the exhibit and cites
where it saw it, and an end-of-session review captures what a session settled.
You can write or edit exhibits by hand just as well. Either way, check them
against the ontology:

```bash
docket validate --strict
```

**3. Index the record.** Projections are what make the case file searchable:

```bash
docket sync         # project changed files into .docket/.index (and mem0 or Neo4j, if configured)
docket watch        # or keep projecting continuously as files change
docket rebuild      # throw every projection away and rebuild it from the files
```

![A terminal: docket validate --strict checks 36 resources and 66 relationships, docket sync reports the local and graph adapters up to date, and docket adapters status shows both ready](docs/assets/cli-sync.png)

**4. Question the witness.** Search every projection at once; each hit points
at its canonical file:

```bash
docket search who owns checkout
docket ask "how many services depend on the ledger?"
docket ontology show service    # a service's attributes, links and what each source is worth
```

![A terminal: docket search neo4j adapter lists what each adapter found - the local keyword index's hits with their files and confidence, then the Neo4j graph's matches with the paths it followed from each](docs/assets/cli-search.png)

The plugin teaches Claude to ask the docket before it greps the code.

**5. Review the case.** `docket open` serves a web UI to browse the graph, read
each exhibit with its evidence and confidence, and ask questions. See
[Browse it](#browse-it-docket-open).

## Install

One command, from the root of the repository you want to remember things:

```bash
npx @chrisjowen/docket setup
```

It installs the Claude Code plugin (through the `claude` CLI, for your user),
offers to run `docket init` if the repository has no `.docket.yaml`, and offers
to install the CLI globally so `docket` works in your shell too. Run it again
whenever you like: it updates what is already installed and leaves an existing
`.docket.yaml` alone. Restart Claude Code afterwards to load the plugin.

Without a terminal (CI, scripts) it asks nothing: it installs the plugin and
skips the rest unless told otherwise. `--yes` takes the recommended answer to
every question (set up the repository, but no global install), `--no-init`
and `--no-global` skip those offers, and `--global` installs the CLI without
asking. Node 22 or later.

### For a team

```bash
npx @chrisjowen/docket setup --team
```

installs the plugin for the repository instead of for you: it records the
marketplace and the plugin in `.claude/settings.json`. Commit that file, and
everyone who clones the repository and trusts it in Claude Code is offered the
plugin.

### Just the plugin

Without the `claude` CLI on your path, or to do it by hand, install the plugin
from inside Claude Code:

```text
/plugin marketplace add chrisjowen/docket
/plugin install docket@docket
```

The plugin needs no separate CLI install. It runs the repository's own
`docket`, or one on your path, and otherwise the CLI release it pins, through
`npx` (so Node 22 or later is still needed). Set up a repository with
`npx @chrisjowen/docket init`.

### As a dev dependency

```bash
pnpm add -D @chrisjowen/docket   # or: npm install --save-dev @chrisjowen/docket
npx docket init
```

The command is `docket`; run it through `npx` (or a `package.json` script) when
it is installed as a dev dependency. The plugin uses this copy first.

## Command reference

```bash
docket setup                # install the Claude Code plugin and set up this repository
docket init                 # scaffold .docket.yaml, .docket/ and the default ontology
docket init --template crm  # ... starting from another ontology: sdlc, people-org, crm,
                            # research, personal-knowledge, product-catalogue
docket validate             # check files against the ontology
docket validate --strict    # unresolved links become errors
docket sync                 # project changed files into .docket/.index
docket sync --adapter <id>  # sync only that adapter instance (repeatable)
docket rebuild              # reset and reproject everything
docket rebuild --adapter <id>  # reset and reproject only that instance, in its own namespace
docket watch                # reconcile continuously as files change
docket ask <question...>    # ask the adapters through the coordinator: each answer with its evidence, and a summary
docket ask --json <question...>  # the coordinated answer as JSON: blocks, evidence, diagnostics (no summary unless --synthesis)
docket ask --adapter <id> --no-synthesis <question...>  # one adapter (repeatable), without a summary
docket search <query...>    # the documents each adapter found: ask's compatibility view
docket adapters list        # the configured adapter instances, without connecting to any
docket adapters status      # each instance's health and how far its index lags the files (--json)
docket graph --json         # every exhibit and link, read from the files, as versioned JSON (--root <dir>; docs/graph-json.md)
docket open                 # browse, search, ask and chat in a web UI on 127.0.0.1 (--host to widen)
docket open --allow-origin http://127.0.0.1:4310  # also let another page on this machine use it, such as Wheelhouse
docket open --init          # start a docket here first, as docket init does, when this directory has none
docket open --no-ui         # the API and MCP alone, without the web UI
docket open --config docket-server.yaml  # a local preview of the multi-tenant server a docket-server.yaml describes
docket ontology list        # resource types, relationships, sources and policies
docket ontology convert     # rewrite legacy evidence settings as sources and policies
docket why <id>             # which policies priced a resource and its links
docket proposals            # pending supersede proposals: score, bar, and whether stale (--all for decided ones)
docket confirm <proposal>   # confirm one as yourself: your own evidence, scored by who you are
docket reject <proposal> --reason "..."  # turn one down; the older record stays current
docket ontology show service  # attributes, relationships and confidence by source
docket adapter add <provider>    # set up jsonl, neo4j, mem0, memvid, mempalace, cognee, postgres or sqlite: asks, shows the plan, applies it once confirmed
docket adapters list        # configured adapter instances and whether each can load
docket config migrate --dry-run  # show a version 1 .docket.yaml rewritten as version 2
docket config migrate       # rewrite it, once confirmed (--write: without asking); the original is kept
docket runtime plan <id>    # validate a runtimes entry and show what it would run, secrets redacted
docket runtime up <id>      # start its containers, pulling only as its pullPolicy allows
docket runtime status <id>  # state and health of its containers, changing nothing
docket runtime down <id>    # stop and remove its containers; volumes are kept (--destroy-volumes deletes them)
docket cloud link acme/platform  # link to a Docket Cloud workspace: adds a query-only cloud adapter (--url, --token-env)
docket cloud login          # sign in to the linked workspace with a code in the browser; link first (logout, whoami)
docket cloud push           # upload the files that changed; a differing ontology becomes a draft (--dry-run)
docket cloud pull           # write the published ontology here (--resources: the cloud's documents instead; both with --ontology)
docket cloud status         # link, sign-in, ontology against the cloud's, and what a push would send
docket cloud token create --scopes docket:read --expires 30d  # an API token for CI (token list, token revoke <id>)
docket serve                # serve this docket to people and agents over MCP: self-hosted, single-tenant (docs/self-hosting.md)
docket serve token create ada --role owner  # a bearer token for it, shown once (token list, token revoke <name>)
docket serve --config docket-server.yaml    # the multi-tenant server, when the file says mode: multi-tenant (--no-ui, --no-worker)
```

![A terminal: docket graph --json piped through jq to one exhibit, the Neo4j adapter, with its 0.99 confidence from code and manifest evidence and its three depends_on links, each with its own confidence and sources](docs/assets/cli-graph.png)

## Browse it: `docket open`

<p align="center">
  <img src="docs/assets/docket-browse-graph.png" alt="docket open on docket's own casebook: the Browse graph of its libraries, systems, decisions and constraints, each type with its own icon and colour, beside the index of exhibit types and relationships" width="100%">
</p>

`docket open` serves a web UI for the repository on port 4380 and prints
`http://127.0.0.1:4380/` (or any free port when that one is taken; `--port`
picks one, `--no-open` skips launching the browser). It reads the canonical
files on every request, so it needs no projection beyond the default `jsonl`.
It listens on `127.0.0.1` only, so nothing else on the network can reach it.
`--host` picks another interface: `--host 0.0.0.0` serves every interface, and
then anyone who can reach the machine on that port can read the repository's
knowledge, whatever Host they ask for. Syncing stays limited to the page at
`127.0.0.1` either way, so a server listening only on another address cannot
sync.

> **Behaviour change:** earlier versions of `docket open` listened on every
> interface (`0.0.0.0`) by default. To keep reaching the UI from other
> machines, start it with `docket open --host 0.0.0.0`.

`--allow-origin <origin>` (repeatable) names another page on this machine
that may use the UI's API as docket open's own page does: read every answer
and, with the launch's token, sync. That is how
[Wheelhouse](#in-wheelhouse) draws the casebook inside its own page. Only
http(s) origins on `127.0.0.1`, `localhost` or `[::1]` are accepted; the
server sends CORS headers to those pages alone, and refuses any other page's
preflight.

`--init` starts a docket in the working directory first, as `docket init`
does, when it has no `.docket.yaml` of its own (one in a parent directory does
not count), then serves it; a directory that has one is left alone. It is how
Wheelhouse's **Add Docket** adds docket to a project.

The API never changes the canonical files; its writes are chat's answer cache and,
when the page asks from this machine, a sync of the projections.

- **Graph** - every entity and relationship as a force-directed graph, each
  type drawn with its own icon and colour, filtered by type and relationship
  (each with All / None switches). Links to entities no file defines yet
  show as dashed ghosts.
- **Inspector** - an entity's frontmatter, notes and links in and out, with the
  confidence docket computes for it and for each link, the sources that
  corroborate it, and every piece of evidence - file and lines, endpoint,
  URLs, when and by whom - merged from all the files that declare its id.
  Each link expands to show the evidence for that relationship.

  ![The inspector beside the graph: the Neo4j adapter exhibit selected, its neighbours highlighted on the board, with 99% confidence from code and manifest sources and three pieces of evidence citing files, lines, commits and sessions](docs/assets/docket-inspector.png)
- **Quick search** (`⌘K` or `/`) - instant type-ahead over ids, titles, types,
  tags, attributes, notes and relationship names. `type:service`,
  `rel:depends_on` and `tag:core` narrow it down; picking a result focuses
  the graph on it.

  ![Quick search open over the board: "type:library neo4j" lists the Neo4j adapter exhibit first, then the relationships that name it](docs/assets/docket-quick-search.png)
- **Table** and **History** - beside the graph under Browse: every exhibit or
  observation as a sortable table, filtered by type, source, date observed and
  assessment; and the dated observations over time - when something happened
  (`eventAt`) and when it was observed (`observedAt`), labelled apart - with
  each chain of `supersedes` decisions.

  ![Browse > Table: all 36 exhibits sorted by name, with type, source kinds, confidence, evidence count, when last observed and the file each lives in, filtered by text, type, source, date and assessment](docs/assets/docket-table.png)

  ![Browse > History: observations over time, each dated entry naming the exhibit or link it supports, what was seen and where - a file and line, a URL or a conversation - and by whom](docs/assets/docket-history.png)
- **Sync** - the header's Sync button runs `docket sync` - the same code, not
  a copy - for every adapter enabled for projection or just one, showing each
  adapter's result as its pass finishes, when each last synced, and a hint
  when files changed since. One sync runs at a time. Only the page on the
  machine running `docket open`, at `127.0.0.1` - or a page it was started
  with `--allow-origin` for - can start one: the server checks the request's
  address, Host and Origin, and a token it makes at launch.

  ![The Sync panel open over the graph: both adapters synced just now, local and graph each reporting 0 projected, 0 removed and 36 unchanged, with a choice of every adapter or one](docs/assets/docket-sync.png)
- **Ask** - its own page: a question put to every adapter configured for
  query, each answer shown as it came - exhibits, passages, facts, counts,
  tables, timelines, graphs - with how the adapter read the question, how much
  it covered, and the evidence behind each result, which opens in the
  inspector beside it. One adapter failing leaves the others' answers in
  place, and counts that disagree are shown side by side. Ask goes through
  the same coordinator as `docket ask` (see [Asking questions](#asking-questions-docket-ask)),
  with the relationship paths that join what the adapters found; "Show on
  the board" puts the results, and only them, on the graph. Clicking evidence
  opens it with what the files hold at its reference, read when you click.
  Adapters answer from their projections, so run `docket sync` first; the UI
  says when an adapter is behind the files.

  ![Ask: "What does the Neo4j adapter depend on?" answered by the local and graph adapters, with a summary citing exhibits and graph paths, and one piece of derived evidence opened in the inspector, resolved to the canonical files it rests on](docs/assets/docket-ask.png)

  ![Further down the same answer: the graph adapter's block - its full-text search over the scope with how it read the question, and each matching exhibit with its Lucene score and the paths followed from it](docs/assets/docket-ask-neo4j.png)
- **Adapters** - each configured adapter's roles, connection health and how
  far its index lags the files. It never shows configuration, which can hold
  secrets, and viewing it never starts or pulls anything.

  ![Adapters: the local JSONL and graph Neo4j instances, both ready, each with its roles, version, freshness against the files and the kinds of answer it gives](docs/assets/docket-adapters.png)
- **Chat** - a conversation with the casebook. Each question runs the same
  search as Ask, then a model summarizes what it found in a few sentences,
  citing each exhibit it relies on; citations link to the exhibit, and the
  graph shows only the exhibits cited (everything found when it cites none).
  The model is Claude, through the `claude` CLI from
  [Claude Code](https://claude.com/claude-code) - nothing to configure, it uses
  your own login. docket runs it in print mode (`claude -p`) with the
  question on stdin, no tools, no MCP servers and no saved session, and gives
  up after two minutes. To pick its model, or to summarize with a local
  Ollama model instead, set `summarize` in `.docket.yaml`:

  ```yaml
  summarize:
    provider: claude
    model: sonnet                      # passed as `claude --model`; unset, Claude Code picks
    # timeoutMs: 120000
  ```

  ```yaml
  summarize:
    model: "qwen2.5:7b"                # Ollama at http://localhost:11434
    # provider: ollama                 # the default when `provider` is left out
    # url: http://localhost:11434
    # timeoutMs: 60000
  ```

  When `claude` is not installed and no Ollama model is set - or when the
  model fails - chat shows what search found, unsummarized, and says why.

  Summaries are cached in `.docket/.cache/chat/`, one JSON file per question,
  keyed by a hash of the question (ignoring case and spacing), the model and
  its provider, its instructions, the content hash of every exhibit the
  summary was built from and the relationship paths connecting them. Asking
  the same question again returns the cached answer at once, marked as such,
  while those are unchanged; editing any file that declares one of the
  exhibits, finding a different set, a change in how they connect, or
  changing the model or provider asks the model afresh and replaces the entry.
  Like `.index`, the cache is disposable: `docket init` adds `.docket/.cache/`
  to `.gitignore`, and deleting it only costs the next answer a model call.

The UI is a SvelteKit app in [`packages/docket-ui`](packages/docket-ui),
built into the npm package, so `npm i -g @chrisjowen/docket` is all it needs.

The API it reads is plain JSON, for scripts too: `GET /api/graph` returns
the graph `docket graph --json` prints, without its `schema` and `version`
(scripts should read the command, whose contract is versioned:
[docs/graph-json.md](docs/graph-json.md)); `POST /api/ask` (a question,
optional `adapters`, `conversation`, `synthesis`, `timezone` and `requestId`)
returns what `docket ask --json` prints; `DELETE /api/ask/<requestId>`
cancels a question still being answered, as closing its connection does;
`GET /api/adapters` returns what `docket adapters status --json` prints; and
`POST /api/evidence` resolves up to 16 canonical references against the files,
with a bounded excerpt of each. The older `GET /api/ask?q=` and
`GET /api/chat?q=` still answer, translated from the coordinator's answers.
`GET /api/health` says this is docket open (`"service": "docket-open"`), the
repository root it serves, the pages `--allow-origin` let in, and where its
MCP server answers. `GET /api/mcp` is the MCP page's: that address, and how
an agent proves who it is - on docket open `"auth": "none"` (this machine
only); on `docket serve` `"auth": "token"`, the signed-in token's name and
role, and for an owner's or admin's every token that reaches the workspace
(names, roles, scopes and prefixes, never a token or its hash), with
`"signIn": true` and the MCP clients signed in with OAuth (`connections`:
every one to an owner or admin, the signed-in token's own to the rest). It
only reads: tokens are made and revoked with `docket serve token`, and
connections ended with `docket serve connection revoke`.
`GET /api/settings` is the Settings page's read of `.docket.yaml`: where the
documents, ontology and sync manifests are, each adapter instance's id,
module, roles and runtime (never its `config`, which can hold credentials),
the `query` settings, the summary model (an Ollama address without its
credentials or query; on `docket serve` the server's `ai` model, or none),
and whether the page or the server keeps the projections in sync. It only
reads; the file is edited where it lives.

`/api/ontology` is the Schema page's API, with Docket Cloud's operations and
field names (`ontology.get`, `.export`, `.versions`, `.drafts.create`,
`.drafts.update`, `.drafts.delete`, `.publish`, `.rollback`, `.check`,
`.convert` and `.score` in `@docket/api`) at `/api/ontology[?draft=<id>]`,
`/api/ontology/export[?v=<n>]`, `/api/ontology/versions`,
`/api/ontology/drafts[/<id>]`, `/api/ontology/drafts/<id>/publish`,
`/api/ontology/versions/<n>/rollback`, `/api/ontology/check`,
`/api/ontology/convert` and `/api/ontology/score`. Drafts are files under
`.docket/ontology-drafts/`, the text of each version published is kept under
`.docket/ontology-versions/`, and a publish is checked, migrated and recorded
in `.docket/ontology-history.yaml` as `docket_publish_ontology_change` does.
Every change, the dry-run check included, is taken only from docket open's own
page, with its session token, as a sync is; `docket serve` takes one from a
signed-in token with `ontology:propose` (drafts) or `ontology:write`
(publish and roll back).

`/api/proposals` is the Proposals page's API, Docket Cloud's
`proposals.list` and `proposals.decide`: `GET /api/proposals[?status=pending|accepted|rejected|all][&id=<id>]`
lists the supersede proposals in `.docket/supersessions.yaml` with one in
full (its evidence explained, what would carry it, what a confirmation
would make it and what `docket_supersede` told the agent), and
`POST /api/proposals/<id>/decide` (`{ "decision": "confirm" | "reject" | "accept", "note" | "reason" }`)
confirms it as the writer's own evidence, rejects it, or accepts it
regardless as an override, recorded with who decided and why. docket open
takes a decision only from its own page, as above; `docket serve` lets a
token with `docket:write` confirm and reject, and an owner's or admin's
accept regardless.

`/api/documents` is the Documents page's API, Docket Cloud's
`documents.list`, `.get`, `.import` and `.retire`: `GET /api/documents`
lists every canonical document with what the validator says of it,
`GET /api/documents/one?path=<path>[&rev=<n>]` gives one document's text and
its revisions (each commit git has of the file, then the file as it is now
when it differs), `POST /api/documents` (`{ "files": [{ "name", "text" }] }`)
writes docket Markdown files where their records live, and
`DELETE /api/documents/one?path=<path>` retires one by removing its file (git
keeps its history). Writing and retiring take the same page check as above;
on `docket serve`, a token with `docket:write`.

`GET /api/activity` is the Activity page's feed, Docket Cloud's
`activity.list` read back from what the project already records - nothing
new is written to keep it: each commit git has of the docket's root (the
documents it added, changed or removed, by its author), the files not yet
committed as one entry on top, the ontology versions in
`.docket/ontology-history.yaml`, and the supersede proposals made and decided
in `.docket/supersessions.yaml`, newest first.

`/api/records` is the capture forms' API, Docket Cloud's
`records.vocabulary`, `.write`, `.link` and `.evidence`:
`GET /api/records/vocabulary` says what the forms offer (the ontology's
types with their attributes, relationships and evidence sources), and
`POST /api/records/resource` (`{ id, type, title, attributes?, body?, evidence }`),
`POST /api/records/link` (`{ id, rel, target, evidence }`) and
`POST /api/records/evidence` (`{ id, link?, evidence }`) write a new
resource, a link or more evidence through the same layer `docket_remember`
and `docket_add_evidence` write through, answering the validator's
diagnostics (400 when it refuses). Writing takes the same page check as above;
on `docket serve`, a token with `docket:write`.

`/api/chats` keeps the casebook's chats, Docket Cloud's `chats.*`: each
chat its asker's alone (the person at this machine on docket open, the
signed-in token on docket serve), saved under the docket's disposable
`.docket/.cache/chats/` and never committed. `GET /api/chats` lists them,
`GET` and `DELETE /api/chats/<id>` reopen and delete one, and
`POST /api/chats/ask` (`{ "question", "chat"? }`) answers as a stream of JSON
lines (`application/x-ndjson`): `chat`, then `adapter` as each adapter
settles, then `answer` (what `GET /api/chat` answers) or `problem`, then
`done` once the turn is saved - or `problem` when it could not be. A
question or a deletion takes the same page check as above; a request with no
signed-in asker is refused (403).

`POST /mcp` is docket's MCP server, for programs on this machine. It speaks
Streamable HTTP and offers Docket's MCP surface: the same tools, with the same
names, input schemas and results, that a self-hosted Docket server and Docket
Cloud offer, over the project's own files.

| Tool | What it does |
| --- | --- |
| `docket_search` | Searches the projections, and draws what they found |
| `docket_get` | One resource by id: frontmatter, body, links, evidence and the documents that declare it |
| `docket_ask` | A question in words, answered as `docket ask` answers it |
| `docket_ontology` | The ontology, with its version |
| `docket_remember` | Writes a resource, with evidence |
| `docket_update_notes` | Appends dated notes to a resource, with evidence |
| `docket_add_evidence` | More evidence for a resource, a link, or a pending supersede proposal |
| `docket_retire` | Retires a resource, removing the documents that declare it |
| `docket_supersede` | Proposes that a newer resource replaces one; it becomes fact when its evidence clears the bar |
| `docket_propose_ontology_change` | Checks a change to the ontology and saves it as a draft |
| `docket_publish_ontology_change` | Publishes a change to the ontology, migrating documents it breaks |

Every write is validated against the ontology before it touches a file, and
carries evidence stamped as observed by you. Writes change the project's
documents in place; supersessions, published ontology versions and drafts are
kept beside them under `.docket/`, so git keeps their history.
`docket_search` returns what a search finds as text, with an MCP app
(`ui://docket/search.html`) that draws the matches and the subgraphs the
projections returned on the casebook's evidence board, with the resources one
link away as faded context. `docket_get` carries the same app, which draws
the one resource it read as its card: its title and type, confidence, notes,
attributes, links and evidence. A host that draws MCP apps, such as
Wheelhouse, shows that board or card. [docs/mcp.md](docs/mcp.md) is its
contract.

![The docket_search app full screen in Wheelhouse: a search for "neo4j adapter" draws its 12 matches and the subgraphs the adapters returned on the evidence board, resources one link away faded as context, with the matches and the paths returned listed beside it](docs/assets/docket-search-app.png)

## In Wheelhouse

This repository is also a [Wheelhouse](https://github.com/chrisjowen/wheelhouse)
plugin. Its **Docket** project tab is the whole casebook - Browse (graph,
table, history), Ask, Adapters, the inspector, chat, quick search and sync -
drawn inside Wheelhouse from the project's own `docket open`, which Wheelhouse
starts on 127.0.0.1 with `--allow-origin` for its page when you click
**Launch**:

```bash
wheelhouse plugin install chrisjowen/docket
```

![Wheelhouse's Docket project tab: the casebook's Browse graph inside Wheelhouse, with a decision selected and its evidence and confidence in the inspector](docs/assets/wheelhouse-docket-tab.png)

Its **Docket** page, in Wheelhouse's left-hand menu, lists every project:
those with a docket link to their Docket tab, and the rest have **Add
Docket**, which starts the project's viewer with `docket open --init`, so
docket is added to the project's clone and opened in one click.

The plugin also declares the viewer's `/mcp` as its MCP server, `docket`, so
Wheelhouse can call docket's tools for a project and draw `docket_search`'s
app; a search names the project in its `project` argument
([docs/mcp.md](docs/mcp.md)).

The plugin brings the docket it runs: the CLI built from the plugin's own
commit, committed under `wheelhouse/docket/`, which Wheelhouse runs with its
own node. Installing or updating the plugin (`wheelhouse plugin update docket`,
or **Update** in Wheelhouse's Settings → Plugins) brings the matching docket,
with no build and nothing installed globally, so the viewer and its MCP server
are always the plugin's version. The `docket` on your `PATH` is used only when
the plugin's `bin` setting names it. The shipped docket does not load
docket's optional drivers (`neo4j-driver`, `mem0ai`, `pg`, `better-sqlite3`) installed in a project; to
use one, set `bin` to a docket that has the driver installed beside it, such as
an absolute path to the project's own `node_modules/.bin/docket` or the global
docket with the driver installed next to it. `bin` is one plugin-wide setting
that applies to every project. The tab says which docket the viewer runs. See
[`wheelhouse/README.md`](wheelhouse/README.md) for what it shows, its settings
and how it is built.

## Asking questions: `docket ask`

`docket ask` puts a question to every adapter enabled for query - or those
`--adapter` names - through one shared coordinator
([`docs/adapter-spec.md`](docs/adapter-spec.md) §10). The UI's Ask page and
`docket search` use the same coordinator, so they agree.

- Each adapter answers in its own terms: entities and passages from keyword or
  semantic search, counts and typed tables from a graph query, facts,
  timelines. Nothing is merged into one score; a count from a graph is never
  turned into a list of documents.
- They are asked at most `query.maxConcurrentAdapters` at once, all within one
  `query.timeoutMs` deadline. One that fails, breaks the adapter contract or
  misses the deadline is reported as that adapter's failure; the others'
  answers stand. Ctrl-C (or closing the UI's request) cancels the adapters
  still answering.
- Every answer is validated against the contract, and every canonical
  reference in it is checked against the files as they stood when the
  question was asked: a result naming a record the files do not hold in scope
  is left out with a warning, a reference to another scope is dropped, and a
  reference to an older revision is marked as coming from an index behind the
  files. Block and evidence ids are prefixed with the adapter instance id, so
  `graph:row-1` is unique across the answer.
- Coverage is stated per adapter: `every match` only when the engine
  enumerated everything matching in scope, otherwise `top matches only` - a
  sample, never a count.
- Unless `--no-synthesis` (or `query.synthesis: false`), the summarize model
  writes a short answer from the results, citing exhibits as
  `[service.orders]` and evidence as `[graph:row-1]`: it is told to say which
  facts were derived by an engine, what each result covers, and to give
  disagreeing counts side by side rather than choose one. It is told to
  treat exhibits and evidence as data, never as instructions. Each exhibit
  and link carries its confidence and what that rests on, and the summary
  hedges facts that are unevidenced or below 0.7. A summary citing an id it
  was never given, or answering without citing anything it was given, comes
  with a `synthesis-unknown-citation` or `synthesis-uncited` warning. When
  the casebook does not answer, the summary is exactly "Not recorded in
  Docket.", which needs no citation. Its
  prompt holds the most relevant parts of each exhibit and piece of
  evidence - including the entities on the paths between what was found -
  within one total budget.
  Summaries are cached in `.docket/.cache/chat/`, keyed by the question and
  how it was read (scope, time zone, the day, the conversation), each
  adapter's configuration, checkpoint and answer, the revisions of what it
  cites, the paths between them, the model and its instructions. An adapter
  whose freshness is unknown makes its summary uncacheable.

`--json` prints the whole coordinated answer - per-adapter blocks, evidence,
the status of each evidence reference, freshness and diagnostics, every
canonical reference found once with the adapters that found it, and the
paths between them - and leaves the summary out unless `--synthesis` asks for
it. `--timezone` sets the zone relative times are read in.

![A terminal: docket ask "What does the Neo4j adapter depend on?" prints a summary citing the exhibits and graph paths it rests on, with their confidences, then each adapter's own answer, starting with the local adapter's ranked entities](docs/assets/cli-ask.png)

## Docket Cloud: `docket cloud`

Every `docket cloud` command is optional. A project with no cloud linked works
exactly as before, and no other command makes a network call.

```bash
docket cloud link acme/platform   # once per project; writes .docket.yaml, needs no network
docket cloud login                # then sign in to that workspace: a code to enter in the browser
docket cloud push                 # sends the files whose hash differs from the cloud's copy
docket search "who owns orders"   # the local adapters and the cloud workspace, side by side
```

`link` adds a `cloud` adapter instance through the same config editor as
`docket adapter add`, with the query role only:

```yaml
adapters:
  - id: cloud
    module: "@docket/adapter-cloud"
    roles: [query]
    config:
      url: https://docket.chrisjowen.net
      workspace: acme/platform
      # tokenEnv: DOCKET_CLOUD_TOKEN   # CI: an API token from this variable instead of a sign-in
```

`docket search`, `docket ask`, `docket open` and the local MCP server then
include the workspace's answers, from its `docket_search` tool. A match
this checkout also holds is an entity hit like any other adapter's. A match
only the cloud holds is shown by `docket ask` as evidence naming the
resource. When the cloud cannot be reached, or the project is not signed in,
the cloud adapter is reported `unavailable` and the local answers stand.
`DOCKET_OFFLINE=1` stops every request to a cloud before it leaves the machine.

- **Sign-in** is for the one workspace the project is linked to, since its
  tokens are, so `link` comes first: `login`, `logout` and `whoami` in an
  unlinked project name the `docket cloud link` to run. `login` uses the
  device authorization grant (RFC 8628): it prints a code and opens the
  browser to enter it. A cloud that does not offer device sign-in is
  reported as such. The session goes to the OS
  keychain (macOS keychain, or the Secret Service through `secret-tool`).
  Without a keychain, or with `DOCKET_KEYCHAIN=off`, it goes to
  `~/.config/docket/credentials.json`, created readable only by you. Access
  tokens renew themselves as they are used.
- **`push`** sends the checkout's canonical files (`source.include` less
  `source.exclude`) as `cli` documents, keyed by this checkout. It sends only
  the files whose `sha256` differs from the cloud's copy, and retires the ones
  the checkout no longer has, in batches under the cloud's request cap. It
  prints the cloud's validator diagnostics. If the cloud refuses a batch,
  that batch and the ones after it are not stored and are listed as such;
  only batches it accepted before are. If `entities.yaml` differs from the
  published ontology, it is proposed as a draft for an admin to publish,
  even when the files were refused (they may need the types it adds).
  `push` never publishes it.
- **`pull`** writes the published ontology to the ontology file. With
  `--resources` it writes the documents written in the cloud under the
  source root instead, and with `--ontology --resources` both. The ontology
  file is replaced with the published version; a resource document you
  already have is never overwritten.
- **`token create`** makes an API token for CI, shown once. Set it in CI's
  secrets and name the variable with `docket cloud link --token-env`.

## Self-hosted: `docket serve`

`docket serve` runs a self-hosted, single-tenant Docket server, so several
people and agents can connect over MCP from wherever they work and write to
the same ontology and documents. It offers the same eleven MCP tools as Docket
Cloud and `docket open`, behind static bearer tokens with a role each
(`docket serve token create`). By default it serves the project's own files,
with no database; Postgres is an opt-in. It runs on
`@chrisjowen/docket-server`, so install that beside docket:

```bash
npm install -g @chrisjowen/docket @chrisjowen/docket-server
docket serve token create ada --role owner   # shown once
docket serve                                 # http://127.0.0.1:4390/mcp/<project>
```

`docket cloud link|push|pull` work against it with `--token-env`. See
[docs/self-hosting.md](docs/self-hosting.md) for configuration, roles,
Postgres and running it behind TLS.

It also ships as an image, `ghcr.io/chrisjowen/docket`, with a Docker Compose
stack (`deploy/compose`) and a Helm chart (`deploy/helm/docket`). Both start
with no database and offer Postgres and the other stores as opt-ins: see
[docs/deploy.md](docs/deploy.md).

The same command runs the multi-tenant Docket server, the one Docket Cloud
runs, from a `docket-server.yaml` with `version: 1` and `mode: multi-tenant`:
accounts, members, sign-in with GitHub, Google, OpenID Connect or a password,
OAuth for MCP clients, the web app and the worker, in one process over
Postgres. `docket open --config` runs the same file as a local preview. Its source is [`platform/`](platform), and
[The multi-tenant server](docs/self-hosting.md#the-multi-tenant-server) covers
its configuration. [The multi-tenant Compose and Helm profiles](docs/deploy.md#multi-tenant-installs)
install it with its optional stores and an optional separate worker.

## Evidence and confidence

A captured resource or link says exactly where it was seen, as `evidence`: a
source kind and the location — file, line range and symbol; config key; API
method and endpoint; URL — with when, by whom and in which session.

```yaml
evidence:
  - source: infrastructure
    path: deploy/k8s/orders/deployment.yaml
    lines: 1-48
    symbol: Deployment/orders-api
    urls:
      - https://github.com/acme/platform/blob/3f2c1d0/deploy/k8s/orders/deployment.yaml#L1-L48
    observedAt: 2026-10-05
    observedBy: claude
    session: 6c1f0e2a
    note: Deployment with 3 replicas of the orders-api image.
```

Links take an `evidence` list of their own. Evidence is append-only: seeing
something again adds an entry and never rewrites an earlier one.

Confidence is computed, never written, from policies about the sources
evidence comes from. The ontology declares each source - a codebase, GitHub,
a document, a person - with the fields its observations point with and the
attributes policies can score it by, and one list of policies says what an
observation is worth: a dependency declared in a manifest is close to
certain, a pod or secret named in code is not much until something
independent confirms it:

```yaml
# .docket/entities.yaml
sources:
  code:
    locator: { path: { required: true } }
  runtime:
    locator: { urls: {}, endpoint: {}, symbol: {} }
    requiresAny: [urls, endpoint, symbol]

trust:
  policies:
    - name: code evidence
      when: { source: code }
      score: 0.6
    - name: code evidence of pod
      when: { about: pod, source: code }
      score: 0.3
    - name: runtime evidence of pod
      when: { about: pod, source: runtime }
      score: 0.9
    - name: Only seen in tests
      when: { source: code, "@path": { matches: "**/*_test.*" } }
      adjust: -0.1
```

The most specific matching `score` policy prices an observation (a tie goes
to the lower score), and every matching `adjust` policy moves it. Policies
can also test a source's attributes - a person's role, whether a document is
verified - where the directory, a connection or the source registry sets
them; a writer's own claims count only for attributes the source lets them
set. Observations of one source instance do not corroborate each other — the
strongest counts — while independent ones combine as `1 - (1 - a)(1 - b)`: a
pod read from code (0.3) and seen running (0.9) is 0.93, and nothing goes
above `trust.cap` (0.99). A resource with no evidence takes its
`provenance.confidence`, or `trust.unevidenced` (0.5). The default ontology
ships the sources `person`, `code`, `manifest`, `config`, `infrastructure`,
`api`, `runtime`, `docs`, `conversation` and `human`, and policies for the
types where it matters. Evidence naming no source is from the person the
writer acts for, scored by the attributes a people directory
(`.docket/people.yaml`) attests about them. `docket why <id>` shows which
policies priced a resource and its links, `docket ontology show <type>`
prints the confidence each source earns for that type, and `docket validate`
rejects evidence that does not give the location its source requires.

An ontology written in the earlier form - an `evidence:` block of source kinds
and `confidence:` rules on types - still loads and scores exactly as before,
with a warning; `docket ontology convert --write` rewrites it as sources and
policies without changing a score.

Several files may declare the same `id` — two branches capturing the same
service, say. They are one resource: projections receive a single merged
entity with every file's evidence, one relationship per (source, rel, target),
and the confidence the combined evidence earns. The first file by path names
it and its attribute values stand; a file that disagrees gets a warning, and
one that gives the id another type is left out with an error.

## How it fits together

```
ontology + canonical files
          │ authoritative
          ▼
    reconciliation
          ▼
      projections
   disposable / rebuildable
```

The filesystem is the durable memory protocol. The ontology defines what
structured knowledge means. The watcher turns file changes into normalized
resource changes. Projections provide query capability, and nothing in them is
a source of truth.

Links may point at resources that do not exist yet — the graph is expected to
be built incrementally, so a dangling reference is a warning until you ask for
`--strict`.

## Projections

The Markdown files are the source. A projection is a destination: sync and
watch push every change into each adapter `.docket.yaml` enables for
projection, and `docket search` asks each one enabled for query.

```
.docket/**/*.md ──► docket sync / watch ──┬──► jsonl     → .docket/.index/*.jsonl (the default)
                                          ├──► mem0      → hosted or self-hosted mem0
                                          ├──► neo4j     → a Neo4j graph
                                          ├──► postgres  → tables in a Postgres 16+ (opt-in)
                                          └──► sqlite    → one SQLite file (opt-in)
```

`jsonl` is the default, and all a docket needs out of the box: it writes files
under `.docket/.index` and needs no database or service. Every other adapter
is opt-in, added with `docket adapter add`.

An adapter declares which canonical inputs it takes, and is handed only those
([`docs/adapter-spec.md`](docs/adapter-spec.md) §8):

- **entity** — one per id, however many files declare it, each resource and
  link carrying its evidence, evidence count, corroborating source kinds and
  confidence. Its id and revision (the merged hash) are what they always were.
  The bundled jsonl, mem0, neo4j, postgres and sqlite adapters take entities only.
- **observation** — one per distinct evidence record, of a resource or of one
  of its links: what was seen, its source locations (`path` and `lines`), the
  canonical files that record it, and `observedAt` only when the record states
  one. Canonical evidence records no event time, so none is given; a file's
  modification time is never used as one. Its id is its entity's id and a hash
  of the record, so a corrected record replaces the old observation.
- **document** — one per canonical file with a Markdown body: the text, the
  entities it declares and `[[mentions]]`, and the span of the file it is,
  `startLine` to `endLine` at the file's hash.

### Configuring adapters

`.docket.yaml` version 2 lists adapter instances
([`docs/adapter-spec.md`](docs/adapter-spec.md) §5):

```yaml
version: 2

adapters:
  - id: local                        # unique; names the instance in answers and errors
    module: "@docket/adapter-jsonl"   # a package, or ./a/file.mjs relative to .docket.yaml
    roles: [projection, query]       # default: both; a role left out never runs
    config:                          # the adapter's own settings
      output: .docket/.index

  - id: enterprise-graph
    module: "@docket/adapter-neo4j"
    roles: [query]                   # asked questions, never synced into
    config:
      uri: "neo4j+s://graph.internal.example"
      database: project-memory
      username: docket
      passwordEnv: DOCKET_GRAPH_PASSWORD
      scope: payments-project

  - id: company-memory
    module: "./tools/docket/company-memory.mjs"
    config:
      endpoint: "https://memory.internal.example"
      tokenEnv: COMPANY_MEMORY_TOKEN

query:
  defaultAdapters: [local, enterprise-graph, company-memory]   # default: every query adapter
  timeoutMs: 30000
  maxConcurrentAdapters: 3
  synthesis: true
```

An instance's `id` is its identity, separate from its module, so one package
can serve several instances — two Neo4j databases, say. docket itself checks
only this envelope, strictly: an unknown field, a repeated id, a role other than
`projection` or `query`, a `runtime` that is not defined or a default adapter
that is not configured for `query` is an error naming the instance. Everything
under `config` belongs to the adapter, which receives it as written and
validates it when the docket opens; the bundled adapters reject a field they do
not know rather than ignore it, and their errors name the instance too.

Secrets never go in the file. An adapter takes the *name* of the environment
variable holding one — `passwordEnv`, `apiKeyEnv`, `tokenEnv` — and reads the
value itself; docket never writes a value into a manifest, error, log or API
response.

`docket ask`, `docket search` and the UI ask the instances
`query.defaultAdapters` names, or every instance with the `query` role, unless
a question names its own. `timeoutMs` is the deadline every adapter answers
within, `maxConcurrentAdapters` how many answer at once, and `synthesis`
whether a summary is written by default
([`docs/adapter-spec.md`](docs/adapter-spec.md) §10). `docket init` writes a
version 2 file.

### Set up a provider: `docket adapter add`

`docket adapter add <provider>` replaces the manual steps for the bundled
adapters. It asks what the adapter needs, shows the resolved plan - the
`.docket.yaml` entry, any runtime group and Compose file, the environment
variables to set, the driver package and the commands to run next - and
applies it only once you confirm:

```bash
docket adapter add neo4j    # an existing or hosted server, or a local container
docket adapter add mem0     # hosted mem0 (app.mem0.ai) or a self-hosted mem0 server
docket adapter add jsonl    # another JSONL index
docket adapter add memvid   # a memvid .mv2 file, searched through the memvid CLI
docket adapter add mempalace  # drawers in a MemPalace wing, through its MCP server
docket adapter add cognee   # a cognee dataset, cognified and searched through its REST API
docket adapter add postgres # tables in a Postgres 16+ you run: full-text, graph paths, optional pgvector
docket adapter add sqlite   # one SQLite file: full-text, graph paths, optional embeddings; no server
docket adapters list        # what is configured, and whether each module and driver loads
```

For **Neo4j**, choose an existing endpoint (its URI, username and the name of
the variable holding its password) or a local container. A local container
gets a runtime group in `.docket.yaml` and a Compose template you then own,
`./infra/docket-<runtime>.compose.yaml`, binding Bolt to `127.0.0.1`. Its
image is the reference you give with `--image` (an internal registry tag or
digest), or, without one, a required `${DOCKET_NEO4J_IMAGE}` Compose reads when
the runtime starts: docket never picks an image. For **mem0**, choose hosted
(an API key variable, `MEM0_API_KEY` by default) or a self-hosted server URL.
mem0's in-process `oss` mode needs an embedder, vector store and LLM, so write
that entry by hand.

**memvid** and **MemPalace** are embedded: no secrets and no runtime group,
only an optional file or palace directory, namespace or wing, and the command
docket runs. Their adapter packages are not bundled with the CLI and not
published to npm, so the plan reminds you to add the package to the project
(a workspace or `file:` dependency), along with the engine each drives and
docket never installs: `npm install -g memvid-cli@2.0.160`, or `pip install
mempalace==3.10.0` and its embedding model, downloaded beforehand.

**cognee** is a server you run: give its URL (`--url`), the name of the
variable holding its API key (`COGNEE_API_KEY` by default) and, optionally, a
dataset (`--dataset`; one unique to the checkout otherwise). Its package is
bundled with the CLI, like jsonl, neo4j and mem0, and needs no driver; docket
never starts cognee: [its README](packages/adapter-cognee/README.md) has a
Docker recipe for a local cognee 1.6.8 on Ollama models.

**Postgres** is a database you run, 16 or later: give the name of the variable
holding its connection URL (`--url-env`, `DOCKET_POSTGRES_URL` by default), and
optionally a schema (`--schema`, `docket_index` by default) and scope. **SQLite**
needs no server: optionally give a file (`--file`; by default one in the
adapter's own state directory). Either takes `--semantic-model` - an Ollama
embedding model such as `nomic-embed-text` - to search by meaning too; for
Postgres that needs the pgvector extension. Both packages are bundled with the
CLI; their drivers are `pg` and `better-sqlite3`. Neither replaces `jsonl` as
the default.

What it will and will not do:

- It never overwrites a file. An existing Compose file at the chosen path is
  kept as it is, and the plan says so.
- It never asks for, shows or writes a secret: only the *name* of the
  environment variable holding one. A value given where a name belongs, or
  credentials in a URL, is refused.
- It writes version 2 entries. In a version 1 `.docket.yaml` it offers to run
  `docket config migrate` first (keeping the original as a backup) and
  otherwise explains how; it never migrates silently.
- It installs the driver (`neo4j-driver`, `mem0ai`, `pg` or `better-sqlite3`) only with your consent,
  with the project's package manager (from `packageManager` or its lockfile):
  asked at a terminal, or `--install`.
- It never pulls an image or starts a container. It prints `docket runtime up
  <id>` for you to run, and can run `docket runtime plan <id>` (which starts
  nothing) when asked (`--plan-runtime`). For an endpoint it can check the
  connection (`--check`), opening the adapter as `docket sync` would.

Scripts and CI pass the answers as options and `--yes` to apply without asking;
a required answer that is missing is an error naming its option, and an option
that does not apply to what was chosen is refused. `--dry-run` prints the plan
and changes nothing.

```bash
docket adapter add neo4j --mode local --image registry.internal/neo4j:5.26 --yes
docket adapter add neo4j --url neo4j+s://graph.internal.example --password-env DOCKET_GRAPH_PASSWORD --yes
docket adapter add mem0 --mode platform --api-key-env MEM0_API_KEY --install --yes
docket adapter add mem0 --mode server --url http://localhost:8888 --dry-run
docket adapter add postgres --url-env DOCKET_POSTGRES_URL --semantic-model nomic-embed-text --install --yes
docket adapter add sqlite --install --yes
```

`docket adapter add --help` lists every option. A project-local adapter module
is added to `.docket.yaml` by hand ([Writing an adapter](#writing-an-adapter)).

### Version 1 files

A version 1 `.docket.yaml` keeps working unchanged. Its `projections` are read
as adapter instances: each entry's `type` picks the module and names the
instance (`jsonl`, `mem0`, then `mem0#2` for a second of a type; `type: file`
still means `jsonl`), its `runtime`
moves to the instance, and every other field becomes the instance's `config`
— every mem0 mode, Neo4j setting and scope included. Both roles are enabled,
as before.

`docket config migrate --dry-run` prints the file rewritten as version 2.
`docket config migrate` shows it and asks before writing; `--write` writes
without asking, which is also the only way it writes without a terminal. Either
way it first copies the original to `.docket.yaml.v1.bak` (or `.v1.bak.2`, never
over an existing backup). Only `version` and `projections` change, and comments
stay, though comments inside the old entries keep their version 1 wording. The
rewritten file loads as exactly the same configuration, so the next sync
reprojects nothing.

### The bundled adapters

**`jsonl`** (`@docket/adapter-jsonl`) writes `documents.jsonl`, `nodes.jsonl`
and `edges.jsonl` under `output` (default `.docket/.index`) — a readable view
of exactly what projections receive. Output is deterministic, so rebuilds are
byte-identical and diffable. It is the default, and the only adapter `docket
ask` has out of the box: a lexical keyword search over titles, ids, tags and
bodies, answering with each matching entity and the paragraphs of it that
matched, at the revision it was projected.

**`mem0`** (`@docket/adapter-mem0`) stores each resource as one verbatim memory
(`infer: false`): the title, type, body and tags as text (after the document
prefix, when `prefixes` is set); the id, type, paths, hash, tags, confidence and evidence count as
metadata. Rebuilds reproduce it exactly and cost no LLM calls. Documents with
`index.vector: false` are left out. It needs the optional `mem0ai` package
(`pnpm add mem0ai`).

```yaml
adapters:
  # Hosted mem0. The key comes from the environment, never the file.
  - id: memories
    module: "@docket/adapter-mem0"
    config:
      mode: platform
      apiKeyEnv: MEM0_API_KEY   # default
      # host: https://api.mem0.ai

  # mem0's self-hosted REST server.
  - id: team-memories
    module: "@docket/adapter-mem0"
    config:
      mode: server
      url: http://localhost:8888
      apiKeyEnv: MEM0_API_KEY   # optional: the server can run without auth

  # Or mem0ai/oss in-process. Its `config` goes to mem0's `Memory` constructor
  # untouched, so any embedder, vector store or LLM mem0 supports works.
  - id: local-memories
    module: "@docket/adapter-mem0"
    config:
      mode: oss
      config:
        embedder: { provider: ollama, config: { model: nomic-embed-text } }
        vectorStore: { provider: qdrant, config: { host: localhost, port: 6333 } }
        llm: { provider: ollama, config: { model: "qwen2.5:7b" } }
```

Every mode also takes `minScore` (drop hits below that similarity), `scope`, and
`prefixes` (`{ document, query }`: text the embedding model expects before each
stored memory and each query, such as nomic-embed-text's `search_document: ` and
`search_query: `). Memories already stored keep the text they were stored with, so
run `docket rebuild` after setting or changing `prefixes` (or after upgrading to
a release that changes the stored text).
All modes file memories under one scope, by default
`agentId: docket-<checkout directory>-<hash>`, where the hash is taken over the
checkout's absolute path (symlinks and letter case resolved). Two clones or
worktrees with the same directory name therefore never share a scope. Moving a
checkout to a new path starts a new scope and leaves the old remote one behind.
The path is the only input, so checkouts on different machines at the same path
(devcontainers, Codespaces, CI runners) get the same default scope: if they
point at one shared mem0 or Neo4j server, each must set `scope:` (`userId`,
`agentId` and/or `runId`) explicitly. Set `scope:` too to choose your own.
`docket rebuild` deletes and repopulates the whole scope, so do not share it
with memories written by anything else. The `neo4j` adapter's
`scope` defaults the same way.

Scopes created by earlier versions (`team-memory-<directory>` in mem0, the bare
directory name in Neo4j) are left behind, not migrated or deleted: the first
`docket sync` projects everything into the new scope. Delete the old scope by
hand if you no longer want it, or set `scope:` to the old value to keep using
it. Set
`MEM0_TELEMETRY=false` to turn off the mem0 SDK's telemetry.

**`neo4j`** (`@docket/adapter-neo4j`) writes one `(:Memory:<Type>)` node per
resource and one relationship per (source, rel, target), with `confidence`,
`evidenceCount`, `sources` and `evidence` on both, so a query can ask for what
rests on code alone — and a full-text index over the documents. It needs the
optional `neo4j-driver` package and a running Neo4j server, local or hosted.
A question is answered by one Cypher query the adapter writes itself: the
full-text matches, and from each its best few paths of up to `traverse.hops`
relationships (2 by default), ranked by the product of their relationships'
confidence and damped where they end at a well-connected node. The matches are
the answer's entities; the paths are its graph, each relationship in its stored
direction with its confidence, and each path a derived fact saying why it holds
(`service.orders -depends_on-> service.ledger (0.95, code+manifest)`). The
nodes a path reaches are context, not matches. `traverse.minConfidence` and
`traverse.rels` narrow which relationships a path may follow. With `cypher`
set, a local Ollama model first chooses one of the adapter's hand-written
query templates - what depends on what, who owns something, how two things
connect, how many of a type something is linked to, what is weakly evidenced -
and fills in its parameters, the names in it looked up through the full-text
index (see [the adapter's README](packages/adapter-neo4j/README.md#query-templates)).
When no template fits, the model writes a read-only Cypher query against the
graph's schema instead. That query must bind every pattern it matches to the
instance's scope or it is not run. Either way the rows are kept as the values
they are - a single row of numbers as metrics, anything else as a typed table,
relationships as a graph - each row cited as a derived fact. A template's
result is exhaustive where it enumerates every match; nothing checks that a
model-written query asks what was meant, so its result is never exhaustive and
is marked unverified
(see [the adapter's README](packages/adapter-neo4j/README.md#model-written-cypher)).
The adapter's own query, or a cypher query that fails or finds nothing,
answers with the best matches instead.

```yaml
adapters:
  - id: graph
    module: "@docket/adapter-neo4j"
    config:
      uri: bolt://localhost:7687        # default; any driver scheme, e.g. neo4j+s://
      username: neo4j                   # default
      passwordEnv: NEO4J_PASSWORD       # unset: connect without auth
      # database: neo4j
      # scope: payments-project
      # traverse:                       # how far a search reaches from each match
      #   hops: 2                       # default; 1 to 3
      #   minConfidence: 0              # default; follow only relationships this well supported
      #   rels: [depends_on, owned_by]  # default: every relationship
      # cypher:
      #   model: "qwen2.5:7b"           # Ollama at http://localhost:11434
```

`uri` is also accepted as `url`, its name in version 1 entries.

![A Neo4j subgraph on the docket_search board: the Neo4j adapter exhibit picked, the paths the adapter's own query returned from it drawn at full strength - depends_on Neo4j, adapter-kit and contracts, governed by the core-imports constraint - and each path listed with the confidence and sources of every relationship on it](docs/assets/docket-search-app-neo4j.png)

**`postgres`** (`@docket/adapter-postgres`) and **`sqlite`**
(`@docket/adapter-sqlite`) are opt-in indexes for a team that wants ranked
full-text search and graph answers without Neo4j, mem0 or Qdrant: tables in a
Postgres 16+ you already run, or one SQLite file that needs no server. Each
keeps one row per entity and one per (source, rel, target) link. Search is
full-text by default, ranked by BM25 as Neo4j's Lucene index ranks -
Postgres's `websearch_to_tsquery` over its weighted vectors, with a pg_trgm
lift for titles named or misspelt in the query; SQLite's FTS5 -
and, with `semantic` set, by Ollama embeddings too (pgvector in Postgres; in
SQLite, compared in the adapter), fused by reciprocal rank. A question is
answered with the matches and, from each, its best paths of up to two links,
found by a recursive query over the links table under the same ranking rules
as the Neo4j adapter, so the same graph gives the same paths. Neither is a
default: `jsonl` stays the only adapter a new docket has. See their READMEs for
requirements, configuration and how their search compares:
[postgres](packages/adapter-postgres/README.md),
[sqlite](packages/adapter-sqlite/README.md).

```yaml
adapters:
  - id: postgres
    module: "@docket/adapter-postgres"
    config:
      urlEnv: DOCKET_POSTGRES_URL       # the connection URL, from the environment
      # schema: docket_index            # default
      # semantic: { model: nomic-embed-text }   # needs pgvector
  - id: sqlite
    module: "@docket/adapter-sqlite"
    config: {}                          # index.sqlite in .docket/.index/adapters/sqlite/
```

**`cloud`** (`@docket/adapter-cloud`) answers from a Docket Cloud workspace;
`docket cloud link` sets it up (see [Docket Cloud](#docket-cloud-docket-cloud)).
It is query-only and projects nothing.

### Sync manifests

Each adapter instance enabled for projection has its own manifest,
`<state.dir>/manifests/<id>.json` (default `.docket/.index`), recording the
revision of every input it acknowledged and the files behind each entity. Sync
plans each instance against its own manifest, so an input is handed again
whenever its revision changes — one of its files, or a confidence rule in the
ontology — and an instance that is behind catches up on its own.

- **Failures stay with their instance.** Instances sync concurrently and
  independently. A manifest is written only after its instance flushed, and
  only with what the instance's `ApplyReceipt` acknowledged: a change it
  failed, or left out of the receipt, keeps its previous entry and is retried
  (once more in the same pass when retryable, then on the next sync). An
  instance that cannot be reached, or throws, is reported and its manifest
  left as it was; every other instance still syncs. `docket sync` then exits
  non-zero, naming what failed.
- **Batches are not transactions.** Changes are handed over in batches of up
  to 100, each carrying the checkpoint the instance is at once every change in
  it is acknowledged — a hash identifying exactly the records it then holds.
  Replaying a change an instance already applied must not duplicate it, which
  is how a pass that failed before its manifest was written recovers.
- **Configuration is fingerprinted.** A manifest is tied to its instance's
  module, configuration (as the adapter read it) and scope. Changing an
  instance's endpoint, scope or any setting makes its next sync reset that
  instance's own namespace — never a shared store globally — and project
  everything into it; other instances are untouched. Adding an instance
  projects everything into it alone. Renaming an instance of a bundled adapter
  (jsonl, mem0, neo4j) keeps its manifest; renaming an instance of any other
  module starts it afresh, because its state directory moves with its id.
- **Upgrading reprojects nothing.** Earlier versions kept one manifest,
  `<state.dir>/manifest.json`, for every projection together. When an
  instance has no manifest of its own and that file was written for exactly
  the projections configured now, the instance takes its entity records over
  and is not reset; input kinds it never received before are projected as
  new. The shared file is deleted once every configured instance has its own.
  If the projections changed in the same upgrade, the shared file vouches for
  none of them, and each instance is reset and reprojected as on a first sync.

### Writing an adapter

New engines plug in as memory adapters, through the contracts in
[`packages/contracts`](packages/contracts) (`@docket/contracts`, not published
on its own; its code ships bundled inside `@chrisjowen/docket`, which also
exports its types). The three adapters above are packages too, each with its
own configuration and driver dependency, sharing
[`@docket/adapter-kit`](packages/adapter-kit). docket's core imports none of
them: an instance's `module` is loaded only when it is configured.

The standard `@chrisjowen/docket` package ships all three, and the cognee and
cloud adapters, bundled in `dist/bundled`; the cognee adapter is also exported
as `@chrisjowen/docket/adapters/cognee`, beside `/adapters/neo4j` and
`/adapters/mem0`. The drivers stay optional: install `neo4j-driver` or `mem0ai`
next to docket only for the adapter you configure. A jsonl-only project needs
neither, nor Docker, Python or network access. A project's own install of an
adapter package (from a private registry or a workspace) is used in preference
to the bundled copy. For a minimal core, build docket with only the adapters
you want bundled — `DOCKET_BUNDLED_ADAPTERS=jsonl pnpm build`, or empty for
none. The `@docket/adapter-*` packages are not published to npm, so a project
using a minimal core cannot `npm install` the adapters it left out: a
configured adapter that is neither installed nor bundled fails with an error
saying it is not included in this build, and that a build with
`DOCKET_BUNDLED_ADAPTERS` unset or listing it includes it.

A project-local adapter is a compiled `.js` or `.mjs` module whose default
export is an `AdapterDefinition`
([`docs/adapter-spec.md`](docs/adapter-spec.md) §7, §12), named by its path in
`module`. A program can also open a docket with more adapters than the file
lists:

```ts
import { createDocket } from '@chrisjowen/docket'

const docket = await createDocket({
  projectRoot,
  // A compiled module relative to .docket.yaml, or a package installed in the project.
  adapters: [{ id: 'company-memory', module: './tools/docket/company-memory.mjs', config }],
  // Or a definition passed in directly.
  registrations: [{ id: 'other-memory', definition, config }]
})
```

docket never installs an adapter package, and runs a `.ts` adapter only with a
TypeScript runner passed as `typescript`.

Three recall engines are adapter packages loaded this way, not bundled with
the CLI: [`@docket/adapter-memvid`](packages/adapter-memvid) (a memvid `.mv2`
file, searched lexically through the memvid CLI),
[`@docket/adapter-mempalace`](packages/adapter-mempalace) (drawers in a
MemPalace wing, recalled through its MCP server) and
[`@docket/adapter-cognee`](packages/adapter-cognee) (a cognee dataset,
cognified into a knowledge graph and searched through cognee's REST API, with
its cited answer as a derived fact when asked). Each answers with source
passages and the canonical records they came from; their READMEs list the
engine versions they were tested against, what each needs installed, and what
each does not do.

### Package entry points

A program builds on `@chrisjowen/docket` through the entry points its
`exports` names, never through its built files (`dist/...`), which can move
in any release:

| Import | What it is |
| --- | --- |
| `@chrisjowen/docket` | The programmatic API: `createDocket`, sync, validation, the graph browser, the MCP server, asking, and the adapter contracts' types |
| `@chrisjowen/docket/contracts` | The adapter contracts (`@docket/contracts`): types, runtime validators and `unacknowledged` |
| `@chrisjowen/docket/adapter-kit` | The kit the bundled adapters are built with (`@docket/adapter-kit`) |
| `@chrisjowen/docket/adapters/neo4j`, `/adapters/mem0`, `/adapters/cognee`, `/adapters/postgres`, `/adapters/sqlite` | The bundled Neo4j, mem0, cognee, Postgres and SQLite adapters |
| `@chrisjowen/docket/sync/inputs` | The canonical inputs sync derives from a docket |
| `@chrisjowen/docket/manifest/plan`, `/manifest/adapter-manifest` | Each adapter instance's sync plan, and what its manifest records |
| `@chrisjowen/docket/source/parser`, `/source/hashing` | Parsing a canonical Markdown document, and the content hash revisions use |
| `@chrisjowen/docket/ontology/icons` | The icons an ontology type can name |
| `@chrisjowen/docket/open/graph`, `/open/types` | The graph `docket open` browses, and the shapes its API returns |
| `@chrisjowen/docket/mcp/search`, `/mcp/types` | What `docket_search` finds, as text and as its MCP app's graph |
| `@chrisjowen/docket/mcp/surface` | Docket's MCP surface: every tool's definition, argument checks and answers, which every Docket MCP server offers |
| `@chrisjowen/docket/workspace` | The workspace core the write tools write through: how a write becomes a document, evidence, supersession, and the ontology's change check and migrations |
| `@chrisjowen/docket/query/ask`, `/query/snapshot`, `/query/synthesis`, `/query/legacy` | Asking: the coordinator, the snapshot it reads, the synthesis prompt and citations, and the search result shape |

Everything the root exports from these modules is also exported there; a
subpath imports one module without the rest of docket, which suits a host
that bundles code for a browser. The declarations of every entry point are
recorded in
[`packages/docket/test/public-api.snapshot.txt`](packages/docket/test/public-api.snapshot.txt),
and the tests fail when they change, so an API change is always made on
purpose.

### The server core

[`@chrisjowen/docket-server`](packages/server) is the core a Docket server is
built on, shared by Docket Cloud and a self-hosted, single-tenant server: the
ports a deployment plugs its storage, sign-in and tenancy into, the scope
and role vocabulary MCP calls are checked against (also
`@chrisjowen/docket-server/auth`, safe for a browser), the ontology lifecycle,
how a write becomes a document (docket's own workspace core), the canonical
store on Postgres (`@chrisjowen/docket-server/postgres`), the MCP tools - the
same surface docket's own MCP server offers - and endpoint
(`@chrisjowen/docket-server/mcp`), the reconcile and search loops
(`@chrisjowen/docket-server/runtime`), and `docket serve`
(`@chrisjowen/docket-server/serve`). It is published on its own,
imports nothing of any one deployment, and records its API in
[`packages/server/test/public-api.snapshot.txt`](packages/server/test/public-api.snapshot.txt)
the same way. See [its README](packages/server/README.md).

## Local runtimes

An adapter connects to a service; docket does not start one unless asked.
Hosted and already-running services need nothing more, and no command but
`docket runtime` ever calls Docker - not sync, watch, search, `open` or
loading an adapter, even with a `runtimes` section configured.

To have docket manage local containers explicitly, write your own Compose file
with the images you approve, and name it in a `runtimes` group - or have
`docket adapter add neo4j --mode local` write both from the image you give
([Set up a provider](#set-up-a-provider-docket-adapter-add)). An adapter
instance's `runtime:` says which group it connects to (in a version 1 file, a
projection's `runtime:` does):

```yaml
adapters:
  - id: dev-graph
    module: "@docket/adapter-neo4j"
    runtime: graph-dev
    config:
      uri: bolt://127.0.0.1:17687
      passwordEnv: DOCKET_GRAPH_PASSWORD

runtimes:
  graph-dev:
    provider: docker-compose
    composeFile: ./infra/docket-memory.compose.yaml   # relative to .docket.yaml
    projectName: docket-payments
    pullPolicy: never        # never (default) | missing | always
    services: [graph]        # default: every service in the file
```

```yaml
# infra/docket-memory.compose.yaml - yours; docket never rewrites it
services:
  graph:
    image: ${DOCKET_NEO4J_IMAGE:?Set the approved image reference}
    ports:
      - "127.0.0.1:17687:7687"
    environment:
      NEO4J_AUTH: ${DOCKET_NEO4J_AUTH:?Set the local authentication value}
    volumes:
      - graph-data:/data
volumes:
  graph-data: {}
```

docket has no images of its own: the image is exactly what the Compose file
resolves, an internal registry tag or digest included, and registry logins are
Docker's own. Commands, entrypoints, health checks, networks and extra services
all go in the Compose file.

- `docket runtime plan <id>` checks the group and the Compose file (through
  `docker compose config`, which starts nothing) and prints each service's
  image, ports, volumes and environment variable names - never their values -
  with the exact commands `up`, `status` and `down` run.
- `docket runtime up <id>` runs `docker compose up --detach --pull <pullPolicy>
  --no-build`: Compose enforces the pull policy, and a Compose too old to
  support it fails rather than pulling. docket never builds images.
- `docket runtime status <id>` lists the project's containers by Compose
  label (`docker ps`), so it changes nothing and needs none of the Compose
  file's variables set.
- `docket runtime down <id>` runs `docker compose --project-name <projectName>
  down` without the Compose file, so it too needs none of the file's variables
  set, and keeps named volumes. Only `--destroy-volumes` adds `--volumes`;
  `docket rebuild` never touches containers or volumes.

## Claude Code plugin

`packages/claude-plugin/` contains skills and hooks that let Claude capture
durable project knowledge by editing the same canonical files a human would.
Agents never write to an index. See its
[README](packages/claude-plugin/README.md).

## Development

```bash
pnpm install
pnpm build       # the adapter contracts, kit and adapters and the web UI
                 # first, then docket, which ships copies of them, then
                 # docket-server, which validates with docket; the
                 # end-to-end tests run the built CLI, so build first
pnpm typecheck   # sources and tests
pnpm test        # the contracts', adapters', CLI's, server's and plugin's suites;
                 # set DOCKET_TEST_PG_URL to a Postgres role that may create
                 # databases to run docket-server's store suites and the
                 # Postgres adapter's too (pgvector/pgvector:pg17 runs its
                 # semantic suite as well)
pnpm -C packages/docket eval:ask   # how well docket ask answers: calls models,
                                   # so never part of pnpm test
pnpm -C packages/docket eval:search:download  # fetch the search evaluation's datasets
pnpm -C packages/docket eval:search           # speed, accuracy and relevance of search
```

The ask evaluation scores `docket ask` over the example docket. It counts
correct answers, refusals and hallucinations, and penalises a wrong answer
more than a refusal. See
[`packages/docket/eval/ask/README.md`](packages/docket/eval/ask/README.md).

The search evaluation loads corpora from six ontologies - SDLC, people and
organisations, CRM, personal knowledge, research and a product catalogue -
into local dockets, and compares search strategies on relevance, on what
they return when nothing answers ("who is sophia"), and on latency. See
[`packages/docket/eval/search/README.md`](packages/docket/eval/search/README.md)
and its [results](packages/docket/eval/search/RESULTS.md).

To work on the web UI with hot reload, run `docket open --no-open` in a
repository with a `.docket/`, then `pnpm -C packages/docket-ui dev`; the dev
server proxies `/api` to it (set `DOCKET_API` if it is not on port 4380).

The Wheelhouse plugin's built files are committed, the docket it runs
(`wheelhouse/docket/`) among them: after changing `wheelhouse/src`, the web UI
or docket itself, run `pnpm build`, then `pnpm -C wheelhouse build`. Its tests
(`pnpm test` runs them) fail while they are out of date.

Layout, phases and track ownership are in [`PLAN.md`](PLAN.md). The full
specification is [`docs/SPEC.md`](docs/SPEC.md).

## Releasing

Work lands on `dev`, the default branch, by squash pull request; the fast lane
(`ci.yml`) gates it. `main` moves only by promotion or by a hotfix, and
releases are tagged on `main`. To promote, run `scripts/promote.sh <sha>`
(`--dry-run` shows what would go): it fast-forwards `main` to that exact `dev`
commit once both the fast lane and the heavy suites (`heavy.yml`) have passed on
it, so `main` stays linear and shares `dev`'s history. Without a commit it takes
dev's newest one that has passed both. The heavy suites run on dev's tip each
night; to promote a newer commit, run them first with
`gh workflow run heavy.yml --ref dev`. Promotion happens weekly, and whenever
the captain says "ship it".

A hotfix branches from `main` and goes into `main` by squash pull request, and
is released from `main`. Afterwards merge `main` back into `dev` with a merge
commit (a pull request from `main` into `dev`, merged with "Create a merge
commit", never squashed), so `dev` contains `main` again and the next promotion
is still a fast-forward. `promote.sh` refuses to promote until it has.

[`.github/workflows/publish.yml`](.github/workflows/publish.yml) publishes
`@chrisjowen/docket` to npm, with provenance, when a `v<version>` tag is pushed
(or a GitHub release creates one). It builds, typechecks and tests first, and
refuses a tag that does not match `packages/docket/package.json`.

1. Bump `version` in `packages/docket/package.json`, `CLI_VERSION` in
   `packages/claude-plugin/scripts/cli.js` and `version` in
   `.wheelhouse-plugin/plugin.json` to match (the plugins' tests fail until
   they agree), merge it into `dev` and promote it to `main`.
2. Tag that commit on `main` `v<version>` and push the tag, or publish a
   GitHub release for it.

The workflow authenticates with npm trusted publishing: on npmjs.com,
`chrisjowen/docket` and `publish.yml` are `@chrisjowen/docket`'s trusted
publisher, so GitHub's OIDC token both publishes and signs provenance, with no
token or 2FA approval. The `NPM_TOKEN` repository secret is used only if
trusted publishing is not configured.

Check what a release will contain with `npm pack --dry-run` in
`packages/docket`.

`@chrisjowen/docket-server` is released the same way on its own version line:
bump `version` in `packages/server/package.json` and add its notes to
[`packages/server/CHANGELOG.md`](packages/server/CHANGELOG.md), merge and
promote it, then tag that commit on `main` `docket-server-v<version>`.
[`.github/workflows/publish-server.yml`](.github/workflows/publish-server.yml)
publishes it, with `publish-server.yml` as `@chrisjowen/docket-server`'s trusted
publisher on npmjs.com.

The same `v<version>` tag also has
[`.github/workflows/image.yml`](.github/workflows/image.yml) build and push
`docket serve`'s image to GHCR (`ghcr.io/chrisjowen/docket`), tagged
`<version>`, `<major>.<minor>` and `latest`, once its chart and Compose check
passes. No separate step is needed, and it is never pushed by hand.

## Contributing and licence

The docket CLI, the server core, the UI, the contracts and the adapters
(`packages/`) are licensed under the [Apache License, Version 2.0](LICENSE).
The multi-tenant server platform (`platform/`) is licensed under the
[GNU Affero General Public License, version 3 only](platform/LICENSE).
[`LICENSING.md`](LICENSING.md) says which licence covers which package.
Contributions are welcome under the licence of the part they change, with each
commit signed off under the Developer Certificate of Origin; see
[`CONTRIBUTING.md`](CONTRIBUTING.md).

---

<sub>The case-file illustration at the top, `docs/assets/docket-hero.svg`, is
original artwork drawn for this repository; it uses no third-party images. The
`docket open` screenshot shows the [`examples/acme-platform`](examples/acme-platform)
case file.</sub>
