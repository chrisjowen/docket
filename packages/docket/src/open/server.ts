import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, normalize, resolve, sep } from 'node:path'

import type { ConversationTurn } from '@docket/contracts'

import type { SyncOptions, SyncResult } from '../commands/sync.js'
import { CONFIG_FILENAME, type SummarizeConfig } from '../config/config.js'
import { loadConfig } from '../config/loader.js'
import { readWorkspace } from '../mcp/local/files.js'
import { localPrincipal, localWriter } from '../mcp/local/tools.js'
import { createMcpServer, INVALID_REQUEST, PARSE_ERROR, type McpServer } from '../mcp/server.js'
import { AskCancelledError, AskRequestError, askProject } from '../query/ask.js'
import { EvidenceRequestError, readEvidenceBody, resolveReferences } from '../query/evidence.js'
import { takeSnapshot } from '../query/snapshot.js'
import { adaptersStatus } from '../query/status.js'
import type { AskBody, EvidenceResponse } from '../query/wire.js'
import { MAX_ONTOLOGY_BYTES } from '../workspace/ontology/yaml-io.js'
import { ask } from './ask.js'
import { chat } from './chat.js'
import { appendTurn, deleteChat, isChatId, listChats, newChat, readChat } from './chats.js'
import { readGraph } from './graph.js'
import { OntologyApiError, ontologyApi, type OntologyAccess, type OntologyAnswer, type OntologyRequest } from './ontology.js'
import { activityApi } from './activity.js'
import { documentsApi } from './documents.js'
import { proposalsApi } from './proposals.js'
import { recordsApi } from './records.js'
import { SyncBusyError, SyncRunner } from './sync-run.js'
import type { UiHealth, UiMcp, UiMcpCredentials, UiSession, UiSettings } from './types.js'

/** Tried first so the UI keeps one address between runs; any free port when it is taken. */
export const DEFAULT_PORT = 4380

export const DEFAULT_ASK_LIMIT = 10
const MAX_ASK_LIMIT = 50

export interface UiServerOptions {
  /** Directory to resolve `.docket.yaml` from on every request. */
  cwd: string
  /** The built web UI: `index.html` and its assets. */
  uiDir: string
  /** Exact port, failing when taken. Omitted: `DEFAULT_PORT`, else any free one. */
  port?: number | undefined
  /** Interface to listen on. Omitted: `DEFAULT_HOST`, this machine only. */
  host?: string | undefined
  /** What `POST /api/sync` runs. Omitted: `docket sync` itself; tests stand in their own. */
  runSync?: ((options: SyncOptions) => Promise<SyncResult>) | undefined
  /**
   * Pages on this machine, besides docket open's own, that may use the API -
   * such as Wheelhouse's, which draws this UI inside its own page. Each is an
   * http(s) origin on loopback (`allowedOrigin` checks one). Omitted: none.
   */
  allowOrigins?: readonly string[] | undefined
  /** docket's search app for `/mcp`. Omitted: the one the build puts in `dist/mcp-app`. */
  mcpAppFile?: string | undefined
  /** False serves the API and MCP alone: every page and asset of the UI is a 404. Default true. */
  ui?: boolean | undefined
}

export interface UiServer {
  url: string
  port: number
  /** The interface it listens on. */
  host: string
  /** The other pages allowed to use the API, as `allowedOrigin` normalised them. */
  allowOrigins: string[]
  close(): Promise<void>
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
}

/**
 * Loopback, so only this machine can reach the UI unless `--host` says
 * otherwise. The API never changes the canonical files - its writes are the
 * summary cache and, when asked from this machine, a sync of the projections -
 * but it serves the repository's knowledge to whoever can reach it, so
 * listening on any other interface is an explicit choice.
 */
export const DEFAULT_HOST = '127.0.0.1'

/** Hosts that listen on every interface: the UI is still addressed through loopback. */
const WILDCARD = new Set(['0.0.0.0', '::'])

/** Addresses a request from this machine arrives from. */
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** The header carrying the per-launch session token back. */
export const SESSION_HEADER = 'x-docket-session'

/** What `GET /api/health` names itself, so a client can tell docket open from another server on the port. */
export const HEALTH_SERVICE = 'docket-open'

/** Where docket's MCP server answers, over Streamable HTTP (docs/mcp.md). */
export const MCP_PATH = '/mcp'

const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * An origin another page may use the API from, normalised (`http://127.0.0.1:4310`),
 * or why it cannot. Only http(s) pages on this machine: the API serves the
 * repository's knowledge and starts syncs, so a page elsewhere never gets it.
 */
export const allowedOrigin = (raw: string): { ok: true; origin: string } | { ok: false; reason: string } => {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return { ok: false, reason: `"${raw}" is not an origin such as http://127.0.0.1:4310` }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `"${raw}" is not an http or https origin` }
  }
  if (!LOOPBACK_NAMES.has(url.hostname)) {
    return { ok: false, reason: `"${raw}" is not on this machine: only 127.0.0.1, localhost and [::1] may be allowed` }
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
    return { ok: false, reason: `"${raw}" is more than an origin: give the scheme, host and port only` }
  }
  return { ok: true, origin: url.origin }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** More for the page to read beside the message, such as the check a publish was refused on. */
    readonly detail: Record<string, unknown> = {}
  ) {
    super(message)
  }
}

const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, {
    'content-type': MIME['.json'] as string,
    'cache-control': 'no-store'
  })
  response.end(JSON.stringify(body))
}

const askLimit = (raw: string | null): number => {
  if (raw === null) return DEFAULT_ASK_LIMIT
  const limit = Number(raw)
  if (!Number.isInteger(limit) || limit < 1) {
    throw new HttpError(400, `limit must be a positive whole number, got "${raw}"`)
  }
  return Math.min(limit, MAX_ASK_LIMIT)
}

const question = (url: URL): string => {
  const query = url.searchParams.get('q')?.trim() ?? ''
  if (query === '') throw new HttpError(400, 'Ask something: the q parameter is empty.')
  return query
}

/** A JSON body is a question or a handful of references: anything larger is refused. */
const MAX_BODY_BYTES = 256 * 1024
/** An ontology request's body: the text, JSON-escaped, and the migration, message and dispositions beside it. */
const MAX_ONTOLOGY_BODY_BYTES = 2 * MAX_ONTOLOGY_BYTES + 256 * 1024

/** A request id the client chose: short and printable, so it is safe to log and echo. */
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/

/**
 * Refuses a request that does not come from this machine, addressed to this
 * server by its loopback name - so neither another machine on the network nor
 * a page on another site, through a DNS name rebound to 127.0.0.1, gets past
 * it - or that a browser says another site sent, unless that site is one
 * `--allow-origin` named.
 */
const localOnly = (request: IncomingMessage, port: number, allowOrigins: ReadonlySet<string>): void => {
  const here = `http://127.0.0.1:${port}/`
  if (!LOOPBACK.has(request.socket.remoteAddress ?? '')) {
    throw new HttpError(403, `This can only be done on the machine running docket open, at ${here}`)
  }
  const host = request.headers.host ?? ''
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}` && host !== `[::1]:${port}`) {
    throw new HttpError(403, `This can only be done from the page docket open serves, at ${here}`)
  }
  const site = request.headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none' && !allowOrigins.has(request.headers.origin ?? '')) {
    throw new HttpError(403, `This can only be done from the page docket open serves, at ${here}`)
  }
}

/**
 * `localOnly`, and a change sent by the page itself - from its own origin, or
 * one `--allow-origin` named - carrying the token this launch handed it.
 */
const pageChange = (request: IncomingMessage, port: number, token: string, allowOrigins: ReadonlySet<string>): void => {
  localOnly(request, port, allowOrigins)
  const here = `http://127.0.0.1:${port}/`
  const origin = request.headers.origin ?? ''
  if (origin !== `http://${request.headers.host ?? ''}` && !allowOrigins.has(origin)) {
    throw new HttpError(403, `This can only be done from the page docket open serves, at ${here}`)
  }
  if (request.headers[SESSION_HEADER] !== token) {
    throw new HttpError(403, 'This page is from an earlier docket open, or its session is missing. Reload the page and try again.')
  }
}

/** Checks a `POST /api/sync` body: nothing, or the instances to sync. */
const syncBody = (body: unknown): string[] | null => {
  if (body === null || body === undefined) return null
  if (!isObject(body)) throw new HttpError(400, 'Send a JSON object: { "adapters": ["..."] }, or nothing to sync every adapter.')
  const { adapters } = body
  if (adapters === undefined || adapters === null) return null
  if (!Array.isArray(adapters) || adapters.length === 0 || !adapters.every((id) => typeof id === 'string' && id !== '')) {
    throw new HttpError(400, 'adapters must be a list of adapter instance ids, or left out to sync every adapter.')
  }
  return [...new Set(adapters as string[])]
}

const readJson = (request: IncomingMessage, response: ServerResponse, options: { allowEmpty?: boolean; limit?: number } = {}): Promise<unknown> =>
  new Promise((done, fail) => {
    const limit = options.limit ?? MAX_BODY_BYTES
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        request.removeAllListeners('data')
        request.resume()
        response.setHeader('connection', 'close')
        fail(new HttpError(413, `The request body is larger than ${limit} bytes.`))
        return
      }
      chunks.push(chunk)
    })
    request.on('error', fail)
    request.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        done(text.trim() === '' && options.allowEmpty ? null : JSON.parse(text))
      } catch {
        fail(new HttpError(400, 'The request body is not JSON.'))
      }
    })
  })

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Checks a `POST /api/ask` body field by field, so a bad one says which. */
const askBody = (body: unknown): AskBody => {
  if (!isObject(body)) throw new HttpError(400, 'Send a JSON object: { "question": "..." }.')
  const { question, adapters, conversation, synthesis, timezone, requestId } = body
  if (typeof question !== 'string' || question.trim() === '') throw new HttpError(400, 'Ask something: question is empty.')
  if (adapters !== undefined && !(Array.isArray(adapters) && adapters.every((id) => typeof id === 'string'))) {
    throw new HttpError(400, 'adapters must be a list of adapter instance ids.')
  }
  const turns =
    conversation === undefined
      ? undefined
      : Array.isArray(conversation) &&
          conversation.every((turn) => isObject(turn) && (turn.role === 'user' || turn.role === 'assistant') && typeof turn.content === 'string')
        ? (conversation as ConversationTurn[]).map(({ role, content }) => ({ role, content }))
        : (() => {
            throw new HttpError(400, 'conversation must be a list of { role: "user" | "assistant", content } turns.')
          })()
  if (synthesis !== undefined && typeof synthesis !== 'boolean') throw new HttpError(400, 'synthesis must be true or false.')
  if (timezone !== undefined && typeof timezone !== 'string') throw new HttpError(400, 'timezone must be an IANA time zone name.')
  if (requestId !== undefined && (typeof requestId !== 'string' || !REQUEST_ID.test(requestId))) {
    throw new HttpError(400, 'requestId must be 1 to 128 letters, digits, ".", "_", ":" or "-".')
  }
  return {
    question,
    ...(adapters !== undefined ? { adapters: adapters as string[] } : {}),
    ...(turns !== undefined ? { conversation: turns } : {}),
    ...(synthesis !== undefined ? { synthesis } : {}),
    ...(timezone !== undefined ? { timezone } : {}),
    ...(requestId !== undefined ? { requestId } : {})
  }
}

/** Questions being answered, by request id, so a client can cancel one by id. */
type InFlight = Map<string, AbortController>

/**
 * `POST /api/ask`: one question through the shared coordinator. The request
 * id - the body's, or one made here - comes back in `x-request-id` and in the
 * answer. The question is cancelled when the client goes away or sends
 * `DELETE /api/ask/<id>`: adapters still answering are closed and the model
 * stopped.
 */
const coordinatedAsk = async (
  request: IncomingMessage,
  response: ServerResponse,
  cwd: string,
  inFlight: InFlight,
  summarize?: SummarizeConfig | false
): Promise<unknown> => {
  const asked = askBody(await readJson(request, response))
  const body: AskBody & { summarize?: SummarizeConfig } =
    summarize === false ? { ...asked, synthesis: false } : summarize ? { ...asked, summarize } : asked
  const requestId = body.requestId ?? randomUUID()
  if (inFlight.has(requestId)) throw new HttpError(409, `A question with request id "${requestId}" is already being answered.`)
  response.setHeader('x-request-id', requestId)

  const controller = new AbortController()
  inFlight.set(requestId, controller)
  const gone = (): void => {
    if (!response.writableFinished) controller.abort()
  }
  response.once('close', gone)
  try {
    const { answer } = await askProject(cwd, { ...body, requestId, signal: controller.signal })
    return answer
  } catch (cause) {
    if (cause instanceof AskRequestError) throw new HttpError(400, cause.message)
    if (cause instanceof AskCancelledError) throw new HttpError(409, `Question ${requestId} was cancelled.`)
    throw cause
  } finally {
    inFlight.delete(requestId)
  }
}

/** What every request is served from. */
interface Context {
  cwd: string
  /**
   * Served by a server for other machines (`docket serve`), which keeps its
   * index in sync itself: the API answers reads only, never starting a sync.
   */
  readOnly?: string | undefined
  /**
   * The model questions are summarised with, when a server sets its own:
   * `false` summarises none. Omitted: as `.docket.yaml` says.
   */
  summarize?: SummarizeConfig | false | undefined
  /** Other pages on this machine allowed to use the API. */
  allowOrigins: ReadonlySet<string>
  uiDir: string
  /** Serve the UI's pages and assets; false: the API and MCP alone. */
  ui: boolean
  inFlight: InFlight
  sync: SyncRunner
  /** Made at launch; the page sends it back with every change. */
  token: string
  /** Known once listening. */
  port: number
  /** docket's MCP server, made once listening: it links to this page. */
  mcp: McpServer | null
  /** Where an agent connects to this project's MCP, as `/api/health` reports it. Omitted: `MCP_PATH`. */
  mcpPath?: string | undefined
  /**
   * What a request may do to the ontology, on a server that decides it per
   * caller (`docket serve`, by the signed-in token). Omitted: docket open's
   * rule, everything for the page on this machine.
   */
  ontology?: ((request: IncomingMessage) => Promise<OntologyAccess | null>) | undefined
  /**
   * What the MCP page is told about the credentials that reach this
   * project, on a server that hands them out (`docket serve`); null for a
   * request it does not know. Omitted: docket open's, which needs none.
   */
  credentials?: ((request: IncomingMessage) => Promise<UiMcpCredentials | null>) | undefined
}

/** A model's address without whatever credentials or query it carries: the Settings page shows only where it is. */
const bareUrl = (raw: string): string => {
  try {
    const url = new URL(raw)
    return `${url.protocol}//${url.host}${url.pathname === '/' ? '' : url.pathname}`
  } catch {
    return 'an address that is not a URL'
  }
}

/** `GET /api/settings`: `.docket.yaml` as the Settings page shows it, and the server's own choices over it. */
const settings = async (context: Context): Promise<UiSettings> => {
  const { config } = await loadConfig(context.cwd)
  const model = context.summarize === undefined ? config.summarize : context.summarize
  return {
    configFile: CONFIG_FILENAME,
    source: { root: config.source.root, include: [...config.source.include], exclude: [...config.source.exclude] },
    ontology: config.ontology.file,
    stateDir: config.state.dir,
    // Never an instance's own `config`: it can hold a password or a key.
    adapters: config.adapters.map((adapter) => ({ id: adapter.id, module: adapter.module, roles: [...adapter.roles], runtime: adapter.runtime ?? null })),
    query: {
      defaultAdapters: config.query.defaultAdapters ? [...config.query.defaultAdapters] : null,
      timeoutMs: config.query.timeoutMs,
      maxConcurrentAdapters: config.query.maxConcurrentAdapters,
      synthesis: config.query.synthesis
    },
    summarize:
      model === false
        ? null
        : {
            provider: model.provider,
            model: model.model ?? null,
            url: 'url' in model ? bareUrl(model.url) : null,
            timeoutMs: model.timeoutMs,
            from: context.summarize === undefined ? 'project' : 'server'
          },
    sync: context.readOnly ? 'server' : 'page'
  }
}

/** Reads only, for a caller the server lets change nothing. */
const READ_ONLY_ONTOLOGY: OntologyAccess = { propose: false, publish: false, writer: { actor: 'anonymous', label: 'anonymous' } }

/**
 * What the request may do to the ontology: a server's own answer; else, on
 * docket open, everything - a change only from its own page (`pageChange`),
 * as the person at this machine.
 */
const ontologyAccess = async (request: IncomingMessage, context: Context, change: boolean): Promise<OntologyAccess> => {
  if (context.ontology) return (await context.ontology(request)) ?? READ_ONLY_ONTOLOGY
  if (context.readOnly) return READ_ONLY_ONTOLOGY
  if (change) pageChange(request, context.port, context.token, context.allowOrigins)
  const { actor } = localWriter()
  const user = actor.replace(/^local:/, '')
  const people = (await readWorkspace(await loadConfig(context.cwd))).people
  return { propose: true, publish: true, write: true, decide: true, writer: { actor, label: `${user} via docket open`, principal: localPrincipal(people) } }
}

/** The pages' APIs that change the project as the caller may: the Schema page's (`ontology.ts`) and the Proposals page's (`proposals.ts`). */
const PAGE_APIS: Record<string, (cwd: string, request: OntologyRequest, access: OntologyAccess) => Promise<OntologyAnswer | null>> = {
  '/api/ontology': ontologyApi,
  '/api/proposals': proposalsApi,
  '/api/documents': documentsApi,
  '/api/activity': activityApi,
  '/api/records': recordsApi
}

const pageApiOf = (pathname: string): string | null => Object.keys(PAGE_APIS).find((base) => pathname === base || pathname.startsWith(`${base}/`)) ?? null

/** `/api/ontology/...`, `/api/proposals/...`, `/api/documents/...` and `/api/activity`. */
const pageRoute = async (request: IncomingMessage, response: ServerResponse, url: URL, context: Context, base: string): Promise<unknown> => {
  const method = request.method ?? 'GET'
  const change = method !== 'GET' && method !== 'HEAD'
  const access = await ontologyAccess(request, context, change)
  try {
    const answer = await (PAGE_APIS[base] as (typeof PAGE_APIS)[string])(
      context.cwd,
      { method, rest: url.pathname.slice(base.length), query: url.searchParams, body: () => readJson(request, response, { allowEmpty: true, limit: MAX_ONTOLOGY_BODY_BYTES }) },
      access
    )
    if (!answer) throw new HttpError(404, `No API at ${url.pathname}`)
    response.statusCode = answer.status
    return answer.body
  } catch (cause) {
    if (cause instanceof OntologyApiError) {
      const { allow, ...detail } = cause.detail
      if (typeof allow === 'string') response.setHeader('allow', allow)
      throw new HttpError(cause.status, cause.message, detail)
    }
    throw cause
  }
}

/**
 * `/api/chats/...`: the asker's saved chats (`chats.ts`), and a question asked
 * into one, answered as a stream of JSON lines as it is made. The asker is
 * the person at this machine on docket open, the signed-in token on docket
 * serve; a change comes only from the page, as every other change does.
 */
const chatsRoute = async (request: IncomingMessage, response: ServerResponse, url: URL, context: Context): Promise<unknown> => {
  const method = request.method ?? 'GET'
  const change = method !== 'GET' && method !== 'HEAD'
  const access = await ontologyAccess(request, context, change)
  if (access === READ_ONLY_ONTOLOGY) throw new HttpError(403, 'Chats are kept for a signed-in asker; sign in on this server\'s own page.')
  const asker = access.writer.actor
  const resolved = await loadConfig(context.cwd)
  const rest = url.pathname.slice('/api/chats'.length)

  if (rest === '' || rest === '/') {
    if (method !== 'GET' && method !== 'HEAD') {
      response.setHeader('allow', 'GET, HEAD')
      throw new HttpError(405, '/api/chats answers GET.')
    }
    return { chats: await listChats(resolved, asker) }
  }

  if (rest === '/ask') {
    if (method !== 'POST') {
      response.setHeader('allow', 'POST')
      throw new HttpError(405, '/api/chats/ask answers POST.')
    }
    if (context.summarize === false) throw new HttpError(403, 'Answers are not summarised here: this server has no model set up. Search still works.')
    const body = await readJson(request, response)
    if (!isObject(body) || typeof body.question !== 'string' || body.question.trim() === '') throw new HttpError(400, 'Ask something: { "question": "...", "chat"?: "<id>" }.')
    const question = body.question.trim().slice(0, 8000)
    const asked = typeof body.chat === 'string' && body.chat ? await readChat(resolved, asker, body.chat) : null
    if (typeof body.chat === 'string' && body.chat && !asked) throw new HttpError(404, `No chat ${body.chat}.`)
    const now = new Date()
    const record = asked ?? newChat(question, now)

    const controller = new AbortController()
    response.once('close', () => {
      if (!response.writableFinished) controller.abort()
    })
    response.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    const line = (event: unknown): void => {
      if (!response.destroyed) response.write(`${JSON.stringify(event)}\n`)
    }
    line({ type: 'chat', chat: record.id, title: record.title })
    let reply: Awaited<ReturnType<typeof chat>> | null = null
    let error: string | null = null
    try {
      reply = await chat(context.cwd, question, DEFAULT_ASK_LIMIT, context.summarize || undefined, {
        onAdapter: (outcome) => line({ type: 'adapter', ...outcome }),
        signal: controller.signal
      })
      line({ type: 'answer', reply })
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
      line({ type: 'problem', status: cause instanceof AskRequestError ? 400 : 500, problem: error })
    }
    try {
      await appendTurn(resolved, asker, record, { question, at: now.toISOString(), reply, error })
      line({ type: 'done', chat: record.id })
    } catch (cause) {
      line({ type: 'problem', status: 500, problem: `The chat could not be saved: ${cause instanceof Error ? cause.message : String(cause)}` })
    } finally {
      response.end()
    }
    return null
  }

  const id = decodeURIComponent(rest.slice(1))
  if (!isChatId(id)) throw new HttpError(404, `No chat ${id}.`)
  if (method === 'DELETE') {
    if (!(await deleteChat(resolved, asker, id))) throw new HttpError(404, `No chat ${id}.`)
    response.statusCode = 204
    return null
  }
  if (method !== 'GET' && method !== 'HEAD') {
    response.setHeader('allow', 'GET, HEAD, DELETE')
    throw new HttpError(405, `/api/chats/${id} answers GET and DELETE.`)
  }
  const found = await readChat(resolved, asker, id)
  if (!found) throw new HttpError(404, `No chat ${id}.`)
  return found
}

const api = async (request: IncomingMessage, response: ServerResponse, url: URL, context: Context): Promise<unknown> => {
  const { cwd, inFlight } = context
  const method = request.method ?? 'GET'
  const allow = (...methods: string[]): void => {
    if (!methods.includes(method)) {
      response.setHeader('allow', methods.join(', '))
      throw new HttpError(405, `${url.pathname} answers ${methods.join(' and ')}, not ${method}.`)
    }
  }

  const page = pageApiOf(url.pathname)
  if (page) return pageRoute(request, response, url, context, page)
  if (url.pathname === '/api/chats' || url.pathname.startsWith('/api/chats/')) return chatsRoute(request, response, url, context)

  const cancel = /^\/api\/ask\/([^/]+)$/.exec(url.pathname)
  if (cancel) {
    allow('DELETE')
    const id = decodeURIComponent(cancel[1] as string)
    const controller = inFlight.get(id)
    if (!controller) throw new HttpError(404, `No question with request id "${id}" is being answered.`)
    controller.abort()
    return { requestId: id, cancelled: true }
  }

  switch (url.pathname) {
    case '/api/graph':
      allow('GET', 'HEAD')
      return readGraph(cwd)
    case '/api/ask':
      allow('GET', 'HEAD', 'POST')
      // GET is the legacy search answer; POST asks the coordinator.
      if (method === 'POST') return coordinatedAsk(request, response, cwd, inFlight, context.summarize)
      return ask(cwd, question(url), askLimit(url.searchParams.get('limit')))
    case '/api/chat':
      allow('GET', 'HEAD')
      if (context.summarize === false) throw new HttpError(403, 'Answers are not summarised here: this server has no model set up. Search still works.')
      return chat(cwd, question(url), askLimit(url.searchParams.get('limit')), context.summarize)
    case '/api/adapters':
      allow('GET', 'HEAD')
      return adaptersStatus(cwd)
    case '/api/health': {
      allow('GET', 'HEAD')
      const health: UiHealth = { service: HEALTH_SERVICE, root: cwd, allowOrigins: [...context.allowOrigins], mcp: context.mcpPath ?? MCP_PATH }
      return health
    }
    case '/api/mcp': {
      allow('GET', 'HEAD')
      const mcp = context.mcpPath ?? MCP_PATH
      if (!context.credentials) return { mcp, auth: 'none', you: null, tokens: null, connections: null, signIn: false } satisfies UiMcp
      const credentials = await context.credentials(request)
      if (!credentials) throw new HttpError(403, 'Sign in to see the credentials that reach this docket.')
      return { mcp, auth: 'token', ...credentials } satisfies UiMcp
    }
    case '/api/settings':
      allow('GET', 'HEAD')
      return settings(context)
    case '/api/session': {
      allow('GET')
      if (context.readOnly) throw new HttpError(403, context.readOnly)
      localOnly(request, context.port, context.allowOrigins)
      const session: UiSession = { token: context.token }
      return session
    }
    case '/api/sync': {
      allow('GET', 'HEAD', 'POST')
      if (method !== 'POST') return context.sync.status()
      if (context.readOnly) throw new HttpError(403, context.readOnly)
      pageChange(request, context.port, context.token, context.allowOrigins)
      const adapters = syncBody(await readJson(request, response, { allowEmpty: true }))
      try {
        context.sync.start(adapters)
      } catch (cause) {
        if (cause instanceof SyncBusyError) throw new HttpError(409, cause.message)
        throw cause
      }
      response.statusCode = 202
      return context.sync.status()
    }
    case '/api/evidence': {
      allow('POST')
      let references
      try {
        references = readEvidenceBody(await readJson(request, response))
      } catch (cause) {
        if (cause instanceof EvidenceRequestError) throw new HttpError(400, cause.message)
        throw cause
      }
      const resolved: EvidenceResponse = { references: resolveReferences(await takeSnapshot(cwd), references) }
      return resolved
    }
    default:
      throw new HttpError(404, `No API at ${url.pathname}`)
  }
}

/** A file under `uiDir`, never outside it, or null. */
const staticFile = async (uiDir: string, pathname: string): Promise<string | null> => {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  const file = resolve(uiDir, `.${normalize(`/${decoded}`)}`)
  if (file !== uiDir && !file.startsWith(`${uiDir}${sep}`)) return null
  try {
    return (await stat(file)).isFile() ? file : null
  } catch {
    return null
  }
}

const serveFile = (response: ServerResponse, file: string, head: boolean): void => {
  // SvelteKit content-hashes everything under _app/immutable.
  const immutable = file.includes(`${sep}_app${sep}immutable${sep}`)
  response.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff'
  })
  if (head) response.end()
  else createReadStream(file).pipe(response)
}

/** The methods and request headers another allowed page may use. */
const CORS_METHODS = 'GET, HEAD, POST, PUT, DELETE'
const CORS_HEADERS = `content-type, ${SESSION_HEADER}`

/**
 * Lets a page `--allow-origin` named read the API's answers, and answers its
 * preflight; a preflight from any other page is refused. True when the
 * request was a preflight, answered here. Other cross-origin requests go on
 * without these headers, so the browser keeps their answers from the page.
 */
const crossOrigin = (request: IncomingMessage, response: ServerResponse, allowOrigins: ReadonlySet<string>): boolean => {
  if (allowOrigins.size > 0) response.setHeader('vary', 'Origin')
  const origin = request.headers.origin
  const allowed = origin !== undefined && allowOrigins.has(origin)
  if (allowed) {
    response.setHeader('access-control-allow-origin', origin)
    response.setHeader('access-control-expose-headers', 'x-request-id')
  }
  if (request.method !== 'OPTIONS') return false
  if (!allowed) {
    sendJson(response, 403, { error: 'Only docket open\'s own page, and the pages it was started with --allow-origin for, can use this API.' })
    return true
  }
  response.writeHead(204, {
    'access-control-allow-methods': CORS_METHODS,
    'access-control-allow-headers': CORS_HEADERS,
    'access-control-max-age': '600'
  })
  response.end()
  return true
}

/**
 * `POST /mcp`: one JSON-RPC message to docket's MCP server, answered as JSON
 * (Streamable HTTP without sessions or a stream of its own). It is for
 * programs on this machine only, such as Wheelhouse's MCP client, which sends
 * no browser headers. A browser page, even one `--allow-origin` named, cannot
 * reach it: it cannot send JSON without a preflight, and /mcp answers none.
 */
const mcp = async (request: IncomingMessage, response: ServerResponse, context: Context): Promise<void> => {
  const reply = (status: number, body: unknown): void => sendJson(response, status, body)
  if (request.method !== 'POST') {
    response.writeHead(405, { allow: 'POST', 'content-type': MIME['.json'] as string })
    response.end(JSON.stringify({ error: `${MCP_PATH} answers POST: one JSON-RPC message (MCP Streamable HTTP).` }))
    return
  }
  try {
    localOnly(request, context.port, context.allowOrigins)
  } catch (cause) {
    reply(cause instanceof HttpError ? cause.status : 403, { error: cause instanceof Error ? cause.message : String(cause) })
    return
  }
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) {
    reply(415, { error: `Send ${MCP_PATH} a JSON-RPC message as application/json.` })
    return
  }
  let message: unknown
  try {
    message = await readJson(request, response)
  } catch (cause) {
    if (cause instanceof HttpError && cause.status === 413) {
      reply(413, { error: cause.message })
      return
    }
    reply(400, { jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'The request body is not JSON.' } })
    return
  }
  if (Array.isArray(message)) {
    reply(400, { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'Send one JSON-RPC message, not a batch.' } })
    return
  }
  const answer = await (context.mcp as McpServer).handle(message)
  if (answer === null) {
    response.writeHead(202)
    response.end()
    return
  }
  reply(200, answer)
}

const handle = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: Context
): Promise<void> => {
  const url = new URL(request.url ?? '/', 'http://localhost')
  if (url.pathname === MCP_PATH && !options.readOnly) {
    await mcp(request, response, options)
    return
  }
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    if (crossOrigin(request, response, options.allowOrigins)) return
    try {
      const body = await api(request, response, url, options)
      // A streamed answer wrote its own response.
      if (response.destroyed || response.headersSent) return
      if (response.statusCode === 204) {
        response.writeHead(204, { 'cache-control': 'no-store' })
        response.end()
      } else sendJson(response, response.statusCode === 201 || response.statusCode === 202 || response.statusCode >= 400 ? response.statusCode : 200, body)
    } catch (cause) {
      const status = cause instanceof HttpError ? cause.status : 500
      if (!response.headersSent && !response.destroyed) {
        sendJson(response, status, { ...(cause instanceof HttpError ? cause.detail : {}), error: cause instanceof Error ? cause.message : String(cause) })
      }
    }
    return
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' })
    response.end()
    return
  }

  const head = request.method === 'HEAD'
  if (!options.ui) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    response.end(head ? undefined : 'Not found: docket open runs without its UI (--no-ui); the API is at /api and MCP at /mcp.')
    return
  }
  const file = await staticFile(options.uiDir, url.pathname)
  if (file) {
    serveFile(response, file, head)
    return
  }
  // A single-page app: any other route is the app's, unless it names an asset.
  // Entity ids hold dots, so "has an extension" would wrongly 404 them.
  const asset = url.pathname.startsWith('/_app/') || extname(url.pathname) in MIME
  const index = asset ? null : await staticFile(options.uiDir, '/index.html')
  if (index) {
    serveFile(response, index, head)
    return
  }
  response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
  response.end('Not found')
}

const listen = (server: Server, port: number, host: string): Promise<void> =>
  new Promise((done, fail) => {
    const onError = (cause: Error): void => {
      server.off('listening', onListening)
      fail(cause)
    }
    const onListening = (): void => {
      server.off('error', onError)
      done()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })

/**
 * Serves the built UI and a JSON API over the repository: the graph from the
 * canonical files; questions put to the adapters through the shared
 * coordinator (`POST /api/ask`), optionally summarized by a model; adapter
 * status (`GET /api/adapters`); canonical references resolved for the
 * evidence inspector (`POST /api/evidence`); the legacy `GET /api/ask`
 * and `GET /api/chat`, translated from the coordinator's answers; and
 * `docket sync` (`POST /api/sync`, its progress at `GET /api/sync`). Every
 * request re-reads the files, so a refresh shows edits made since. Nothing it
 * does changes the files; summaries are kept in the docket's disposable
 * `.cache/`. Starting a sync is the one request it accepts only from this
 * machine's own page: from 127.0.0.1, its origin, carrying the token
 * `GET /api/session` hands that page. `allowOrigins` names other pages on this
 * machine that are as good as its own - Wheelhouse's, which draws this UI in
 * its own page: they may read every answer (CORS) and, with the token, sync.
 * `GET /api/health` says which docket this is and which pages it allows;
 * `GET /api/mcp`, for the MCP page, where an agent connects and with what;
 * `GET /api/settings`, for the Settings page, `.docket.yaml` as it runs.
 * `POST /mcp` is docket's MCP server (docs/mcp.md), for this machine only.
 */
export const startUiServer = async (options: UiServerOptions): Promise<UiServer> => {
  const origins = (options.allowOrigins ?? []).map((raw) => {
    const checked = allowedOrigin(raw)
    if (!checked.ok) throw new Error(`Cannot allow ${checked.reason}.`)
    return checked.origin
  })
  const context: Context = {
    cwd: options.cwd,
    allowOrigins: new Set(origins),
    uiDir: resolve(options.uiDir),
    ui: options.ui !== false,
    inFlight: new Map<string, AbortController>(),
    sync: new SyncRunner(options.cwd, options.runSync),
    token: randomUUID(),
    port: 0,
    mcp: null
  }
  const server = createServer((request, response) => {
    handle(request, response, context).catch((cause: unknown) => {
      if (!response.headersSent) {
        sendJson(response, 500, { error: cause instanceof Error ? cause.message : String(cause) })
      } else {
        response.destroy()
      }
    })
  })

  const host = options.host ?? DEFAULT_HOST
  if (options.port !== undefined) {
    await listen(server, options.port, host)
  } else {
    try {
      await listen(server, DEFAULT_PORT, host)
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw cause
      await listen(server, 0, host)
    }
  }

  const { port } = server.address() as AddressInfo
  context.port = port
  // A wildcard is reached through loopback; any other address through itself.
  const address = WILDCARD.has(host) ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host
  context.mcp = createMcpServer({ cwd: options.cwd, appFile: options.mcpAppFile, viewer: `http://${address}:${port}/` })
  return {
    url: `http://${address}:${port}/`,
    port,
    host,
    allowOrigins: [...context.allowOrigins],
    close: async () => {
      await new Promise<void>((done, fail) => {
        server.closeAllConnections()
        server.close((cause) => (cause ? fail(cause) : done()))
      })
      // A sync started here finishes and records what it did, rather than stopping half-written.
      await context.sync.settled()
    }
  }
}

export interface ReadViewsOptions {
  /** Directory to resolve `.docket.yaml` from on every request. */
  cwd: string
  /** The built web UI. Omitted: the one the build puts in `dist/ui`. */
  uiDir?: string | undefined
  /** Keeps the index in sync: `GET /api/sync` reports it. Omitted: one that is never started. */
  sync?: SyncRunner | undefined
  /** What the page is told when it asks to start a sync. */
  refusal?: string | undefined
  /** The model questions are summarised with: the server's own, or `false` for none. Omitted: as `.docket.yaml` says. */
  summarize?: SummarizeConfig | false | undefined
  /** What each request may do to the ontology, as the server decides it. Omitted: read it only. */
  ontology?: ((request: IncomingMessage) => Promise<OntologyAccess | null>) | undefined
  /** Where an agent connects to this project's MCP on the server, as `/api/health` reports it. Omitted: `/mcp`. */
  mcpPath?: string | undefined
  /** What the MCP page is told about the server's credentials, for each request; null refuses it. Omitted: that it takes credentials, listing none. */
  credentials?: ((request: IncomingMessage) => Promise<UiMcpCredentials | null>) | undefined
}

/**
 * docket open's page and its API's reads over a project, as one request
 * handler, for a server that listens itself and decides who may reach them
 * (`docket serve`): the graph, questions, adapter status, evidence and how
 * the index stands, and the Schema page's API, changing the ontology only as
 * `ontology` lets each request. It never starts a sync, hands out a session
 * or answers MCP: the server keeps the index in sync and serves MCP with its
 * own credentials.
 */
export const readViews = (options: ReadViewsOptions): ((request: IncomingMessage, response: ServerResponse) => Promise<void>) => {
  const context: Context = {
    cwd: options.cwd,
    readOnly: options.refusal ?? 'This server keeps its index in sync itself.',
    summarize: options.summarize,
    allowOrigins: new Set(),
    uiDir: resolve(options.uiDir ?? defaultUiDir()),
    ui: true,
    inFlight: new Map<string, AbortController>(),
    sync: options.sync ?? new SyncRunner(options.cwd),
    token: '',
    port: 0,
    mcp: null,
    mcpPath: options.mcpPath,
    ontology: options.ontology,
    credentials: options.credentials ?? (async () => ({ you: null, tokens: null, connections: null, signIn: false }))
  }
  return (request, response) => handle(request, response, context)
}

/** Where the build puts the UI: `dist/ui`, next to `dist/open`. */
export const defaultUiDir = (): string => join(import.meta.dirname, '..', 'ui')
