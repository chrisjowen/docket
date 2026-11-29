// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'
import {
  ConnectionError,
  ConsentError,
  approveConsent,
  connectionName,
  createConnection,
  denyConsent,
  describeConsent,
  interactionCookieValid,
  newGrantId,
  parseMcpResourceUrl,
  personalMcpUrl,
  type ConsentRequest,
} from '@docket/platform-auth'
import { listSpaces, listWorkspaces, workspaceBySlug } from '@docket/platform-canonical-store'
import { ACCOUNT, PERSONAL_DOCKET, accessOf, capsAt, docketPlace, membershipBySlug, summarise, type Capability } from '@docket/platform-tenancy'

import { PersonalAccountError, ensurePersonalAccount, findPersonalAccount } from '../personal'
import { ApiFailure } from './caller'
import { auditFields, runtime, type ApiCall, type Handler } from './context'

/**
 * The consent screen of the MCP OAuth flow (§8.2 step 4; tenancy v2 §3.4,
 * §4): who is asking, the host the code will be sent to, and the docket or
 * the account. Allowing it makes a named connection, which acts as the user:
 * they name it (prefilled from the client's name and where it signs in from),
 * choose the dockets it reaches - for a docket's address the one it asked
 * for and more of the account's; for the account's address (`/mcp/{org}`)
 * chosen ones - or every docket they reach, and whether it only reads. The
 * bare address (`/mcp`, quick start) is the signed-in person's personal
 * account's: its Me docket comes first, and allowing it makes the account
 * when they have none yet. The chosen dockets are stored on the connection. A member with no access to the
 * docket (or to any docket of the account) cannot let a client in. Only the
 * browser that started the request reaches it (its interaction cookie).
 */

type Target = {
  orgId: string
  orgSlug: string
  orgName: string
  /** The docket asked for; null when the client asked for the account's address. */
  workspace: { id: string; slug: string; name: string } | null
  /** What the user may do on the docket asked for, or on the whole account. */
  caps: ReadonlySet<Capability>
  owner: boolean
  /** The account's dockets the user reaches, the asked-for one first, then by space. */
  dockets: { id: string; slug: string; name: string; spaceId: string; space: string; readOnly: boolean }[]
}

/** Whether a consent is for the bare address (`/mcp`, quick start): the signed-in person's personal account. */
const isPersonal = (consent: ConsentRequest) => consent.resource !== null && consent.resource === personalMcpUrl(runtime().origin)

async function consentOf(call: ApiCall): Promise<{ consent: ConsentRequest; target: Target | null }> {
  const { oauth, oauthCookieKeys, origin, router } = runtime()
  const uid = call.params.uid ?? ''
  const gone = 'This sign-in request expired, or it was started in another browser. Start again from your MCP client.'
  if (!call.meta.cookies || !interactionCookieValid(call.meta.cookies, uid, oauthCookieKeys)) throw new ApiFailure('not_found', gone)
  const consent = await describeConsent(oauth.provider, uid)
  if (!consent) throw new ApiFailure('not_found', gone)
  const user = call.caller.user
  let named = consent.resource ? parseMcpResourceUrl(origin, consent.resource, { account: true }) : null
  if (isPersonal(consent)) {
    // The bare address: the person's own account, at its account address, once they have one.
    const personal = await findPersonalAccount(user.id)
    named = personal ? { orgSlug: personal.org.slug, workspaceSlug: null } : null
  }
  if (!named) return { consent, target: null }
  const membership = await router.withPlatform((tx) => membershipBySlug(tx, named.orgSlug, user.id))
  if (!membership) return { consent, target: null }
  const workspaceSlug = named.workspaceSlug
  const { workspace, all, spaces } = await router.withTenant(membership.org.id, async (tx) => ({
    workspace: workspaceSlug === null ? null : await workspaceBySlug(tx, workspaceSlug),
    all: await listWorkspaces(tx),
    spaces: await listSpaces(tx),
  }))
  if (workspaceSlug !== null && !workspace) return { consent, target: null }
  const access = await router.withPlatform((tx) => accessOf(tx, membership.org.id, user.id))
  if (!access) return { consent, target: null }
  const spaceOrder = new Map(spaces.map((space, index) => [space.id, { index, name: space.name }]))
  const reachable = all
    .flatMap((docket) => {
      const here = capsAt(access, docketPlace(docket.id))
      const space = spaceOrder.get(docket.spaceId)
      return here.has('read') ? [{ id: docket.id, slug: docket.slug, name: docket.name, spaceId: docket.spaceId, space: space?.name ?? '', order: space?.index ?? 0, readOnly: !here.has('write') }] : []
    })
    .sort((a, b) => a.order - b.order)
    .map(({ order: _order, ...docket }) => docket)
  const caps = workspace ? capsAt(access, docketPlace(workspace.id)) : capsAt(access, ACCOUNT)
  // A docket's address needs read on that docket; the account's, read on at least one of its dockets.
  if (workspace ? !caps.has('read') : reachable.length === 0) return { consent, target: null }
  return {
    consent,
    target: {
      orgId: membership.org.id,
      orgSlug: membership.org.slug,
      orgName: membership.org.name,
      workspace: workspace ? { id: workspace.id, slug: workspace.slug, name: workspace.name } : null,
      caps,
      owner: access.owner,
      // The docket asked for first; at the bare address, Me.
      dockets: [
        ...reachable.filter((docket) => docket.id === workspace?.id || (isPersonal(consent) && docket.slug === PERSONAL_DOCKET.slug)),
        ...reachable.filter((docket) => docket.id !== workspace?.id && !(isPersonal(consent) && docket.slug === PERSONAL_DOCKET.slug)),
      ],
    },
  }
}

/** Where the browser signs in from, as a connection's name says it: "Mac", "Windows", "Linux"... */
function deviceOf(userAgent: string | null): string | null {
  const agent = userAgent ?? ''
  if (/iPhone|iPad/.test(agent)) return 'iPhone'
  if (/Android/.test(agent)) return 'Android'
  if (/Mac OS X|Macintosh/.test(agent)) return 'Mac'
  if (/Windows/.test(agent)) return 'Windows'
  if (/CrOS/.test(agent)) return 'Chromebook'
  if (/Linux/.test(agent)) return 'Linux'
  return null
}

/** Records the consent's own event (`oauth.grant`, `oauth.deny`) in the account's log, in place of the call's. */
async function recordConsent(call: ApiCall, target: Target, action: string, auditTarget: string[], args?: unknown) {
  const { router } = runtime()
  await router.withTenant(target.orgId, (tx) =>
    audit(
      tx,
      auditFields(
        {
          ...call,
          action,
          audit: { orgId: target.orgId, ...(target.workspace ? { workspaceId: target.workspace.id } : {}), target: auditTarget, ...(args === undefined ? {} : { args }), written: false },
        },
        'ok',
      ),
    ),
  )
  call.audit.written = true
}

export const CONSENT_HANDLERS: Record<string, Handler> = {
  'oauth.consent.get': async (call) => {
    const { consent, target } = await consentOf(call)
    const device = deviceOf(call.meta.userAgent)
    return {
      body: {
        client: {
          name: consent.clientName,
          id: consent.clientId,
          metadataDocument: consent.metadataDocument,
          metadataHost: consent.clientIdHost,
          redirectHost: consent.redirectHost,
          redirectUri: consent.redirectUri,
          localApp: consent.localApp,
          device: consent.device,
          preRegistered: consent.preRegistered,
        },
        resource: consent.resource,
        personal: isPersonal(consent),
        suggestedName: connectionName(device ? `${consent.clientName} — ${device}` : consent.clientName, consent.clientId),
        target: target && {
          orgName: target.orgName,
          orgSlug: target.orgSlug,
          account: target.workspace === null,
          workspaceName: target.workspace?.name ?? null,
          workspaceSlug: target.workspace?.slug ?? null,
          workspaceId: target.workspace?.id ?? null,
          role: target.owner ? 'Owner' : summarise(target.caps).label,
          readOnlyHere: target.workspace ? !target.caps.has('write') : target.dockets.every((docket) => docket.readOnly),
          dockets: target.dockets,
        },
      },
    }
  },

  'oauth.consent.approve': async (call) => {
    const { oauth, router } = runtime()
    const user = call.caller.user
    let { consent, target } = await consentOf(call)
    let madeNow = false
    // The bare address for someone with no personal account yet: allowing it makes theirs, with Me, then connects to it.
    if (!target && isPersonal(consent) && call.caller.session) {
      madeNow = true
      try {
        await ensurePersonalAccount(call.caller.session, call.meta)
      } catch (cause) {
        if (cause instanceof PersonalAccountError) throw new ApiFailure(cause.code === 'forbidden' ? 'forbidden' : 'conflict', cause.message)
        throw cause
      }
      ;({ consent, target } = await consentOf(call))
    }
    if (!target && isPersonal(consent)) {
      throw new ApiFailure('conflict', 'Your personal Docket has no docket to connect to yet, so you cannot allow access to it.')
    }
    if (!target || !consent.resource) throw new ApiFailure('forbidden', 'You do not have access to that docket, so you cannot allow access to it.')
    const name = connectionName(String(call.body.name ?? ''), consent.clientName)
    const readOnly = call.body.read_only === true
    const reachable = new Set(target.dockets.map((docket) => docket.id))
    // The docket it asked for is always among them; others only of those the user reaches now. At the account's
    // address the user chooses them all, and must choose at least one.
    const asked = target.workspace ? [target.workspace.id] : []
    // An account made by this very answer had no dockets to choose from on the screen: its Me is what it reaches.
    const me = madeNow ? target.dockets.find((docket) => docket.slug === PERSONAL_DOCKET.slug) : undefined
    const given = (call.body.dockets as string[] | undefined) ?? []
    const chosen = given.length === 0 && me ? [me.id] : given
    const dockets = call.body.reach === 'all' ? null : [...asked, ...chosen.filter((id) => !asked.includes(id) && reachable.has(id))]
    // Chosen before the grant exists, so the connection it names can be written first: a grant is only ever live
    // (reachable by a lookup) once its narrowing connection row already is, with no crash window in between.
    const grantId = newGrantId()
    try {
      await router.withPlatform((tx) => createConnection(tx, { grantId, orgId: target.orgId, userId: user.id, clientId: consent.clientId, name, readOnly, dockets }))
    } catch (cause) {
      if (cause instanceof ConnectionError) throw new ApiFailure('invalid_request', cause.message)
      throw cause
    }
    let approved: { continueTo: string }
    try {
      approved = await approveConsent(oauth.provider, consent.uid, { accountId: user.id, resource: consent.resource, grantId })
    } catch (cause) {
      // The connection never gets used: nothing is live for it without a grant.
      await router.withPlatform((tx) => tx.query('DELETE FROM platform.oauth_connections WHERE grant_id = $1', [grantId]))
      if (cause instanceof ConsentError) throw new ApiFailure('invalid_request', cause.message)
      throw cause
    }
    await recordConsent(call, target, 'oauth.grant', [consent.clientId, `conn:${grantId}`], { name, readOnly, dockets, resource: consent.resource })
    // The screen sends the browser on: back to the client, through the authorization server.
    return { body: { continue_to: approved.continueTo } }
  },

  'oauth.consent.deny': async (call) => {
    const { consent, target } = await consentOf(call)
    const continueTo = await denyConsent(runtime().oauth.provider, consent.uid)
    if (target) await recordConsent(call, target, 'oauth.deny', [consent.clientId])
    return { body: { continue_to: continueTo } }
  },
}
