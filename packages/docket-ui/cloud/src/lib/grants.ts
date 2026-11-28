// SPDX-License-Identifier: AGPL-3.0-only
import { text, type PageAction } from './actions'
import { call } from './api'
import { adjustment, givenMessage } from './views'

/**
 * The access components' forms (`give`, `adjust`, `revoke`), wherever a page
 * draws them - Users, a space's access, a system account - as
 * `grants.create`, `grants.replace` and `grants.delete`, with the role's
 * capabilities ticked under it read as the grant's adjustments.
 */
export function grantFormActions(
  acct: () => string,
  roles: () => readonly { id: string; caps: readonly string[] }[],
  describe: (id: string) => { who: string; label: string; place: string } | null,
): Record<string, PageAction> {
  const roleOf = (data: FormData) => {
    const id = text(data, 'role')
    const role = roles().find((each) => each.id === id) ?? { caps: [] }
    return { id, ...adjustment(role, data.has('adjusted') ? data.getAll('cap').map(String) : null) }
  }
  return {
    give: async (data) => {
      const { id, add, remove } = roleOf(data)
      const grant = await call(fetch, 'grants.create', { params: { acct: acct() }, body: { who: text(data, 'who'), place: text(data, 'place') || 'account', role: id, add, remove } })
      return { flash: givenMessage(grant) }
    },
    adjust: async (data) => {
      const { id, add, remove } = roleOf(data)
      const grant = await call(fetch, 'grants.replace', { params: { acct: acct(), id: text(data, 'grant') }, body: { role: id, add, remove } })
      return { flash: givenMessage(grant) }
    },
    revoke: async (data) => {
      const id = text(data, 'grant')
      const was = describe(id)
      await call(fetch, 'grants.delete', { params: { acct: acct(), id } })
      return { flash: was ? `${was.who} no longer has ${was.label} on ${was.place}.` : 'Access removed.' }
    },
  }
}
