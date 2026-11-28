// SPDX-License-Identifier: AGPL-3.0-only
import { countMemberWorkspaces, listWorkspaces } from '@docket/platform-canonical-store'
import {
  MAX_DESCRIPTION,
  TEMPLATES,
  builtInCatalogue,
  contentsOf,
  createDocketDraft,
  listDocketDrafts,
  listOrgTemplates,
  newDocketProblem,
  orgCatalogueEntry,
  orgTemplateKey,
  type StartingPoint,
} from '@docket/platform-ontology-service'
import { spacePlace, type Tx } from '@docket/platform-tenancy'

import { placeNames } from './grants'
import { accessChoices, initialAccessFrom } from './new-docket'
import { draftOntology } from './ontology-draft'
import { placeAccess } from './place-access'
import { readsDocket, type OrgAccess } from './request'
import { getRuntime } from './runtime'
import type { SpaceAccess } from './spaces'
import { docketLimitOf, inOrg } from './workspace'

/**
 * New docket (tenancy v2 §2, §8), opened from a space's +: what the page offers (`dockets.new`), and the
 * "Describe your domain" start (`docket-drafts.create`), whose AI draft is reviewed before the docket is made.
 * Making a docket from a template, a copy or a file is `dockets.create`.
 */

export async function newDocketView({ access, space }: SpaceAccess, actor: string) {
  const { workspaces, members, templates, drafts } = await getRuntime().router.withTenant(access.org.id, async (tx) => ({
    workspaces: await listWorkspaces(tx),
    members: await countMemberWorkspaces(tx),
    templates: await listOrgTemplates(tx),
    drafts: await listDocketDrafts(tx, actor),
  }))
  const choices = await accessChoices(access, space.id)
  const limit = await docketLimitOf(access.org.id)
  // Who reaches every docket in the space already: shown to whoever may give more.
  const already = choices.gives ? (await placeAccess({ access, here: spacePlace(space.id), caps: access.capsAt(spacePlace(space.id)), names: await placeNames(access.org.id) })).reach : []
  return {
    catalogue: [...builtInCatalogue(), ...templates.map(orgCatalogueEntry)],
    copyable: workspaces.filter((workspace) => readsDocket(access, workspace.id)).map((workspace) => ({ id: workspace.id, slug: workspace.slug, name: workspace.name })),
    drafts: drafts
      .filter((draft) => draft.spaceId === space.id)
      .map((draft) => ({ id: draft.id, name: draft.name, slug: draft.slug, updatedAt: draft.updatedAt.toISOString() })),
    manageTemplates: access.can('settings'),
    maxDescription: MAX_DESCRIPTION,
    full: members >= limit,
    limit,
    initialAccess: {
      gives: choices.gives,
      people: choices.people.map(({ id, label }) => ({ id, label })),
      roles: choices.roles,
      already: already.map((row) => ({ id: row.id, name: row.name ?? row.login, kind: row.kind, summary: row.summary })),
    },
  }
}

/** Every template the model may start a draft from: the built-in ones and the org's own. */
async function startingPoints(access: OrgAccess): Promise<StartingPoint[]> {
  const own = await getRuntime().router.withTenant(access.org.id, (tx) => listOrgTemplates(tx))
  return [
    ...TEMPLATES.map((t) => ({ id: t.id, name: t.name, description: t.description, types: contentsOf(t.yaml).types, yaml: t.yaml })),
    ...own.map((t) => ({ id: orgTemplateKey(t.id), name: t.name, description: t.description, types: contentsOf(t.yaml).types, yaml: t.yaml })),
  ]
}

/** Why a described docket cannot be drafted, or its draft's id: the page's "describe" start, as the caller. */
export async function describeDocket(
  { access, space }: SpaceAccess,
  input: { name: string; slug: string; description: string; grants: { who: string; role: string }[]; actor: string; userId: string },
  /** Writes the draft's audit event, in the transaction that keeps it. */
  audited: (tx: Tx, draftId: string) => Promise<void>,
): Promise<{ problem: string } | { id: string }> {
  const form = new FormData()
  for (const grant of input.grants) {
    form.append('access_who', grant.who)
    form.append('access_role', grant.role)
  }
  const rows = await initialAccessFrom(form, access, space.id, await accessChoices(access, space.id))
  if (typeof rows === 'string') return { problem: rows }
  const { name, slug } = input
  const description = input.description.trim()
  if (!description) return { problem: 'Describe what the docket should keep track of.' }
  if (description.length > MAX_DESCRIPTION) return { problem: `Describe it in at most ${MAX_DESCRIPTION} characters.` }
  const limit = await docketLimitOf(access.org.id)
  const problem = await inOrg(access, async (ctx) =>
    (await countMemberWorkspaces(ctx.tx)) >= limit ? `This account holds at most ${limit} dockets.` : newDocketProblem(ctx.tx, { name, slug }),
  )
  if (problem) return { problem }
  // No transaction is held while the model writes.
  const drafted = await draftOntology({ query: getRuntime().query, orgId: access.org.id, actor: input.actor, userId: input.userId }, description, await startingPoints(access))
  if (!drafted.ok) return { problem: drafted.problem }
  const draft = await inOrg(access, async (ctx) => {
    const created = await createDocketDraft(ctx.tx, {
      name,
      slug,
      yaml: drafted.yaml,
      source: `ai:${drafted.template.id}`,
      message: `Drafted by AI from the ${drafted.template.name} template`,
      author: input.actor,
      spaceId: space.id,
      access: rows,
    })
    await audited(ctx.tx, created.id)
    return created
  })
  return { id: draft.id }
}
