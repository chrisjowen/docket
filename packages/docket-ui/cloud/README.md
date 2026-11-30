# The multi-tenant server's web UI

`@docket/cloud-ui`: the pages of `docket serve --config` (the multi-tenant
server in [`platform/`](../../../platform)) as a static single-page app
(SvelteKit, `adapter-static`) that calls the **public API** alone, `/api/v1`.
It is licensed under the [AGPL-3.0-only](LICENSE), like the server; the rest
of `packages/docket-ui` keeps its Apache-2.0 licence
([`LICENSING.md`](../../../LICENSING.md)).

Every page of the product is here, each a client of the API: signing in, the
consent screen of an MCP client's OAuth sign-in, signing up and setting an
account up, the account's and its dockets' pages, and the operator console.
The server keeps what is not a page: its API, MCP, the OAuth and GitHub
redirects (signing in with GitHub or an OIDC provider, installing the GitHub
App), a docket's bare address (which opens its overview) and its YAML
export. Both apps share one shell, one look and one set of components
(`$platform`).

| Page | Here since | API operations |
| --- | --- | --- |
| Signing up and setting an account up (`/start`, `/a/{account}/start/space`, `…/start/docket`, `…/start/connect`, `…/start/invite`) | B5 | `signup.overview`, `accounts.create`, `me.invites.accept`; `setup.get`, `setup.spaces`, `setup.invites`; step 4 is New docket |
| The quick start: its hub, way 1 on the website (`/quickstart`, `…/signin`, `…/making`, `…/assistant`, `…/connect`, `…/remember`, `…/done`) and way 2 through an assistant (`/quickstart/agent`, `…/agent/{assistant}/{app or tool}`); someone new lands here from Home | Quick start | `auth.methods`, `auth.demo`, `personal.get`, `personal.ensure`, `me.connections.list`, `documents.list`; the one line points an assistant at the server's `/AGENTS.md` |
| Sign in (`/signin`), which says whether sign-up is open and the limits a new account gets | B5 | `auth.methods`, `auth.password`, `auth.demo`; GitHub and OIDC sign-in stay redirects through the server |
| The operator console: accounts (`/admin/accounts`) | B5 | `operator.accounts.list`, `operator.accounts.update` |
| Home, and an invite's link (`/`, `/invite/{link}`) | B5 | `me.invites.list`, `me.invites.accept`, `me.invites.decline`; `invite-links.get`, `invite-links.accept`, `invite-links.decline` |
| An MCP client's consent (`/oauth/consent/{uid}`) | B5 | `oauth.consent.get`, `oauth.consent.approve`, `oauth.consent.deny` |
| A docket's Access tab (`/a/{account}/d/{docket}/access`) | B5 | `me.get`, `accounts.navigation`, `accounts.search` (⌘K), `dockets.get`, `dockets.summary`, `access.explain`, `access.who`, `grants.list`, `roles.list`, `grants.create`, `grants.replace`, `grants.delete` |
| A docket's Overview (`…/d/{docket}/overview`) | B5 | `dockets.graph`, `activity.list` (its latest filings), `dockets.get` (its MCP address) |
| A docket's Proposals (`…/d/{docket}/proposals`, `…/proposals/{id}`) | B5 | `proposals.list`, `proposals.decide` |
| A docket's Documents (`…/d/{docket}/documents`, `…/documents/{path}`) | B5 | `documents.list`, `documents.get`, `documents.import`, `documents.retire` |
| A docket's Record (`…/d/{docket}/graph`) | B5 | `dockets.graph`, `records.vocabulary`, `records.history`, `records.search`, `records.explain`, `records.write`, `records.link`, `records.evidence`, `dockets.rebuild` |
| A docket's Schema and its history (`…/d/{docket}/ontology`, `…/ontology/history`) | B5 | `ontology.get`, `ontology.versions`, `ontology.export`, `ontology.drafts.create`, `ontology.drafts.update`, `ontology.drafts.delete`, `ontology.check`, `ontology.convert`, `ontology.score`, `ontology.publish`, `ontology.rollback`, `trust.people.update`, `trust.sources.register`, `trust.sources.unregister` |
| A docket's Activity (`…/d/{docket}/activity`) | B5 | `activity.list` |
| A docket's MCP tab (`…/d/{docket}/mcp`) | B5 | `dockets.credentials`, `dockets.tokens.create`, `dockets.tokens.revoke`, `dockets.connections.revoke` |
| A docket's Settings: General, Sync and Queries (`…/d/{docket}/settings`, `…/settings/sync`, `…/settings/queries`) | B5 | `dockets.settings.overview`, `dockets.settings.update`, `dockets.enrichment.run`, `dockets.enrichment.retire`, `templates.create`, `dockets.delete`; `dockets.sync.overview`, `dockets.sync.status`, `dockets.sync.recheck`; `dockets.queries.overview` |
| A docket's Repos (`…/d/{docket}/repos`) | B5 | `repos.overview`, `repos.connect`, `repos.sync`, `repos.update`, `repos.export`, `repos.disconnect`; installing the GitHub App goes through the server (`…/repos/install`), as signing in does |
| Users (`/a/{account}/members`) | B5 | `members.overview`, `invites.create`, `invites.resend`, `invites.revoke`, `grants.create`, `grants.replace`, `grants.delete`, `members.update`, `members.remove` |
| Settings (`/a/{account}/settings`) | B5 | `accounts.settings.overview`, `accounts.settings.update` |
| Settings › Roles (`/a/{account}/settings/roles`) | B5 | `roles.list`, `roles.create`, `roles.update`, `roles.delete` |
| Settings › System accounts (`…/settings/system-accounts`, `…/system-accounts/{id}`) | B5 | `system-accounts.overview`, `system-accounts.detail`, `system-accounts.create`, `system-accounts.update`, `system-accounts.delete`, `system-accounts.tokens.create`, `system-accounts.tokens.update`, `system-accounts.tokens.revoke`, the grants operations |
| Your tokens & connections (`/a/{account}/tokens`) | B5 | `me.tokens.list`, `me.tokens.create`, `me.tokens.update`, `me.tokens.revoke`, `me.connections.list`, `me.connections.update`, `me.connections.revoke`, `dockets.list` |
| The audit log (`/a/{account}/audit`) | B5 | `audit.overview` |
| Templates (`/a/{account}/templates`) | B5 | `templates.overview`, `templates.create`, `templates.update`, `templates.delete` |
| A space's Dockets and Users & system accounts (`/a/{account}/s/{space}`, `…/access`) | B5 | `spaces.get`, `spaces.overview`, `access.explain`, `access.who`, `grants.list`, `roles.list`, the grants operations, `invites.create` |
| Home (`/a/{account}`) | B5 | `accounts.casebook` |
| A space's Settings (`/a/{account}/s/{space}/settings`) | B5 | `spaces.settings.overview`, `spaces.settings.update`, `spaces.update` (its own key and Neo4j) |
| New space (`/a/{account}/spaces/new`) | B5 | `spaces.create` |
| New docket (`/a/{account}/s/{space}/new`) | B5 | `dockets.new`, `dockets.create`, `docket-drafts.create` |
| A drafted docket's review (`/a/{account}/dockets/new/draft/{id}`) | B5 | `docket-drafts.get`, `docket-drafts.update`, `docket-drafts.delete`, `docket-drafts.accept`, `docket-drafts.check`, `docket-drafts.convert`, `docket-drafts.score` |
| Chat, the account's and a docket's (`/a/{account}/ask`, `…/d/{docket}/ask`) | B5 | `chats.overview`, `chats.ask` (streamed), `chats.delete` |

It calls the operations `@docket/api` defines ([`packages/api`](../../api),
served at `GET /api/v1/openapi.json`), by their ids and with their types; the
server routes, checks and validates every call by the same definition.
`accounts.navigation`, `accounts.search`, `dockets.summary` and `access.who`
are there for the app's frame and the Access tab; the operations inside a
docket (`dockets.graph`, `activity.list` and the rest of `@docket/api`'s
`dockets.ts`) for its pages.

Every page that changes something draws the same forms the server's page
drew, posting to the same actions (`?/name`). Here a page declares those
actions itself (`useActions`, `src/lib/actions.ts`), each an API call, and
answers its forms' posts in the browser: an enhanced form's post as an
`ActionResult`, so its `use:enhance` callbacks, the page's `form` and the
reload run as they did on the server's page; a plain form's post caught
before the browser sends it. Forms posting elsewhere (sign-out) are left
alone.

## How it talks to the server

- **On the page's own origin.** Every call is `/api/v1/...` on the origin the
  page came from: the server itself, or a host that serves this UI and passes
  `/api` through. The session cookie goes with it; every change carries the
  session's CSRF token in `X-CSRF-Token` (`me.get` hands it over).
- **Signed out**, a page sends the browser to `/signin` (this app's, on `auth.*`) and back; signing in and an invite's link draw signed out.
- **Versions.** The build records the API version it was made for
  (`@docket/api`'s `API_VERSION`, in `_ui/manifest.json`). Every `/api/v1`
  answer carries the server's (`X-Docket-Api-Version`), and the page refuses
  to run against another major version, or an older minor one, saying so; a
  standalone host checks the same (`GET /api/v1/openapi.json`) before it
  serves.

## The build boundary

The UI draws the components and client modules the server's pages still use
(`$platform`, the server's `src/lib`) rather than copies of them. The schema editor is not the server's: it is
`packages/docket-ui/src/lib/schema` (`$schema`, Apache-2.0), which `docket open`
draws too; it calls the page through a `SchemaClient` (`editorClient` in
`src/lib/schema.ts` runs the page's own actions). So are the Proposals queue
and its evidence view, `packages/docket-ui/src/lib/trust` (`$trust`), whose
decisions `proposalsPage` in `src/lib/proposals.ts` makes through the page's
actions; the Documents list and document view,
`packages/docket-ui/src/lib/documents` (`$documents`); and the Record page's
capture forms, `packages/docket-ui/src/lib/capture` (`$capture`), whose
writes the page's own actions make. The build
refuses anything that only runs on the server: the server's own code
(`$lib/server`, its routes and hooks, any `*.server.*` module), Node's modules,
SvelteKit's private environment and `$app/server`, the server's packages (bar
the client-safe `@docket/api` and `@docket/platform-tenancy/roles`), and any package not on the
list in [`boundary.js`](boundary.js). The build fails naming the import and
who made it.

## Serving it

**Bundled (the default).** The server's build copies `build/` into its own
`ui/` and serves it: `/_ui/*` and the pages listed in the manifest are the
UI's, everything else the server's. The UI and the API it calls upgrade
together. `--no-ui` (or `ui: { enabled: false }`) serves no page at all -
not even signing in or an MCP client's consent, which are this app's screens:
host the web UI on its own in front of a headless server.

**On its own.** The same files, from a static host or CDN, in front of the
server. The default shape keeps one origin: the host serves the UI's files
and pages and passes everything else - `/api`, sign-in (`/signin`, `/auth`,
`/signout`), OAuth (`/oauth`, `/.well-known`), MCP (`/mcp`) and the pages the
server still renders - through to the server, whose public URL (`ORIGIN`, or
`publicUrl` in `docket-server.yaml`) is this host's. Sign-in callbacks and
OAuth then stay on that one configured origin.

```bash
pnpm --filter @docket/cloud-ui build
node packages/docket-ui/cloud/standalone.mjs --api http://127.0.0.1:4390 --port 4400
node packages/docket-ui/cloud/standalone.mjs --api http://127.0.0.1:4390 --check   # versions only
pnpm --filter @docket/cloud-ui pack:standalone   # dist/docket-cloud-ui-<version>.tgz: site/, serve.js, standalone.mjs
```

`standalone.mjs` is a small reference host, dependency-free Node. Any
reverse proxy does the same; with nginx, for example:

```nginx
location /_ui/ { root /srv/docket-cloud-ui/site; }
location ~ ^/a/[^/]+/d/[^/]+/access/?$ { root /srv/docket-cloud-ui/site; try_files /index.html =404; }
location / { proxy_pass http://docket:4390; proxy_set_header X-Forwarded-For $remote_addr; }
```

Take the page patterns from `site/_ui/manifest.json`, since they grow with each
release. A UI on a genuinely different origin from its API (not proxied) needs
trusted origins, a cookie and CSRF policy and tested OAuth redirects, and is not
supported yet.

## Develop

```bash
node platform/tests/e2e/serve.mjs                 # the server, at http://127.0.0.1:4470
pnpm --filter @docket/cloud-ui dev                # this UI with hot reload, the rest proxied there
DOCKET_API=http://127.0.0.1:4480 pnpm --filter @docket/cloud-ui dev   # another server
pnpm --filter @docket/cloud-ui typecheck          # its own source; the server's files are the server's to check
pnpm --filter @docket/cloud-ui test               # the boundary and the serving module
```

The contract tests for the operations it calls are the server's:
`platform/apps/server/src/lib/server/api/ui.int.test.ts`, with a session
and with API and OAuth tokens, refusals included; the Playwright suite's
`web-ui.e2e.ts` drives the UI bundled, standalone and at phone width.
