/**
 * The scope and role vocabulary on its own: who may do what, with nothing
 * else of the core. It imports no package and no Node built-in, so a
 * browser bundle (a members page, a consent screen) can use the same
 * `ROLES` and `SCOPES` the server checks calls against.
 */
export { GRANTS_NOTHING, checkScope, effectiveScopes, unionScopes, type Refusal, type RefusalWording } from './effective.js'
export { ROLES, isRole, type Role } from './roles.js'
export { SCOPES, SCOPE_LABELS, impliedScopes, isScope, parseScopeString, roleScopes, type Scope } from './scopes.js'
