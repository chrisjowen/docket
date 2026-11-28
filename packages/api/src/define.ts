import { z } from 'zod'

import type { Operation } from './operations.js'
import { Capability, SLUG, type ApiErrorCode } from './schemas.js'

/** How to write an operation (`operations.ts` and the modules beside it): its defaults and shared inputs. */

/** How a call may authenticate: a browser session cookie, an API token, or an OAuth access token from a named connection. */
export type Credential = 'session' | 'token' | 'oauth'
export const CREDENTIALS: readonly Credential[] = ['session', 'token', 'oauth']
export const ANY: readonly Credential[] = CREDENTIALS
export const SESSION: readonly Credential[] = ['session']

export const AUTH_ERRORS = ['unauthenticated', 'invalid_token', 'rate_limited', 'server_error'] as const satisfies readonly ApiErrorCode[]
export const READ_ERRORS = [...AUTH_ERRORS, 'not_found'] as const
export const WRITE_ERRORS = [...READ_ERRORS, 'invalid_request', 'csrf', 'forbidden', 'read_only', 'conflict'] as const

export const acct = z.object({ acct: SLUG })
export const withAcct = <T extends z.ZodRawShape>(shape: T) => acct.extend(shape)
/** A docket's own operations: `/accounts/{acct}/dockets/{docket}/...`. */
export const docket = withAcct({ docket: SLUG })
export const withDocket = <T extends z.ZodRawShape>(shape: T) => docket.extend(shape)
export const name = z.string().trim().min(1).max(80)
export const caps = z.array(Capability).max(12)

type Definition = Omit<Operation, 'readOnly' | 'errors' | 'auth'> & { auth?: readonly Credential[]; errors?: readonly ApiErrorCode[] }

/** An operation: GETs are read-only and answer the read errors; anything else may also be refused or invalid. */
export function op<const D extends Definition>(definition: D): D & Pick<Operation, 'readOnly' | 'errors' | 'auth'> {
  const readOnly = definition.method === 'GET'
  return { auth: ANY, errors: readOnly ? READ_ERRORS : WRITE_ERRORS, readOnly, ...definition }
}
