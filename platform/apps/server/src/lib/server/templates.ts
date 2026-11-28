// SPDX-License-Identifier: AGPL-3.0-only
import { listWorkspaces } from '@docket/platform-canonical-store'
import { MAX_ORG_TEMPLATES, builtInCatalogue, headOf, listOrgTemplates, orgCatalogueEntry } from '@docket/platform-ontology-service'

import { authorise, readsDocket, type OrgAccess } from './request'
import { actorNames, inOrg } from './workspace'

/**
 * The org's ontology templates (`templates.overview`): owners and admins save a docket's published ontology (never
 * its documents) as one, rename it, update it from a docket and delete it. New docket offers them beside the
 * built-in templates, which are listed here read-only.
 */
export async function templatesOverview(access: OrgAccess) {
  authorise(access, 'settings')
  const read = await inOrg(access, async (ctx) => {
    const workspaces = (await listWorkspaces(ctx.tx)).filter((workspace) => readsDocket(access, workspace.id))
    const heads = await Promise.all(workspaces.map(async (workspace) => ({ workspace, head: await headOf(ctx.tx, workspace.id) })))
    return { templates: await listOrgTemplates(ctx.tx), dockets: heads.filter((each) => each.head).map((each) => each.workspace) }
  })
  const name = await actorNames(access)
  const docketName = new Map(read.dockets.map((workspace) => [workspace.id, workspace.name]))
  return {
    templates: read.templates.map((template) => ({
      ...orgCatalogueEntry(template),
      templateId: template.id,
      from: template.fromWorkspaceId ? (docketName.get(template.fromWorkspaceId) ?? 'a deleted docket') : null,
      fromId: template.fromWorkspaceId,
      updatedBy: name(template.updatedBy),
      updatedAt: template.updatedAt.toISOString(),
    })),
    builtIn: builtInCatalogue(),
    dockets: read.dockets.map((workspace) => ({ id: workspace.id, name: workspace.name, slug: workspace.slug })),
    max: MAX_ORG_TEMPLATES,
  }
}
