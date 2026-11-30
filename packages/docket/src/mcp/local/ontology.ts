import { randomUUID } from 'node:crypto'

import { hashContent } from '../../source/hashing.js'
import { checkDraft, evaluateDraft, needsAcceptance, parseDraft, type Disposed, type DraftCheck, type StoredDocument } from '../../workspace/ontology/check.js'
import { OntologyBreakingChange, OntologyNarrowingChange, StaleDraft } from '../../workspace/ontology/errors.js'
import { proposedText, type Proposal } from '../../workspace/ontology/propose.js'
import { importYaml } from '../../workspace/ontology/yaml-io.js'
import type { Writer } from '../../workspace/write/inputs.js'
import { promoteProposals } from './write.js'
import type { DirectChange } from '../surface/arguments.js'
import type { PublishedVersion } from '../surface/answers.js'
import { absolute, draftPath, headOf, readHistory, snapshotOf, snapshotProposals, writeHistory, writeText, type LocalWorkspace } from './files.js'
import { readVersionText, writeDraft, writeVersionText } from './drafts.js'

/*
 * The ontology's lifecycle over a project's files, through the same change
 * check a server publishes through: a proposal is a draft file beside the
 * ontology, checked against every document; a publish rewrites the ontology
 * file - and, with a migration, the documents it names - and records the
 * version.
 */

/** A draft made from the text, or `OntologyInvalid` with its errors. */
function draftText(text: string): string {
  const { yaml } = importYaml(text)
  parseDraft(yaml)
  return yaml
}

/**
 * `docket_propose_ontology_change`: saves the proposal as a draft beside the
 * ontology and checks it against every document. It never publishes.
 */
export async function proposeOntologyChange(workspace: LocalWorkspace, writer: Writer, proposal: Proposal): Promise<{ draftId: string; path: string; check: DraftCheck }> {
  const head = await headOf(workspace)
  const yaml = draftText(proposedText(head?.text ?? null, proposal))
  const check = checkDraft(snapshotOf(workspace, head, await snapshotProposals(workspace)), [], yaml)
  const draftId = randomUUID()
  const path = draftPath(workspace, draftId)
  const message = proposal.message?.trim() || `Proposed by ${writer.label}`
  await writeDraft(workspace, { id: draftId, parentNumber: check.head, author: writer.label, source: 'mcp', message, yaml, classification: check.classification })
  return { draftId, path, check }
}

/**
 * `docket_publish_ontology_change`: publishes a proposal as the next version
 * through the same check as a server's publish - the head must still be
 * `expectedHead`, every document is re-validated, every resource a breaking
 * change leaves unknown after the migration needs a disposition, and a change
 * that gives resources new diagnostics needs `acceptNarrowing` - then writes
 * the migration's rewrites, the ontology file and the version's record.
 */
export async function publishOntologyChange(
  workspace: LocalWorkspace,
  writer: Writer,
  change: DirectChange,
  options: { now?: () => Date; source?: string | undefined } = {}
): Promise<PublishedVersion> {
  const now = (options.now ?? (() => new Date()))()
  const head = await headOf(workspace)
  const current = head?.version ?? 0
  if (change.expectedHead !== undefined && change.expectedHead !== current) throw new StaleDraft(change.expectedHead, current)

  const yaml = draftText(proposedText(head?.text ?? null, change))
  const { ontology } = parseDraft(yaml)
  const migration = change.migration ?? []
  const version = current + 1
  const stored: StoredDocument[] = migration.length
    ? workspace.documents.flatMap((entry) => (entry.raw === undefined ? [] : [{ path: entry.path, origin: 'local' as const, raw: entry.raw }]))
    : []
  const { check, rewrites, unresolved } = evaluateDraft(snapshotOf(workspace, head, await snapshotProposals(workspace)), stored, ontology, {
    migration,
    version,
    login: writer.label
  })
  const disposed: Disposed[] = []
  for (const resource of unresolved) {
    const disposition = change.dispositions?.[resource.resourceId]
    if (disposition !== 'accept-data-loss' && !(disposition === 'update-in-repo' && resource.updatable)) throw new OntologyBreakingChange(check)
    disposed.push({ ...resource, disposition })
  }
  if (needsAcceptance(check.classification) && !change.acceptNarrowing) throw new OntologyNarrowingChange(check)

  for (const rewrite of rewrites) await writeText(absolute(workspace.resolved, rewrite.path), rewrite.raw)
  // The texts first, so a version the history names always has its text kept: the
  // head being replaced too, when it is the file as it was and nothing kept it yet.
  if (head && current > 0 && (await readVersionText(workspace, current)) === null) await writeVersionText(workspace, current, head.text)
  await writeVersionText(workspace, version, yaml)
  await writeText(workspace.resolved.ontologyPath, yaml)
  // A published policy can carry a pending supersede proposal over its bar: record it accepted.
  await promoteProposals({ ...workspace, ontology: { ...(workspace.ontology ?? { revision: '', changedAt: now }), text: yaml, ontology } }, { now: () => now })
  const dispositions = disposed.map(({ resourceId, disposition }) => ({ resourceId, disposition }))
  await writeHistory(workspace, [
    ...(await readHistory(workspace)),
    {
      version,
      revision: hashContent(yaml),
      publishedAt: now.toISOString(),
      publishedBy: writer.label,
      message: change.message?.trim() || `Published by ${writer.label}`,
      classification: check.classification,
      ...(options.source ? { source: options.source } : {}),
      ...(migration.length ? { migration } : {}),
      ...(dispositions.length ? { dispositions } : {})
    }
  ])
  return {
    version,
    previous: current,
    classification: check.classification,
    rewritten: rewrites.map(({ resourceId, path }) => ({ resourceId, path })),
    migration,
    dispositions
  }
}
