# docket-ui

The web UI `docket open` serves: SvelteKit (static, single page), shadcn-svelte
and d3. It is private - `pnpm build` at the workspace root builds it, and the
`@chrisjowen/docket` build copies `build/` into its own `dist/ui`, which the
npm package ships.

It has ten routes, with one inspector beside them all for an exhibit or a
piece of evidence (docs/adapter-spec.md §13):

- **Overview** - Docket Cloud's docket overview: the key figures, the record
  index by type, the latest filings (from Activity), the records whose
  evidence is thinnest, and the MCP address to connect an agent to. It reads
  only what the other views read.
- **Browse** - the canonical graph with its type and relationship filters, a
  table of exhibits and observations filterable by type, source, date and
  assessment, and a history of dated observations (`eventAt` and `observedAt`
  labelled apart) and supersessions. All of it reads the files, never an index.
  **Capture** opens Docket Cloud's capture forms over the board - a new
  resource, a link, or more evidence, each with the evidence its source asks
  for - writing through `/api/records` (`packages/docket/src/open/records.ts`);
  the forms are `src/lib/capture/` (Apache-2.0), the same ones Docket Cloud's
  Record page draws (`$capture`).
- **Ask** - one question to the configured adapters, every `ResultBlock` kind
  drawn by its own renderer (and unknown kinds as structured data), each
  adapter's interpretation, coverage, failures and evidence shown on its own,
  and an optional summary.
- **Documents** - Docket Cloud's Documents tab over the project's canonical
  documents: each with the validator's findings, one document's text and
  its revisions from git, importing docket Markdown files and retiring one.
  It reads and writes `/api/documents` (`packages/docket/src/open/documents.ts`).
  The list and the document view are `src/lib/documents/` (Apache-2.0), the
  same ones Docket Cloud draws (`$documents`).
- **Activity** - Docket Cloud's Activity tab, read back from what the
  project records: commits of its documents by their authors, the files not
  yet committed, ontology publishes and supersede proposals, filtered by
  channel and by who. It reads `/api/activity`
  (`packages/docket/src/open/activity.ts`).
- **Proposals** - Docket Cloud's Proposals tab over the project's supersede
  proposals: the queue by status, and one in full - the two records, its
  evidence explained (`src/lib/trust/why.svelte`), what would carry it, what
  a confirmation would make it - with confirm, reject and accept regardless.
  It reads and writes `/api/proposals` (`packages/docket/src/open/proposals.ts`).
  The component is `src/lib/trust/proposals.svelte` (Apache-2.0), the same
  one Docket Cloud draws (`$trust`); the page hands it its links and how a
  decision is made.
- **Schema** - Docket Cloud's Schema tab over the project's ontology: the
  published head and its open drafts, the schema editor (types and relations,
  sources, policies and the YAML), every change checked against every document
  as it is typed, publishing with a migration, and the history of versions to
  diff, export and roll back to. It reads and writes `/api/ontology`
  (`packages/docket/src/open/ontology.ts`). The editor itself is
  `src/lib/schema/` (Apache-2.0), the same one Docket Cloud's web UI draws
  (`cloud/`, as `$schema`): it fetches nothing, and calls the `SchemaClient`
  its page hands it (`src/lib/schema/client.ts`); `src/lib/schema/schema.css`
  gives it Docket Cloud's look inside the casebook.
- **MCP** (`/connect`) - Docket Cloud's "Connect an agent", read only: the
  MCP address, Claude Code's, other clients' and curl's snippets, and on
  `docket serve` the signed-in token and - for an owner or admin - every token
  that reaches the docket, with the `docket serve token` commands that make
  and revoke them, and the MCP clients signed in with OAuth (`signIn`,
  `connections`). It reads `GET /api/mcp`; no token or connection is made or
  ended from the page.
- **Adapters** - each instance's roles, health and freshness. Never its
  configuration.
- **Settings** - Docket Cloud's General and Sync settings, read only, over
  `.docket.yaml`: where the documents and ontology are, each adapter
  instance's module, roles and runtime (not its own configuration), how
  questions are asked and summarised, and how each projection stands. It
  reads `GET /api/settings` and `GET /api/sync`; the file is edited where it
  lives, never from the page.

The API it reads is defined in
[`packages/docket/src/open/types.ts`](../docket/src/open/types.ts):
`GET /api/graph` for every entity and relationship. Ask, Adapters and the
evidence inspector read the coordinator's API - `POST /api/ask`,
`GET /api/adapters` and `POST /api/evidence`, whose types
[`packages/docket/src/query/wire.ts`](../docket/src/query/wire.ts) defines -
and validate every adapter answer with `@docket/contracts`. Against a server
without the coordinator, Ask answers through the legacy `GET /api/ask` (or
`GET /api/chat` with a summary), translated into one entity block per source,
and Adapters says status is not available.

Each resource type is drawn with its icon: the `icon` its ontology entry
declares, else docket's built-in one for that type name, else a generic one.
The icons a type may name, and that resolution, live in
[`packages/docket/src/ontology/icons.ts`](../docket/src/ontology/icons.ts),
which the server validates against and `src/lib/icons.ts` maps to the bundled
Lucide components.

```bash
# In a repository with a .docket/, serve the API:
docket open --no-open
# Then, here, the UI with hot reload, proxying /api to it:
pnpm dev                          # DOCKET_API=http://127.0.0.1:<port> for another port
# Or with POST /api/ask and GET /api/adapters served from src/lib/ask/fixtures.ts:
pnpm dev:fixtures
```

The Sync button only works against `docket open` directly: the server accepts
a sync only from its own origin on `127.0.0.1`, so one sent through the dev
proxy is refused.

## Inside Wheelhouse

The same casebook is docket's Wheelhouse plugin element,
`<docket-casebook>`: `src/embed/` defines it, mounting the shell
docket open's page draws (`src/lib/components/casebook.svelte`) in a shadow
root, with its views kept in memory (`MemoryNavigator`, `src/lib/nav.svelte.ts`)
rather than as routes, and its API at the project's viewer
(`apiAt(url)`, `src/lib/api.ts`) rather than the page's own origin. Wheelhouse
starts that viewer as `docket open --allow-origin <Wheelhouse's page>`, so the
page may use it. `src/embed/embed.css` leaves the shadcn-svelte colours to
Wheelhouse, so the casebook follows its themes, and keeps the casebook's own
(`src/lib/styles/casebook.css`).

```bash
pnpm build:embed                  # embed/index.js, one ES module
```

The plugin's build (`wheelhouse/build.mjs` at the repository root) builds the
same bundle into `wheelhouse/ui/index.js`; see
[`wheelhouse/README.md`](../../wheelhouse/README.md).

## docket_search's MCP app

`src/mcp-app/` is the app an MCP host draws for docket's `docket_search`
and `docket_get` tools ([docs/mcp.md](../../docs/mcp.md)). For a search it is
the casebook's evidence board (`src/lib/components/card-graph.svelte`)
showing what the search found and the resources one link away, with the
matches listed beside it; for one resource, its card (`resource-card.svelte`).
`view.svelte` picks which from the result's schema. It speaks the
MCP Apps bridge over postMessage (`bridge.ts`), follows the host's light or
dark theme and keeps docket's own look over the host's colours. `vite.mcp-app.config.ts` builds it as one HTML page
with everything inlined, which `pnpm build` writes to `mcp-app/search.html`.
The docket package's build copies it to `dist/mcp-app/`, where `docket open`
serves it as `ui://docket/search.html`.

```bash
pnpm build:mcp-app                # mcp-app/search.html, one self-contained page
```
