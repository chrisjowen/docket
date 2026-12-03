/**
 * What `docket open` serves to its web UI, as JSON. Self-contained - no
 * imports - so the UI package can share these types without compiling the
 * rest of docket.
 *
 * Provenance travels as an open record and the parsed frontmatter as a whole,
 * so fields added to the file format show up in the UI without a change here.
 */

/** How far a resource or relationship can be trusted, as docket computed it from the evidence. */
export interface UiAssessment {
  /** 0 to 1. */
  confidence: number
  /** `evidence`: computed from observations. `stated`: the file's own figure. `unevidenced`: the ontology's default. */
  basis: 'evidence' | 'stated' | 'unevidenced'
  /** Distinct observations behind it. */
  evidenceCount: number
  /** Independent source kinds that corroborate it. */
  sources: string[]
}

/** One observation: where it was seen - file, lines, endpoint, URLs - when, and by whom. */
export type UiEvidence = Record<string, unknown>

export interface UiLink {
  rel: string
  target: string
  attributes?: Record<string, unknown>
  evidence?: UiEvidence[]
  assessment?: UiAssessment
}

export interface UiEntity {
  id: string
  type: string
  title: string
  /** Repo-relative path of the canonical file - the first, when several declare the id. */
  path: string
  /** Every file that declares this id, merged into this entity. */
  paths: string[]
  tags: string[]
  attributes: Record<string, unknown>
  links: UiLink[]
  /** Weak `[[id]]` references found in the body. */
  mentions: string[]
  /** Markdown body, frontmatter stripped. */
  content: string
  /** Who wrote it, when the file says. */
  provenance?: Record<string, unknown>
  /** Every observation of it, from all its files. */
  evidence: UiEvidence[]
  /** Its confidence, computed from the evidence. Absent when no ontology could be loaded. */
  assessment?: UiAssessment
  /** The first file's frontmatter exactly as parsed, including fields docket does not model. */
  frontmatter: Record<string, unknown>
}

export interface UiEdge {
  source: string
  rel: string
  target: string
  attributes?: Record<string, unknown>
  evidence?: UiEvidence[]
  assessment?: UiAssessment
  /** No file defines the target yet. */
  dangling: boolean
}

export interface UiDefinition {
  name: string
  description?: string
}

export interface UiTypeDefinition extends UiDefinition {
  /** The Lucide icon to draw it with: its own, else docket's built-in one for the name, else a generic one. */
  icon: string
}

export interface UiDiagnostic {
  severity: 'error' | 'warning'
  code: string
  message: string
  path?: string
  id?: string
}

/** How far the search index lags the files. Search answers from the index; the graph reads the files. */
export interface UiIndexStatus {
  /** The index was synced for the configured projections at least once. */
  synced: boolean
  /** Entities added, changed or removed since the last sync. */
  behind: number
}

/** `GET /api/graph`: every entity and relationship, read from the canonical files. */
export interface UiGraph {
  project: { name: string; root: string }
  entities: UiEntity[]
  edges: UiEdge[]
  /** Resource types and relationships the ontology registers, for labels and descriptions. */
  types: UiTypeDefinition[]
  relationships: UiDefinition[]
  diagnostics: UiDiagnostic[]
  index: UiIndexStatus
}

export interface UiSearchHit {
  id: string
  score?: number
  detail?: string
}

export interface UiSearchSource {
  name: string
  hits: UiSearchHit[]
  note?: string
  error?: string
}

/** One step of a path, walked from `nodes[i]` to `nodes[i + 1]`. */
export interface UiPathStep {
  rel: string
  /** The link points from `nodes[i]` to `nodes[i + 1]`; false when it points back. */
  forward: boolean
}

/** A chain of relationships joining two found entities. */
export interface UiPath {
  nodes: string[]
  steps: UiPathStep[]
}

/** `GET /api/ask?q=`: the answer `docket search` gives, plus how the found entities connect. */
export interface UiAnswer {
  query: string
  sources: UiSearchSource[]
  documents: { id: string; type: string; title: string; path: string; foundBy: string[] }[]
  paths: UiPath[]
  diagnostics: UiDiagnostic[]
  index: UiIndexStatus
}

/** A model's account of what an answer found, citing the exhibits it rests on. */
export interface UiSummary {
  /** Prose, citing exhibits by id in square brackets: `[service.orders]`. */
  text: string
  /** Exhibits the text cites, in the order it first cites them. Only ids that were found. */
  cited: string[]
  /** The model that wrote it. */
  model: string
  /** Served from `.docket/.cache/` because neither the question nor its exhibits changed. */
  cached: boolean
  /** When the model wrote it. */
  createdAt: string
}

/** `GET /api/chat?q=`: an answer, summarized by a model - `claude` unless another is configured. */
export interface UiChatAnswer {
  query: string
  /** What `docket search` found - what the summary was built from. */
  answer: UiAnswer
  summary: UiSummary | null
  /** Why there is no summary. */
  notice?: {
    /** `unconfigured`: no model to summarize with - `claude` is not installed and no other is set. `empty`: nothing found to summarize. `failed`: the model failed. */
    reason: 'unconfigured' | 'empty' | 'failed'
    message: string
  }
}

/** `GET /api/health`: that this is docket open, for which repository, and which other pages may use it. */
export interface UiHealth {
  service: 'docket-open'
  /** The repository root it serves. */
  root: string
  /** Pages besides its own that may use the API (`docket open --allow-origin`). */
  allowOrigins: string[]
  /** Where its MCP server answers, over Streamable HTTP (docs/mcp.md). */
  mcp: string
}

/** A credential that reaches this project's MCP, as the MCP page lists it: never the secret itself. */
export interface UiMcpToken {
  name: string
  /** The token's first characters, to tell tokens apart. */
  prefix: string | null
  /** `owner`, `admin`, `editor` or `viewer`. */
  role: string
  /** The most it may do; its role cuts it further on every call. */
  scopes: string[]
  /** The workspaces it opens, by slug; `*` for every one. */
  workspaces: string[]
  /** The person its writes are made as. */
  actsFor: string | null
  createdAt: string | null
  /** Set in the server's config file, so `docket serve token revoke` cannot remove it. */
  inConfig: boolean
}

/** An MCP client's OAuth sign-in, acting as one token: never its secrets. */
export interface UiMcpConnection {
  id: string
  /** The client's name, as it registered. */
  name: string
  /** The token it acts as. */
  token: string
  scopes: string[]
  createdAt: string
  /** When it can no longer refresh, unless it is used before then. */
  expiresAt: string
}

/** What a server that hands out credentials says about them to the signed-in page (`docket serve`). */
export interface UiMcpCredentials {
  /** The token the page signed in with. */
  you: UiMcpToken | null
  /** Every token that reaches this project; null when the signed-in token may not list them (only an owner's or admin's may). */
  tokens: UiMcpToken[] | null
  /** MCP clients signed in with OAuth: every one for an owner or admin, else the signed-in token's own; null where there is no OAuth. */
  connections: UiMcpConnection[] | null
  /** Whether a client may sign in with OAuth (`/.well-known/oauth-authorization-server`) instead of sending a token. */
  signIn: boolean
}

/**
 * `GET /api/mcp`: how an agent connects to this project's MCP, for the MCP
 * page. Read only: tokens are made and revoked with `docket serve token`.
 */
export interface UiMcp extends UiMcpCredentials {
  /** Where its MCP server answers, over Streamable HTTP (docs/mcp.md). */
  mcp: string
  /** `none`: docket open, answering this machine alone. `token`: a bearer token from `docket serve token create`. */
  auth: 'none' | 'token'
}

/**
 * `GET /api/settings`: the Settings page's read of `.docket.yaml` and how
 * the server runs it. Read only: the file is edited, never this page. No
 * adapter's own configuration is in it, since it can hold credentials.
 */
export interface UiSettings {
  /** The configuration file, relative to the project root. */
  configFile: string
  /** Where the documents are: the directory, and which files in it. */
  source: { root: string; include: string[]; exclude: string[] }
  /** The ontology file. */
  ontology: string
  /** Where each adapter instance's sync manifest is kept. */
  stateDir: string
  /** Each adapter instance: what serves it and the roles it runs in. */
  adapters: { id: string; module: string; roles: string[]; runtime: string | null }[]
  /** How a question is asked: `defaultAdapters` null asks every instance with the query role. */
  query: { defaultAdapters: string[] | null; timeoutMs: number; maxConcurrentAdapters: number; synthesis: boolean }
  /**
   * The model answers are summarised with, and whose choice it is: the
   * project's `summarize`, or the server's own; null when the server has none.
   */
  summarize: { provider: string; model: string | null; url: string | null; timeoutMs: number; from: 'project' | 'server' } | null
  /** Who keeps the projections in sync: whoever starts one from this page (docket open), or the server after every write. */
  sync: 'page' | 'server'
}

/** `GET /api/session`: what the page must send to change anything. Served only to the machine itself. */
export interface UiSession {
  /** Made when `docket open` started; sent back in `x-docket-session`. */
  token: string
}

/** How far a sync has got: reading the files, projecting into the instances, writing what they hold. */
export type UiSyncStage = 'validating' | 'projecting' | 'recording'

/** What one sync did to one adapter instance. */
export interface UiSyncAdapterResult {
  id: string
  /** `waiting`: its pass has not finished. `synced`: everything was acknowledged. `failed`: see `error`. */
  state: 'waiting' | 'synced' | 'failed'
  /** Records it was handed - entities, observations and documents. */
  projected: number
  removed: number
  /** Entities it already held as they are. */
  unchanged: number
  /** Changes it did not acknowledge, which wait for the next sync. */
  failed: number
  /** Why it did not fully sync, in plain words. */
  error?: string
}

/** One sync started from the UI - the same run as `docket sync`. */
export interface UiSyncRun {
  id: string
  state: 'running' | 'succeeded' | 'failed'
  /** The instances asked for; null syncs every one enabled for projection. */
  adapters: string[] | null
  startedAt: string
  finishedAt?: string
  /** While running: what it is doing now. */
  stage?: UiSyncStage
  /** Each instance synced, in configuration order, as its pass finishes. */
  results: UiSyncAdapterResult[]
  /** Files with errors, whose records keep what they last projected. */
  fileErrors: number
  /** Why the sync failed or synced nothing, in plain words. */
  error?: string
}

/** An instance enabled for projection, and how far it lags the files. */
export interface UiSyncTarget {
  id: string
  /**
   * `current`: holds the files as they are. `behind`: files changed since it
   * last synced. `unsynced`: never synced with its present configuration.
   * `unknown`: docket cannot tell.
   */
  state: 'current' | 'behind' | 'unsynced' | 'unknown'
  /** Changes a sync would hand it now. */
  behind?: number
  /** When its last full sync finished, as far as this docket recorded. */
  lastSyncedAt?: string
}

/** `GET /api/sync`: the latest sync started here, and how out of date each projection is. */
export interface UiSyncStatus {
  /** The sync running now or the last one started from this UI; null before the first. */
  run: UiSyncRun | null
  adapters: UiSyncTarget[]
  /** Any instance is behind the files or has never synced. */
  outOfDate: boolean
  /** When the most recent full sync of any instance finished. */
  lastSyncedAt?: string
  /** Why the projections could not be read, in plain words. */
  error?: string
}
