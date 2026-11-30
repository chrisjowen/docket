// SPDX-License-Identifier: AGPL-3.0-only
import { EVIDENCE_LOCATION_FIELDS, confidenceModel, type Diagnostic, type Ontology, type Writer } from '@docket/platform-canonical-store'
import { error, type RequestEvent } from '@sveltejs/kit'

import type { CaptureAttribute, CaptureVocabulary } from '../../../../../../packages/docket-ui/src/lib/capture/capture'

/**
 * The graph browser's capture forms (§14.2): new resource, add link, add
 * evidence. They make the same structured write the MCP tools make
 * (`records.write`, `records.link`, `records.evidence`), and the evidence form
 * is shaped by the chosen source's `requires` fields (`captureVocabulary`).
 */

const attributesOf = (definitions: Record<string, { type: string; enum?: (string | number)[]; description?: string }> | undefined): CaptureAttribute[] =>
  Object.entries(definitions ?? {}).map(([name, definition]) => ({
    name,
    type: definition.type,
    enum: definition.enum ?? null,
    description: definition.description ?? null,
  }))

export function captureVocabulary(ontology: Ontology | null): CaptureVocabulary {
  if (!ontology) return { types: [], relationships: [], sources: [], locationFields: [...EVIDENCE_LOCATION_FIELDS] }
  const model = confidenceModel(ontology)
  return {
    types: Object.entries(ontology.resourceTypes)
      .map(([name, type]) => ({ name, description: type.description ?? null, attributes: attributesOf(type.attributes) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    relationships: Object.entries(ontology.relationships)
      .map(([name, relationship]) => ({ name, description: relationship.description ?? null, from: relationship.from, to: relationship.to }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    sources: Object.entries(model.sources).map(([name, source]) => ({
      name,
      description: source.description ?? null,
      requires: Object.entries(source.locator ?? {}).filter(([, locator]) => locator.required).map(([name]) => name),
      requiresAny: [...(source.requiresAny ?? [])],
    })),
    locationFields: [...EVIDENCE_LOCATION_FIELDS],
  }
}

/** The signed-in member as a writer: evidence names them by their GitHub login, through the web, acting for themselves. */
export function webWriter(event: RequestEvent, workspaceId: string): Writer {
  const user = event.locals.user
  if (!user) error(401, 'Sign in first.')
  return { workspaceId, actor: `user:${user.id}`, label: `${user.login} (web)`, channel: 'ui', requestId: event.locals.requestId, principal: user.login }
}

/** Diagnostics as a form shows them. */
export const shown = (diagnostics: readonly Diagnostic[]) => diagnostics.map(({ severity, code, message }) => ({ severity, code, message }))
