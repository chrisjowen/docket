// SPDX-License-Identifier: AGPL-3.0-only
import { audit } from '@docket/platform-audit'
import { answerInvite, answerInviteByLink, inviteByLink, inviteLinkAdmits, openInvitesFor, type Place, type Tx } from '@docket/platform-tenancy'

import { placeLabel, placeNames, type PlaceNames } from '../grants'
import { inviteGives } from '../invites'
import type { SignedIn } from '../request'
import { getRuntime } from '../runtime'
import type { PublicHandler } from './auth'
import { ApiFailure } from './caller'
import { auditFields, refuse, type ApiCall, type Handler } from './context'

/**
 * Joining an account (tenancy v2 §6): the invites waiting for you (your home
 * page), and an invite's own link - read by anyone holding it, answered by
 * whoever it admits. Each answer is recorded in the account's own log
 * (`members.invite.accept`, `members.invite.decline`), as the pages did.
 */

const PLACE_LABEL = { account: '', space: ' on one space', docket: ' on one docket' } as const

/** Where someone lands once they join: the docket, the space, or the account they were invited to. */
function landing(slug: string, place: Place, names: PlaceNames): string {
  if (place.kind === 'docket') {
    const docket = names.dockets.get(place.id)
    if (docket) return `/a/${slug}/d/${docket.slug}/overview`
  }
  if (place.kind === 'space') {
    const space = names.spaces.get(place.id)
    if (space) return `/a/${slug}/s/${space.slug}`
  }
  return `/a/${slug}`
}

/** The person answering: their own browser session, with the addresses an invite by email may be for. */
function person(call: ApiCall): SignedIn {
  const session = call.caller.session
  if (!session) refuse('Only your own browser session can do this, never a token.')
  return session
}

/** Answers an invite as `user`, recording it in the account's log; the account it is for, and where they land. */
type Answered = { id: string; orgId: string; orgSlug: string; orgName: string; place: Place }

async function answered(call: ApiCall, accept: boolean, answer: (tx: Tx) => Promise<Answered>, args?: { via: 'link' }) {
  const user = person(call)
  const { router } = getRuntime()
  const invite = await router.withPlatform(async (tx) => {
    const done = await answer(tx)
    // The membership is a platform row; the event belongs in the account's own log.
    await router.enterTenant(tx, done.orgId)
    const target = [`user:${user.id}`, `invite:${done.id}`]
    await audit(tx, auditFields({ ...call, action: accept ? 'members.invite.accept' : 'members.invite.decline', audit: { ...call.audit, orgId: done.orgId, target, ...(args === undefined ? {} : { args }) } }, 'ok'))
    return done
  })
  call.audit.written = true
  if (!accept) return { body: { account_name: invite.orgName } }
  // From an invite's link, the place it was for; from the home page's list, the account, as those pages did.
  const at = args?.via === 'link' ? landing(invite.orgSlug, invite.place, await placeNames(invite.orgId)) : `/a/${invite.orgSlug}`
  return { body: { account: invite.orgSlug, landing: at } }
}

export const JOINING_HANDLERS: Record<string, Handler> = {
  'me.invites.list': async (call) => {
    const user = person(call)
    const invites = await getRuntime().router.withPlatform((tx) => openInvitesFor(tx, user))
    return {
      body: {
        invites: invites.map((invite) => ({
          id: invite.id,
          account: { name: invite.orgName, slug: invite.orgSlug },
          // What they get: a role on the account, one space or one docket (they see which once they are in).
          role: invite.owner ? 'Owner' : `${invite.roleName}${PLACE_LABEL[invite.place.kind]}${invite.guest ? ', as a guest' : ''}`,
          invited_by: invite.invitedByLogin,
          expires_at: invite.expiresAt.toISOString(),
        })),
      },
    }
  },
  'me.invites.accept': (call) => answered(call, true, (tx) => answerInvite(tx, { inviteId: call.params.id ?? '', user: person(call), accept: true })),
  'me.invites.decline': (call) => answered(call, false, (tx) => answerInvite(tx, { inviteId: call.params.id ?? '', user: person(call), accept: false })),
  'invite-links.accept': (call) => answered(call, true, (tx) => answerInviteByLink(tx, { secret: call.params.link ?? '', user: person(call), accept: true }), { via: 'link' }),
  'invite-links.decline': (call) => answered(call, false, (tx) => answerInviteByLink(tx, { secret: call.params.link ?? '', user: person(call), accept: false }), { via: 'link' }),
}

/** An invite's link, read by anyone holding it: `mine` for the signed-in person it admits. */
export const JOINING_PUBLIC_HANDLERS: Record<string, PublicHandler> = {
  'invite-links.get': async ({ event, params }) => {
    const invite = await getRuntime().router.withPlatform((tx) => inviteByLink(tx, params.link ?? ''))
    if (!invite) throw new ApiFailure('not_found', 'This invite link is not one we know: it may have been mistyped, or sent again with a new one.')
    const user = event.locals.user
    const names = await placeNames(invite.orgId)
    return {
      body: {
        signed_in: user !== null,
        invite: {
          account_name: invite.orgName,
          gives: inviteGives(invite, placeLabel(invite.place, names, invite.orgName)),
          invited_by: invite.invitedByLogin,
          to: invite.githubLogin ? `@${invite.githubLogin}` : invite.email,
          expires_at: invite.expiresAt.toISOString(),
          state: invite.state,
          // Whether the signed-in person may answer it: anyone holding an invite by email, only its login an invite to one.
          mine: user !== null && inviteLinkAdmits(invite, user.login),
        },
      },
    }
  },
}
