// SPDX-License-Identifier: AGPL-3.0-only
import { countDocuments, listIngests, listSpaces, listWorkspaces, spaceBySlug, type Space } from '@docket/platform-canonical-store'
import { CAPABILITIES, GENERAL_SPACE_ID, seesSpace, spacePlace, summarise, type Capability } from '@docket/platform-tenancy'
import { error, type RequestEvent } from '@sveltejs/kit'

import { standingOf } from '$lib/docket'

import { orgAccess, readsDocket, seesDocket, type OrgAccess } from './request'
import { getRuntime } from './runtime'
import { inOrg } from './workspace'

/** A space as its pages show it. */
export const spaceView = (space: Space) => ({ id: space.id, slug: space.slug, name: space.name, description: space.description, general: space.general })

export interface SpaceAccess {
  access: OrgAccess
  space: Space
  /** What the member may do on the space: every grant that covers it (the account's and the space's own). */
  caps: ReadonlySet<Capability>
}

/** A space by its slug and what the member may do on it, or null when they may not see it (or there is none). */
export async function spaceOfSlug(access: OrgAccess, slug: string): Promise<SpaceAccess | null> {
  const space = await getRuntime().router.withTenant(access.org.id, (tx) => spaceBySlug(tx, slug))
  if (!space || !seesSpace(access.principal, space.id)) return null
  return { access, space, caps: access.capsAt(spacePlace(space.id)) }
}

/**
 * The space named in the URL path and what the member may do on it. A space
 * the org does not have answers 404, and so does one the member may not see
 * (a guest's, holding nothing in it), as for dockets (§5.5).
 */
export async function spaceAccess(event: RequestEvent, options: { api?: boolean } = {}): Promise<SpaceAccess> {
  const access = await orgAccess(event, options)
  const space = await getRuntime().router.withTenant(access.org.id, (tx) => spaceBySlug(tx, event.params.space ?? ''))
  if (!space || !seesSpace(access.principal, space.id)) error(404, 'Not found')
  return { access, space, caps: access.capsAt(spacePlace(space.id)) }
}

/** The capabilities a member holds on a space, one flag each, for a page. */
export const capFlags = (caps: ReadonlySet<Capability>) =>
  Object.fromEntries(CAPABILITIES.map((cap) => [cap, caps.has(cap)])) as Record<Capability, boolean>

/**
 * Where "New docket" without a space goes: General when the member may add a
 * docket there, otherwise the first space where they may. Null when nowhere.
 */
export async function spaceToCreateIn(access: OrgAccess): Promise<Space | null> {
  const spaces = await getRuntime().router.withTenant(access.org.id, listSpaces)
  const creates = (space: Space) => access.capsAt(spacePlace(space.id)).has('create')
  return spaces.find((space) => space.id === GENERAL_SPACE_ID && creates(space)) ?? spaces.find(creates) ?? null
}

/**
 * A space's Dockets (tenancy v2 §2; `spaces.overview`): every docket in it the member may see, with its documents
 * and when it last had a filing, and what the member may do on the space.
 */
export async function spaceOverview({ access, space, caps }: SpaceAccess) {
  const now = new Date()
  const inSpace = await inOrg(access, async (ctx) => {
    const rows = []
    for (const workspace of (await listWorkspaces(ctx.tx)).filter((each) => each.spaceId === space.id && seesDocket(access, each.id))) {
      const open = readsDocket(access, workspace.id)
      const last = open ? ((await listIngests(ctx, { workspaceId: workspace.id, limit: 1, detail: false }))[0]?.createdAt ?? null) : null
      rows.push({
        slug: workspace.slug,
        name: workspace.name,
        open,
        documents: open ? await countDocuments(ctx.tx, workspace.id) : null,
        standing: open ? standingOf(last, now) : null,
        updatedAt: open ? (last ?? workspace.createdAt).toISOString() : null,
      })
    }
    return rows
  })
  return {
    // Not `dockets`: the org layout's list, which the sidebar reads, keeps that name.
    inSpace,
    you: access.owner ? 'Owner' : summarise(caps).label,
  }
}
