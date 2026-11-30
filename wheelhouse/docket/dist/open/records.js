import { randomUUID } from 'node:crypto';
import { loadConfig } from '../config/loader.js';
import { confidenceModel } from '../evidence/confidence.js';
import { declaring, readWorkspace, writeLock } from '../mcp/local/files.js';
import { addEvidence, writeResource } from '../mcp/local/write.js';
import { EVIDENCE_LOCATION_FIELDS } from '../model/index.js';
import { OntologyApiError } from './ontology.js';
/*
 * The Record page's capture forms over a project's files: Docket Cloud's
 * `records.vocabulary`, `records.write`, `records.link` and
 * `records.evidence`, at `/api/records`:
 *
 *   GET  /api/records/vocabulary   what the forms offer: the ontology's types, relationships and sources
 *   POST /api/records/resource     { id, type, title, attributes?, body?, evidence }: a new resource, or more about one
 *   POST /api/records/link         { id, rel, target, evidence }: a link from a resource
 *   POST /api/records/evidence     { id, link?, evidence }: more evidence for a resource or one of its links
 *
 * Each write goes through the same layer `docket_remember` and
 * `docket_add_evidence` write through, under the project's write lock, and
 * answers `{ id, created, changed, diagnostics }`. Writing needs `write`.
 */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value, field, max = 200) => {
    if (typeof value !== 'string' || value.trim() === '')
        throw new OntologyApiError(400, `${field} is required.`);
    if (value.length > max)
        throw new OntologyApiError(400, `${field} is at most ${max} characters.`);
    return value.trim();
};
const evidenceOf = (value) => {
    if (!Array.isArray(value) || value.length === 0 || !value.every(isObject))
        throw new OntologyApiError(400, 'evidence is a list of at least one entry: { source, ...where it was seen, note? }.');
    return value;
};
/** A write's answer as Docket Cloud's capture forms read it. */
const answer = (id, result) => ({
    id,
    created: result.created,
    changed: result.changed,
    diagnostics: result.diagnostics.map(({ severity, code, message }) => ({ severity, code, message }))
});
/** Answers one request to the Record page's capture API over the project at `cwd`, or null when `rest` names nothing here. */
export async function recordsApi(cwd, request, access) {
    const { method, rest } = request;
    const resolved = await loadConfig(cwd);
    if (rest === '/vocabulary') {
        if (method !== 'GET' && method !== 'HEAD')
            throw new OntologyApiError(405, '/api/records/vocabulary answers GET.', { allow: 'GET, HEAD' });
        const workspace = await readWorkspace(resolved);
        const ontology = workspace.ontology?.ontology;
        const model = confidenceModel(ontology ?? { version: 1, resourceTypes: {}, relationships: {} }, { people: workspace.people });
        return {
            status: 200,
            body: {
                types: Object.entries(ontology?.resourceTypes ?? {}).map(([name, definition]) => ({
                    name,
                    description: definition.description?.trim() ?? null,
                    attributes: Object.entries(definition.attributes ?? {}).map(([attribute, spec]) => ({
                        name: attribute,
                        type: spec.type,
                        enum: spec.enum ?? null,
                        description: spec.description?.trim() ?? null
                    }))
                })),
                relationships: Object.entries(ontology?.relationships ?? {}).map(([name, definition]) => ({
                    name,
                    description: definition.description?.trim() ?? null,
                    from: definition.from,
                    to: definition.to
                })),
                sources: Object.entries(model.sources).map(([name, definition]) => ({
                    name,
                    description: definition.description?.trim() ?? null,
                    requires: Object.entries(definition.locator ?? {})
                        .filter(([, field]) => field.required)
                        .map(([field]) => field),
                    requires_any: definition.requiresAny ?? []
                })),
                location_fields: [...EVIDENCE_LOCATION_FIELDS],
                can_write: access.write ?? false
            }
        };
    }
    const kind = /^\/(resource|link|evidence)$/.exec(rest)?.[1];
    if (!kind)
        return null;
    if (method !== 'POST')
        throw new OntologyApiError(405, `/api/records${rest} answers POST.`, { allow: 'POST' });
    if (!access.write)
        throw new OntologyApiError(403, 'You cannot write records here.');
    const body = await request.body();
    if (!isObject(body))
        throw new OntologyApiError(400, 'Send a JSON object.');
    const id = text(body.id, 'id');
    const evidence = evidenceOf(body.evidence);
    const writer = {
        workspaceId: resolved.projectRoot,
        actor: access.writer.actor,
        label: access.writer.label,
        channel: 'ui',
        requestId: `ui:${randomUUID()}`,
        ...(access.writer.principal !== undefined ? { principal: access.writer.principal } : {})
    };
    const result = await writeLock(resolved, async () => {
        const workspace = await readWorkspace(resolved);
        if (kind === 'resource') {
            return writeResource(workspace, writer, {
                id,
                type: text(body.type, 'type'),
                title: text(body.title, 'title'),
                ...(isObject(body.attributes) ? { attributes: body.attributes } : {}),
                ...(typeof body.body === 'string' && body.body.trim() ? { body: body.body } : {}),
                evidence
            });
        }
        if (kind === 'link') {
            // A link is written onto the resource's own document, as docket_remember adds one.
            const declared = declaring(workspace, id)[0];
            if (!declared)
                throw new OntologyApiError(404, `No resource ${id} in this docket.`);
            return writeResource(workspace, writer, {
                id,
                type: declared.document.type,
                title: declared.document.title,
                links: [{ rel: text(body.rel, 'rel'), target: text(body.target, 'target'), evidence }],
                evidence: []
            });
        }
        const link = isObject(body.link) ? { rel: text(body.link.rel, 'link.rel'), target: text(body.link.target, 'link.target') } : undefined;
        return addEvidence(workspace, writer, { id, ...(link ? { link } : {}), evidence });
    });
    return { status: result.diagnostics.some((diagnostic) => diagnostic.severity === 'error') ? 400 : 200, body: answer(id, result) };
}
