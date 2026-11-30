import { randomUUID } from 'node:crypto';
import { parseMemoryFile } from '../../source/parser.js';
import { validateDocuments } from '../../ontology/validator.js';
import { DocumentError, checkDocument } from '../../workspace/documents.js';
import { dayOf } from '../../workspace/supersession.js';
import { appendedNotes, composeDocument, sameMeaning } from '../../workspace/write/document.js';
import { evidenceKey, evidenceProblems, hasErrors, refuse, stampAll, stampContext } from '../../workspace/write/evidence.js';
import { confidenceModel } from '../../evidence/confidence.js';
import { scoreProposal, wouldCarry } from '../../workspace/proposals.js';
import { WRITE_LIMITS } from '../../workspace/write/inputs.js';
import { absolute, declaring, describeResource, isAccepted, liveSupersessions, documentPathOf, freeDocumentPath, readSupersessions, removeFile, writeSupersessions, writeText } from './files.js';
/** Who evidence without a source is from, and who the people directory knows. */
const stampContextOf = (workspace) => stampContext(workspace.ontology?.ontology, workspace.people);
/** The document a write to `resource` changes: the one at its own path, else the first that declares it. */
const ownOf = (workspace, existing, resource) => existing.find((entry) => entry.path === documentPathOf(workspace, resource)) ?? existing[0] ?? null;
const tooMuchEvidence = (where) => refuse('too-much-evidence', `A write carries at most ${WRITE_LIMITS.evidencePerCall} evidence entries.`, where);
/** Validates and writes one change to a resource's document. A refusal or a dry run writes nothing. */
async function applyChange(workspace, input, options) {
    const { change, own } = input;
    const base = { created: input.existing.length === 0, changed: false, evidenceAdded: 0 };
    const refused = (diagnostics) => ({ ...base, diagnostics });
    const path = own?.path ?? (await freeDocumentPath(workspace, change));
    const where = { path: path ?? documentPathOf(workspace, change), id: change.id };
    if (hasErrors(input.early))
        return refused(input.early);
    if (path === null)
        return refused([refuse('invalid-path', `No free path for a document of ${change.id} beside ${where.path}.`, where)]);
    const ontology = workspace.ontology?.ontology;
    if (!ontology)
        return refused([refuse('no-ontology', 'This docket has no ontology to check the write against: `docket validate` says why.', where)]);
    const fallbackTitle = input.existing[0]?.document.title ?? change.id;
    const merged = composeDocument(own?.raw ?? null, change, fallbackTitle);
    if (!merged)
        return refused([refuse('unreadable-document', `The document at ${path} has frontmatter this write cannot update.`, where)]);
    // A write that says nothing new keeps the document's text as it is, rather than re-rendering its layout.
    if (own?.raw !== undefined && sameMeaning(own.raw, merged.raw, path))
        merged.raw = own.raw;
    let parsed;
    try {
        parsed = checkDocument(path, merged.raw);
    }
    catch (caught) {
        if (!(caught instanceof DocumentError))
            throw caught;
        const errors = caught.diagnostics.filter((d) => d.severity === 'error');
        return refused(errors.length ? errors : [refuse(caught.code === 'too-large' ? 'document-too-large' : 'invalid-document', caught.message, where)]);
    }
    const parseWarnings = parseMemoryFile(merged.raw, path).diagnostics;
    if (parsed.links.length > WRITE_LIMITS.linksPerResource) {
        return refused([refuse('too-many-links', `A resource holds at most ${WRITE_LIMITS.linksPerResource} links in one document.`, where)]);
    }
    const wanted = new Set(parsed.links.map((link) => link.target));
    wanted.delete(change.id);
    const targets = workspace.documents.flatMap((entry) => (entry.document && wanted.has(entry.document.id) ? [entry.document] : []));
    const validated = validateDocuments([parsed, ...targets], ontology).filter((d) => d.path === path);
    const diagnostics = [...input.early, ...parseWarnings, ...validated];
    if (hasErrors(diagnostics))
        return refused(diagnostics);
    if (options.dryRun)
        return { ...base, path, diagnostics, evidenceAdded: merged.added };
    const changed = own?.raw !== merged.raw;
    if (changed)
        await writeText(absolute(workspace.resolved, path), merged.raw);
    return { ...base, path, changed, diagnostics, evidenceAdded: changed ? merged.added : 0 };
}
/**
 * `docket_remember`: upserts one resource with its links. A new resource
 * needs at least one evidence entry of its own, each link the resource does
 * not have yet needs its own, and any write carries some. Validator errors
 * refuse the write, warnings come back with it. Repeating a write adds
 * nothing.
 */
export async function writeResource(workspace, writer, input, options = {}) {
    const now = (options.now ?? (() => new Date()))();
    const existing = declaring(workspace, input.id);
    const own = ownOf(workspace, existing, input);
    const where = { path: own?.path ?? documentPathOf(workspace, input), id: input.id };
    const early = [];
    const links = input.links ?? [];
    const evidenceCount = input.evidence.length + links.reduce((sum, link) => sum + link.evidence.length, 0);
    if (evidenceCount > WRITE_LIMITS.evidencePerCall)
        early.push(tooMuchEvidence(where));
    // A new resource needs its own evidence; any write needs some, on the resource or a link.
    if (!existing.length)
        early.push(...evidenceProblems(input.evidence, input.id, where));
    else if (evidenceCount === 0)
        early.push(...evidenceProblems([], `what this write says about ${input.id}`, where));
    const other = existing.find((entry) => entry.document.type !== input.type);
    if (other)
        early.push(refuse('type-conflict', `${input.id} is a ${other.document.type} in ${other.path}: write it as that type, or change it there.`, where));
    const known = new Set(existing.flatMap((entry) => entry.document.links.map((link) => `${link.rel}\u0000${link.target}`)));
    for (const link of links) {
        if (known.has(`${link.rel}\u0000${link.target}`))
            continue;
        early.push(...evidenceProblems(link.evidence, `the new link ${link.rel} -> ${link.target}`, where));
    }
    const context = stampContextOf(workspace);
    const stamp = (entries, subject) => {
        const { stamped, diagnostics } = stampAll(entries, writer, now, context, { where, subject });
        early.push(...diagnostics);
        return stamped;
    };
    const change = {
        id: input.id,
        type: input.type,
        title: input.title,
        ...(input.attributes ? { attributes: input.attributes } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
        evidence: stamp(input.evidence, input.id),
        links: links.map((link) => ({
            rel: link.rel,
            target: link.target,
            ...(link.attributes ? { attributes: link.attributes } : {}),
            evidence: stamp(link.evidence, `the link ${link.rel} -> ${link.target}`)
        }))
    };
    return applyChange(workspace, { change, existing, own, early }, options);
}
/** `docket_update_notes`: appends dated notes to the body of the resource's document, with evidence. */
export async function appendNotes(workspace, writer, input, options = {}) {
    const now = (options.now ?? (() => new Date()))();
    const existing = declaring(workspace, input.id);
    const type = existing[0]?.document.type ?? 'resource';
    const own = ownOf(workspace, existing, { id: input.id, type });
    const where = { path: own?.path ?? documentPathOf(workspace, { id: input.id, type }), id: input.id };
    const early = [];
    if (!existing.length)
        early.push(refuse('unknown-resource', `There is no resource ${input.id} in this docket: write it with docket_remember first.`, where));
    if (!input.additionalNotes.trim())
        early.push(refuse('missing-notes', 'Give non-empty narrative notes to append.', where));
    if (input.additionalNotes.length > 60000)
        early.push(refuse('notes-too-long', 'Additional notes are at most 60000 characters.', where));
    early.push(...evidenceProblems(input.evidence, `the new notes for ${input.id}`, where));
    if (input.evidence.length > WRITE_LIMITS.evidencePerCall)
        early.push(tooMuchEvidence(where));
    const stamped = stampAll(input.evidence, writer, now, stampContextOf(workspace), { where, subject: input.id });
    early.push(...stamped.diagnostics);
    const change = {
        id: input.id,
        type,
        body: appendedNotes(own?.raw, input.additionalNotes, now),
        evidence: stamped.stamped,
        links: []
    };
    return applyChange(workspace, { change, existing, own, early }, options);
}
/** `docket_add_evidence`: appends evidence to a resource or one of its links. Evidence is append-only. */
export async function addEvidence(workspace, writer, input, options = {}) {
    const now = (options.now ?? (() => new Date()))();
    const existing = declaring(workspace, input.id);
    const type = existing[0]?.document.type ?? 'resource';
    const own = ownOf(workspace, existing, { id: input.id, type });
    const where = { path: own?.path ?? documentPathOf(workspace, { id: input.id, type }), id: input.id };
    const early = [];
    if (!existing.length)
        early.push(refuse('unknown-resource', `There is no resource ${input.id} in this docket: write it with docket_remember first.`, where));
    if (input.evidence.length > WRITE_LIMITS.evidencePerCall)
        early.push(tooMuchEvidence(where));
    const subject = input.link ? `the link ${input.link.rel} -> ${input.link.target}` : input.id;
    early.push(...evidenceProblems(input.evidence, subject, where));
    if (input.link && existing.length) {
        const { rel, target } = input.link;
        const has = existing.some((entry) => entry.document.links.some((link) => link.rel === rel && link.target === target));
        if (!has)
            early.push(refuse('unknown-link', `${input.id} has no link ${rel} -> ${target}: add it with docket_remember, with its evidence.`, where));
    }
    const stamping = stampAll(hasErrors(early) ? [] : input.evidence, writer, now, stampContextOf(workspace), { where, subject });
    early.push(...stamping.diagnostics);
    const stamped = stamping.stamped;
    const change = {
        id: input.id,
        type,
        evidence: input.link ? [] : stamped,
        links: input.link ? [{ rel: input.link.rel, target: input.link.target, evidence: stamped }] : []
    };
    return applyChange(workspace, { change, existing, own, early }, options);
}
/**
 * `docket_retire`: removes the documents that declare a resource, with a
 * required reason. They are the project's own files, so git keeps their
 * history; nothing else declares the resource.
 */
export async function retireResource(workspace, input) {
    const existing = declaring(workspace, input.id);
    const reason = input.reason.trim();
    const diagnostics = [];
    if (!reason)
        diagnostics.push(refuse('missing-reason', 'Say why the resource is retired.', { id: input.id }));
    else if (reason.length > WRITE_LIMITS.reasonLength)
        diagnostics.push(refuse('reason-too-long', `A reason is at most ${WRITE_LIMITS.reasonLength} characters.`, { id: input.id }));
    if (!existing.length)
        diagnostics.push(refuse('unknown-resource', `There is no resource ${input.id} in this docket.`, { id: input.id }));
    if (hasErrors(diagnostics))
        return { retired: [], remaining: [], diagnostics };
    for (const entry of existing)
        await removeFile(absolute(workspace.resolved, entry.path));
    return { retired: existing.map((entry) => ({ path: entry.path })), remaining: [], diagnostics };
}
/** A date an agent gives, or why it will not do. Never later than now: a record cannot stop holding in the future. */
function untilOf(given, now, id) {
    if (given === undefined)
        return now;
    const at = /^\d{4}-\d{2}-\d{2}$/.test(given) ? new Date(`${given}T00:00:00.000Z`) : new Date(given);
    if (Number.isNaN(at.getTime()))
        return refuse('invalid-date', `validUntil must be a date (YYYY-MM-DD) or an ISO timestamp, not "${given}".`, { id });
    if (at.getTime() > now.getTime() + 60_000)
        return refuse('future-date', 'validUntil cannot be in the future: say when the record stopped holding.', { id });
    return at;
}
/** The workspace's confidence model, people included. */
const modelOf = (workspace) => confidenceModel(workspace.ontology?.ontology ?? { version: 1, resourceTypes: {}, relationships: {} }, { people: workspace.people });
/**
 * Scores a proposal by its evidence now and accepts it when it clears its bar:
 * an accepted one stays accepted, and accepting one lifts the record's earlier
 * accepted supersession, as re-pointing always did. Returns the earlier
 * replacement it took over from, if any.
 */
function decide(workspace, records, record, now) {
    const model = modelOf(workspace);
    const type = describeResource(workspace, record.resource)?.type;
    const score = scoreProposal(model, type, record.evidence);
    record.score = score.score;
    record.threshold = score.threshold;
    let replaced;
    if (record.status === 'pending' && score.clears) {
        record.status = 'accepted';
        record.decidedAt = now.toISOString();
        record.decidedBy = 'score';
        for (const other of records) {
            if (other !== record && other.resource === record.resource && other.liftedAt === undefined && isAccepted(other)) {
                other.liftedAt = now.toISOString();
                replaced = other.supersededBy;
            }
        }
    }
    const status = record.status ?? 'accepted';
    return {
        outcome: { id: record.id, status, score: score.score, threshold: score.threshold, carry: status === 'pending' ? wouldCarry(model, type, score) : [] },
        ...(replaced !== undefined ? { replaced } : {})
    };
}
/**
 * `docket_supersede`: proposes that a record is superseded by another, with
 * why and the evidence, and returns at once. Both must be declared and
 * different, and the replacement current itself. The proposal is scored by
 * the ontology's policies: one whose evidence clears the bar is accepted and
 * the record goes out of date - re-pointing an earlier supersession, kept
 * lifted - and one that does not stays pending, the record current, until
 * more evidence carries it. A repeated proposal adds its evidence to the
 * pending one. The documents are untouched.
 */
export async function supersedeResource(workspace, writer, input, options = {}) {
    const now = (options.now ?? (() => new Date()))();
    const id = input.id.trim();
    const by = input.by.trim();
    const reason = input.reason.trim();
    const diagnostics = [];
    if (!id || !by)
        diagnostics.push(refuse('missing-resource', 'Give the record that went out of date (id) and the one that replaces it (by).', { id }));
    else if (id === by)
        diagnostics.push(refuse('same-resource', 'A record cannot supersede itself: name the record that replaces it.', { id }));
    if (!reason)
        diagnostics.push(refuse('missing-reason', 'Say why the record is out of date.', { id }));
    else if (reason.length > WRITE_LIMITS.reasonLength)
        diagnostics.push(refuse('reason-too-long', `A reason is at most ${WRITE_LIMITS.reasonLength} characters.`, { id }));
    if (input.evidence.length === 0)
        diagnostics.push(refuse('missing-evidence', 'Give at least one piece of evidence that the record changed: where the newer fact was seen.', { id }));
    else if (input.evidence.length > WRITE_LIMITS.evidencePerCall)
        diagnostics.push(refuse('too-much-evidence', `A write carries at most ${WRITE_LIMITS.evidencePerCall} evidence entries.`, { id }));
    const until = untilOf(input.validUntil, now, id);
    if (!(until instanceof Date))
        diagnostics.push(until);
    const records = await readSupersessions(workspace);
    const live = await liveSupersessions(workspace, now);
    if (id && by && id !== by) {
        for (const each of [id, by])
            if (!declaring(workspace, each).length)
                diagnostics.push(refuse('unknown-resource', `There is no resource ${each} in this docket.`, { id: each }));
        const replacement = live.get(by);
        if (replacement) {
            diagnostics.push(refuse('replacement-superseded', `${by} is itself out of date: it was superseded by ${replacement.supersededBy} on ${dayOf(replacement.validUntil)}. Supersede ${id} with the current record.`, { id: by }));
        }
    }
    const stamping = stampAll(input.evidence, writer, now, stampContextOf(workspace), { where: { id }, subject: `the supersession of ${id}` });
    diagnostics.push(...stamping.diagnostics);
    if (hasErrors(diagnostics))
        return { changed: false, diagnostics };
    const accepted = records.find((record) => record.resource === id && record.liftedAt === undefined && isAccepted(record));
    if (accepted?.supersededBy === by) {
        const { outcome } = decide(workspace, records, accepted, now);
        return { supersession: accepted, proposal: outcome, changed: false, diagnostics };
    }
    // The same proposal again: its evidence is added to the pending one.
    const pending = records.find((record) => record.resource === id && record.liftedAt === undefined && record.status === 'pending');
    if (pending?.supersededBy === by) {
        const known = new Set(pending.evidence.map((entry) => evidenceKey(entry)));
        const fresh = stamping.stamped.filter((entry) => !known.has(evidenceKey(entry)));
        if (!fresh.length) {
            const { outcome } = decide(workspace, records, pending, now);
            return { supersession: pending, proposal: outcome, changed: false, diagnostics };
        }
        pending.evidence.push(...fresh);
        pending.updatedAt = now.toISOString();
        const decided = decide(workspace, records, pending, now);
        await writeSupersessions(workspace, records);
        return { supersession: pending, proposal: decided.outcome, changed: true, ...(decided.replaced ? { replaced: decided.replaced } : {}), diagnostics };
    }
    if (pending) {
        diagnostics.push({
            severity: 'warning',
            code: 'repointed',
            message: `A pending proposal said ${id} was replaced by ${pending.supersededBy}; this one, to ${by}, takes its place, and the earlier one stays in its history.`,
            id
        });
        pending.liftedAt = now.toISOString();
    }
    const supersession = {
        id: randomUUID(),
        resource: id,
        supersededBy: by,
        validUntil: until.toISOString(),
        source: 'agent',
        recordedBy: writer.label,
        recordedAt: now.toISOString(),
        reason,
        evidence: stamping.stamped,
        status: 'pending',
        updatedAt: now.toISOString()
    };
    records.push(supersession);
    const decided = decide(workspace, records, supersession, now);
    if (decided.replaced) {
        diagnostics.push({
            severity: 'warning',
            code: 'repointed',
            message: `${id} was superseded by ${decided.replaced}; it now points to ${by}, and the earlier supersession stays in its history.`,
            id
        });
    }
    await writeSupersessions(workspace, records);
    return { supersession, proposal: decided.outcome, changed: true, ...(decided.replaced ? { replaced: decided.replaced } : {}), diagnostics };
}
const findProposal = (records, proposal) => records.find((record) => record.id === proposal) ?? records.find((record) => record.liftedAt === undefined && record.id.startsWith(proposal) && proposal.length >= 8);
/**
 * `docket_add_evidence` for a proposal: its evidence, appended, and the
 * proposal scored again - accepted when it now clears the bar. A confirmation
 * is evidence like any other: the person's own, cited by nothing.
 */
export async function addProposalEvidence(workspace, writer, input, options = {}) {
    const now = (options.now ?? (() => new Date()))();
    const records = await readSupersessions(workspace);
    const record = findProposal(records, input.supersession);
    const where = { id: record?.resource ?? input.supersession };
    const diagnostics = [];
    if (!record || record.liftedAt !== undefined)
        diagnostics.push(refuse('unknown-proposal', `There is no open supersede proposal ${input.supersession} in this docket.`, where));
    else if (record.status === 'rejected')
        diagnostics.push(refuse('rejected-proposal', `Proposal ${record.id} was rejected; propose it again with docket_supersede.`, where));
    if (input.evidence.length === 0)
        diagnostics.push(refuse('missing-evidence', 'Give at least one piece of evidence for the proposal.', where));
    else if (input.evidence.length > WRITE_LIMITS.evidencePerCall)
        diagnostics.push(refuse('too-much-evidence', `A write carries at most ${WRITE_LIMITS.evidencePerCall} evidence entries.`, where));
    const stamping = stampAll(input.evidence, writer, now, stampContextOf(workspace), { where, subject: `proposal ${input.supersession}` });
    diagnostics.push(...stamping.diagnostics);
    if (hasErrors(diagnostics) || !record)
        return { changed: false, evidenceAdded: 0, diagnostics };
    const known = new Set(record.evidence.map((entry) => evidenceKey(entry)));
    const fresh = stamping.stamped.filter((entry) => !known.has(evidenceKey(entry)));
    record.evidence.push(...fresh);
    if (fresh.length)
        record.updatedAt = now.toISOString();
    const before = record.status;
    const decided = decide(workspace, records, record, now);
    if (fresh.length || record.status !== before)
        await writeSupersessions(workspace, records);
    return {
        proposal: { ...decided.outcome, resource: record.resource, supersededBy: record.supersededBy },
        changed: fresh.length > 0,
        evidenceAdded: fresh.length,
        diagnostics
    };
}
/** Turns a pending proposal down, with why: the older record stays current, and both are kept. */
export async function rejectProposal(workspace, writer, input, options = {}) {
    const now = (options.now ?? (() => new Date()))();
    const records = await readSupersessions(workspace);
    const record = findProposal(records, input.supersession);
    const reason = input.reason.trim();
    const where = { id: record?.resource ?? input.supersession };
    const diagnostics = [];
    if (!record || record.liftedAt !== undefined)
        diagnostics.push(refuse('unknown-proposal', `There is no open supersede proposal ${input.supersession} in this docket.`, where));
    else if (record.status !== 'pending')
        diagnostics.push(refuse('decided-proposal', `Proposal ${record.id} is already ${record.status ?? 'accepted'}.`, where));
    if (!reason)
        diagnostics.push(refuse('missing-reason', 'Say why the proposal is rejected.', where));
    else if (reason.length > WRITE_LIMITS.reasonLength)
        diagnostics.push(refuse('reason-too-long', `A reason is at most ${WRITE_LIMITS.reasonLength} characters.`, where));
    if (hasErrors(diagnostics) || !record)
        return { changed: false, evidenceAdded: 0, diagnostics };
    record.status = 'rejected';
    record.rejection = reason;
    record.decidedAt = now.toISOString();
    record.decidedBy = writer.principal ?? writer.label;
    record.updatedAt = now.toISOString();
    await writeSupersessions(workspace, records);
    return {
        proposal: { id: record.id, status: 'rejected', score: record.score ?? 0, threshold: record.threshold ?? 0, carry: [], resource: record.resource, supersededBy: record.supersededBy },
        changed: true,
        evidenceAdded: 0,
        diagnostics
    };
}
/**
 * Accepts a pending proposal regardless of its score, with why: recorded as an
 * override with who decided, and the record it replaces goes out of date as
 * when a proposal clears its bar.
 */
export async function overrideProposal(workspace, writer, input, options = {}) {
    const now = (options.now ?? (() => new Date()))();
    const records = await readSupersessions(workspace);
    const record = findProposal(records, input.supersession);
    const reason = input.reason.trim();
    const where = { id: record?.resource ?? input.supersession };
    const diagnostics = [];
    if (!record || record.liftedAt !== undefined)
        diagnostics.push(refuse('unknown-proposal', `There is no open supersede proposal ${input.supersession} in this docket.`, where));
    else if (record.status !== 'pending')
        diagnostics.push(refuse('decided-proposal', `Proposal ${record.id} is already ${record.status ?? 'accepted'}.`, where));
    if (!reason)
        diagnostics.push(refuse('missing-reason', 'Say why the proposal is accepted regardless.', where));
    else if (reason.length > WRITE_LIMITS.reasonLength)
        diagnostics.push(refuse('reason-too-long', `A reason is at most ${WRITE_LIMITS.reasonLength} characters.`, where));
    if (hasErrors(diagnostics) || !record)
        return { changed: false, evidenceAdded: 0, diagnostics };
    const model = modelOf(workspace);
    const score = scoreProposal(model, describeResource(workspace, record.resource)?.type, record.evidence);
    record.status = 'accepted';
    record.override = reason;
    record.score = score.score;
    record.threshold = score.threshold;
    record.decidedAt = now.toISOString();
    record.decidedBy = writer.principal ?? writer.label;
    record.updatedAt = now.toISOString();
    // As when a proposal clears its bar: an earlier accepted replacement of the same record is lifted.
    for (const other of records) {
        if (other !== record && other.resource === record.resource && other.liftedAt === undefined && isAccepted(other))
            other.liftedAt = now.toISOString();
    }
    await writeSupersessions(workspace, records);
    return {
        proposal: { id: record.id, status: 'accepted', score: score.score, threshold: score.threshold, carry: [], resource: record.resource, supersededBy: record.supersededBy },
        changed: true,
        evidenceAdded: 0,
        diagnostics
    };
}
/**
 * What a proposal would score with `evidence` added as `writer` gives it -
 * stamped as a write would stamp it - without writing anything: the worth of a
 * confirmation, before it is made. Null for no open proposal by that id.
 */
export function previewProposalEvidence(workspace, writer, record, evidence, options = {}) {
    const now = (options.now ?? (() => new Date()))();
    const { stamped, diagnostics } = stampAll(evidence, writer, now, stampContextOf(workspace), { where: { id: record.resource }, subject: `proposal ${record.id}` });
    if (hasErrors(diagnostics))
        return null;
    return scoreProposal(modelOf(workspace), describeResource(workspace, record.resource)?.type, [...record.evidence, ...stamped]).score;
}
/**
 * Scores every pending proposal again and records those that now clear their
 * bar as accepted: after a policy is published, or a person's role changes.
 * Returns the proposals accepted.
 */
export async function promoteProposals(workspace, options = {}) {
    const now = (options.now ?? (() => new Date()))();
    const records = await readSupersessions(workspace);
    const promoted = [];
    for (const record of records) {
        if (record.liftedAt !== undefined || record.status !== 'pending')
            continue;
        if (decide(workspace, records, record, now).outcome.status === 'accepted')
            promoted.push(record);
    }
    if (promoted.length)
        await writeSupersessions(workspace, records);
    return promoted;
}
