// SPDX-License-Identifier: AGPL-3.0-only
import type { ResponseBody } from '@docket/api'

/**
 * A just-made (or just-renewed) invite, as the page that made it shows it -
 * once, with its link to pass on - in the words the server's pages use
 * (lib/server/invites.ts): `invites.create` and `invites.resend` answer with
 * the link and whether its email went.
 */

type Issued = ResponseBody<'invites.create'>

/** Who it is for: `@login`, or the address. */
export const inviteeOf = (invite: Pick<Issued, 'to'>) => (invite.to.includes('@') ? invite.to : `@${invite.to}`)

/** What the page shows: the flash, and the link panel. */
export function invitedOf(invite: Issued, placeName: string) {
  const to = inviteeOf(invite)
  const gives = invite.owner ? 'Owner' : `${invite.role.name} on ${placeName}${invite.guest ? ', as a guest' : ''}`
  const note = invite.emailed
    ? `We emailed the link to ${invite.emailed_to ?? `${to}'s address on file`}; you can also pass it on yourself.`
    : 'Pass the link on to them: it works once, for 7 days.'
  return { flash: `Invited ${to} as ${gives}. ${note}`, invited: { to, gives, link: invite.link, emailed: invite.emailed, emailedTo: invite.emailed_to, note } }
}
