import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from '../config/loader.js';
import { readHistory, readSupersessions, storeOf } from '../mcp/local/files.js';
import { OntologyApiError } from './ontology.js';
/*
 * The Activity page's API over a project's files: Docket Cloud's
 * `activity.list`, at `GET /api/activity`, made read-only from what the
 * project already records - nothing new is written to keep it:
 *
 *   - each commit git has of the docket's root: the documents it added,
 *     changed or removed, by its author;
 *   - the files changed since the last commit, as one "Not yet committed"
 *     entry;
 *   - each ontology version published (`ontology-history.yaml`);
 *   - each supersede proposal made and decided (`supersessions.yaml`).
 *
 * Newest first, the uncommitted changes on top.
 */
const run = promisify(execFile);
const git = async (cwd, args) => {
    try {
        return (await run('git', args, { cwd, maxBuffer: 32 * 1024 * 1024 })).stdout;
    }
    catch {
        return null;
    }
};
/** How many commits are read: the feed is for reading, not an export. */
const COMMITS = 200;
const CHANGES = { A: 'added', M: 'changed', D: 'removed', R: 'renamed', C: 'copied', T: 'changed' };
/** Every commit of the docket's root, newest first, with the files each touched. */
async function commits(cwd, root) {
    const log = await git(cwd, ['-c', 'core.quotePath=false', 'log', `-${COMMITS}`, '--format=%x00%H%x09%an%x09%aI%x09%s', '--name-status', '--relative', '--', root]);
    if (log === null)
        return [];
    return log
        .split('\0')
        .slice(1)
        .map((block) => {
        const [head = '', ...lines] = block.split('\n').filter((line) => line !== '');
        const [sha = '', author = '', at = '', ...subject] = head.split('\t');
        const documents = lines.map((line) => {
            const [status = '', ...paths] = line.split('\t');
            return { path: paths.at(-1) ?? '', change: CHANGES[status.charAt(0)] ?? 'changed' };
        });
        return { id: `commit:${sha}`, at, channel: 'repo', action: 'commit', actor: author, summary: subject.join('\t') || null, documents, resourceId: null, ontology: null };
    });
}
/** The files under the docket's root that differ from the last commit, or are new. */
async function uncommitted(cwd, root) {
    const status = await git(cwd, ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '--untracked-files=all', '--', root]);
    if (status === null)
        return null;
    const prefix = ((await git(cwd, ['rev-parse', '--show-prefix'])) ?? '').trim();
    const documents = status
        .split('\n')
        .filter((line) => line.length > 3)
        .map((line) => {
        const code = line.slice(0, 2);
        const path = line.slice(3).split(' -> ').at(-1) ?? '';
        // Porcelain paths start at the repository's top; the project's at its own root.
        const relative = prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path;
        return { path: relative, change: code.includes('?') || code.includes('A') ? 'added' : code.includes('D') ? 'removed' : 'changed' };
    });
    if (documents.length === 0)
        return null;
    return { id: 'uncommitted', at: new Date().toISOString(), channel: 'repo', action: 'uncommitted', actor: 'Not yet committed', summary: null, documents, resourceId: null, ontology: null };
}
/** Answers `GET /api/activity` over the project at `cwd`, or null when `rest` names nothing here. */
export async function activityApi(cwd, request, _access) {
    if (request.rest !== '' && request.rest !== '/')
        return null;
    if (request.method !== 'GET' && request.method !== 'HEAD')
        throw new OntologyApiError(405, `/api/activity answers GET, not ${request.method}.`, { allow: 'GET, HEAD' });
    const resolved = await loadConfig(cwd);
    const store = storeOf(resolved);
    const root = store.root;
    const [history, supersessions, committed, pending] = await Promise.all([readHistory(store), readSupersessions(store), commits(resolved.projectRoot, root), uncommitted(resolved.projectRoot, root)]);
    const events = [...committed];
    for (const version of history) {
        events.push({
            id: `ontology:v${version.version}`,
            at: version.publishedAt,
            channel: 'ontology',
            action: 'publish',
            actor: version.publishedBy,
            summary: version.message,
            documents: [],
            resourceId: null,
            ontology: { number: version.version, classification: version.classification }
        });
    }
    for (const record of supersessions) {
        events.push({
            id: `proposal:${record.id}`,
            at: record.recordedAt,
            channel: 'mcp',
            action: 'supersede',
            actor: record.recordedBy,
            summary: `${record.supersededBy} replaces ${record.resource}: ${record.reason}`,
            documents: [],
            resourceId: record.resource,
            ontology: null
        });
        if (record.decidedAt && record.decidedBy) {
            const action = record.status === 'rejected' ? 'reject' : record.override ? 'accept-regardless' : record.decidedBy === 'score' ? 'carried' : 'accept';
            events.push({
                id: `decision:${record.id}`,
                at: record.decidedAt,
                channel: record.decidedBy === 'score' ? 'mcp' : 'ui',
                action,
                actor: record.decidedBy === 'score' ? 'its evidence' : record.decidedBy,
                summary: record.rejection ?? record.override ?? `${record.supersededBy} replaces ${record.resource}`,
                documents: [],
                resourceId: record.resource,
                ontology: null
            });
        }
    }
    events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    if (pending)
        events.unshift(pending);
    const actors = [...new Set(events.map((event) => event.actor))].sort((a, b) => a.localeCompare(b));
    const channels = [...new Set(events.map((event) => event.channel))];
    return { status: 200, body: { events, actors, channels, git: committed.length > 0 || pending !== null } };
}
