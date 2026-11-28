// SPDX-License-Identifier: AGPL-3.0-only
import { CHANNEL_IDS } from '@docket/api'

import { call, refused } from '$lib/api'

import type { PageLoad } from './$types'

type Channel = (typeof CHANNEL_IDS)[number]
const channelOf = (value: string | null): Channel | null => (value !== null && (CHANNEL_IDS as readonly string[]).includes(value) ? (value as Channel) : null)

/**
 * The activity log (`activity.list`): every change to the docket's knowledge, with who made it, through which
 * channel, the evidence it added and what the validator said, filtered by channel and actor.
 */
export const load: PageLoad = async ({ fetch, params, url }) => {
  const channel = channelOf(url.searchParams.get('channel'))
  const actor = url.searchParams.get('actor')?.slice(0, 300) || null
  try {
    const activity = await call(fetch, 'activity.list', {
      params: { acct: params.acct, docket: params.docket },
      query: { channel: channel ?? undefined, actor: actor ?? undefined },
    })
    return {
      filters: { channel, actor },
      channels: activity.channels,
      actors: activity.actors,
      events: activity.events.map((entry) => ({
        id: entry.id,
        at: entry.at,
        channel: entry.channel as Channel,
        action: entry.action,
        actor: entry.actor,
        actorLabel: entry.actor_label,
        outcome: entry.outcome,
        documents: entry.documents.map((document) => ({
          documentId: document.document_id ?? undefined,
          path: document.path,
          resourceId: document.resource_id ?? '',
          revision: document.revision ?? undefined,
          change: document.change,
        })),
        evidenceCount: entry.evidence_count,
        resourceId: entry.resource_id,
        evidence: entry.evidence as { on: string; entries: Record<string, unknown>[] }[],
        diagnostics: entry.diagnostics,
        reason: entry.reason,
        ontology: entry.ontology as { number?: number; draftId?: string; classification?: string } | null,
        detailError: entry.detail_error,
        requestId: entry.request_id,
      })),
    }
  } catch (cause) {
    refused(cause, url)
  }
}
