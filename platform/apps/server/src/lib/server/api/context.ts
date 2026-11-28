// SPDX-License-Identifier: AGPL-3.0-only
import { audit, type Outcome } from '@docket/platform-audit'
import { actsFor, principalLabel } from '@docket/platform-auth'
import { workspaceBySlug, type StoreContext, type Workspace, type Writer } from '@docket/platform-canonical-store'
import { docketPlace, type Capability, type Tx } from '@docket/platform-tenancy'

import { namespaceAccess, seesDocket, type NamespaceAccess } from '../request'
import { getRuntime } from '../runtime'
import { accountCaller, ApiFailure, type AccountCaller, type Caller } from './caller'

/**
 * What every `/api/v1` handler works with (handlers.ts and the handlers beside
 * it): the call, the account it names, and the transactions that make a change
 * with its one audit event.
 */

export interface CallMeta {
  requestId: string
  ip: string | null
  userAgent: string | null
  startedAt: number
  /** The session's CSRF token, for `me.get`. */
  csrf: string | null
  /** The request's cookies, for the operations a browser's own cookies bind (an OAuth consent's interaction). */
  cookies?: { get(name: string): string | undefined }
}

export interface ApiCall {
  caller: Caller
  meta: CallMeta
  params: Record<string, string>
  query: Record<string, unknown>
  body: Record<string, unknown>
  /** What the call's audit event says: set as the handler finds out; `written` once it is in the log. */
  audit: { orgId: string | null; workspaceId?: string; target: string[]; args?: unknown; written: boolean }
  /** The action it is audited as: `api.<operation id>`, or `mcp.tools/call <tool>`. */
  action: string
}

export interface Answer {
  status?: number
  body: unknown
  /** A streamed answer (an operation with `stream`): sent as it comes, with the operation's content type. */
  stream?: ReadableStream<Uint8Array>
}

export type Handler = (call: ApiCall) => Promise<Answer>

export const runtime = () => getRuntime()

/** The account the call names, once: its audit event goes to that account's log. */
export async function account(call: ApiCall, slug = call.params.acct ?? ''): Promise<AccountCaller> {
  const found = await accountCaller(call.caller, slug)
  call.audit.orgId = found.org.id
  return found
}

export function auditFields(call: ApiCall, outcome: Outcome) {
  return {
    orgId: call.audit.orgId,
    ...(call.audit.workspaceId ? { workspaceId: call.audit.workspaceId } : {}),
    actor: call.caller.actor as `user:${string}`,
    ip: call.meta.ip,
    userAgent: call.meta.userAgent,
    action: call.action,
    target: call.audit.target,
    ...(call.audit.args !== undefined ? { args: call.audit.args } : {}),
    outcome,
    latencyMs: performance.now() - call.meta.startedAt,
    requestId: call.meta.requestId,
  }
}

/** Records the call's audit event on its own: a read, or a refusal after the change rolled back. */
export async function recordCall(call: ApiCall, outcome: Outcome): Promise<void> {
  if (call.audit.written) return
  const write = (tx: Tx) => audit(tx, auditFields(call, outcome))
  if (call.audit.orgId) await runtime().router.withTenant(call.audit.orgId, write)
  else await runtime().router.withPlatform(write)
  call.audit.written = true
}

/** A change to the platform's records, with its audit event in the account's log in the same transaction (§10). */
export async function inPlatform<T>(call: ApiCall, acct: AccountCaller, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const { router } = runtime()
  const value = await router.withPlatform(async (tx) => {
    const done = await fn(tx)
    await router.enterTenant(tx, acct.org.id)
    await audit(tx, auditFields(call, 'ok'))
    return done
  })
  call.audit.written = true
  return value
}

/**
 * A change to the platform's records and then to the account's own schema,
 * in one transaction with its audit event: the platform part runs first,
 * since the account's role cannot reach the platform's tables.
 */
export async function inPlatformThenTenant<P, T>(
  call: ApiCall,
  acct: AccountCaller,
  first: (tx: Tx) => Promise<P>,
  then: (ctx: StoreContext, before: P) => Promise<T>,
): Promise<T> {
  const { router, keyring } = runtime()
  const keys = await keyring.forOrg(acct.org.id)
  const value = await router.withPlatform(async (tx) => {
    const before = await first(tx)
    await router.enterTenant(tx, acct.org.id)
    const done = await then({ tx, keys }, before)
    await audit(tx, auditFields(call, 'ok'))
    return done
  })
  call.audit.written = true
  return value
}

/** A change to the account's own schema, with its audit event in the same transaction. */
export async function inTenant<T>(call: ApiCall, acct: AccountCaller, fn: (ctx: StoreContext) => Promise<T>): Promise<T> {
  const { router, keyring } = runtime()
  const keys = await keyring.forOrg(acct.org.id)
  const value = await router.withTenant(acct.org.id, async (tx) => {
    const done = await fn({ tx, keys })
    await audit(tx, auditFields(call, 'ok'))
    return done
  })
  call.audit.written = true
  return value
}

export const reading = <T>(acct: AccountCaller, fn: (tx: Tx) => Promise<T>) => runtime().router.withTenant(acct.org.id, fn)
export const platform = <T>(fn: (tx: Tx) => Promise<T>) => runtime().router.withPlatform(fn)

export function refuse(message = 'You do not have access to that.'): never {
  throw new ApiFailure('forbidden', message)
}

export const str = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** A docket a call works on: the caller in its account, their access on it, the docket, and the account's transaction. */
export interface DocketScope {
  acct: AccountCaller
  access: NamespaceAccess
  workspace: Workspace
  ctx: StoreContext
}

/**
 * Runs `fn` on the docket the call's path names (`{docket}`), in one transaction as its account with the
 * account's data keys, as far as the caller's access goes - the checks the docket's pages make: 404 for a
 * docket they cannot see (or none), 403 for one they see but may not read, or where they lack `cap`. A
 * `change` writes the call's audit event in the same transaction, once `fn` has made it; an `ApiFailure`
 * from `fn` rolls the change back and is recorded as refused.
 */
export async function inDocket<T>(
  call: ApiCall,
  fn: (scope: DocketScope) => Promise<T>,
  options: { cap?: Capability; change?: boolean; denied?: string } = {},
): Promise<T> {
  const acct = await account(call)
  const { keyring, router } = runtime()
  const keys = await keyring.forOrg(acct.org.id)
  const value = await router.withTenant(acct.org.id, async (tx) => {
    const workspace = await workspaceBySlug(tx, call.params.docket ?? '')
    if (!workspace || !seesDocket(acct, workspace.id)) throw new ApiFailure('not_found', 'Not found.')
    call.audit.workspaceId = workspace.id
    const caps = acct.capsAt(docketPlace(workspace.id))
    if (!caps.has('read')) throw new ApiFailure('forbidden', 'You have no access to this docket.')
    if (options.cap && !caps.has(options.cap)) throw new ApiFailure('forbidden', options.denied ?? 'You do not have access to that.')
    const done = await fn({ acct, access: namespaceAccess(acct, workspace), workspace, ctx: { tx, keys } })
    if (options.change) await audit(tx, auditFields(call, 'ok'))
    return done
  })
  if (options.change) call.audit.written = true
  return value
}

/**
 * Who a change to a docket's knowledge is recorded as: a browser session as the app's own forms record it (the
 * member, through the web); a token or connection as MCP names it (its owner, with which credential), through
 * the API (`cli`) or, for a connection, its client (`mcp`).
 */
export async function writerOf(call: ApiCall, workspaceId: string): Promise<Writer> {
  const { caller } = call
  const base = { workspaceId, actor: caller.actor, requestId: call.meta.requestId }
  const credential = caller.credential
  if (!credential) return { ...base, label: `${caller.user.login} (web)`, channel: 'ui', principal: caller.user.login }
  const { label, person } = await platform(async (tx) => ({ label: await principalLabel(tx, credential), person: await actsFor(tx, credential.userId) }))
  return { ...base, label, channel: credential.via === 'oauth' ? 'mcp' : 'cli', ...(person ? { principal: person } : {}) }
}
