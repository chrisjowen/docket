import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';
import { validate } from '../commands/validate.js';
import { loadConfig } from '../config/loader.js';
import { absolute, freeDocumentPath, headOf, readWorkspace, removeFile, writeLock, writeText } from '../mcp/local/files.js';
import { parseMemoryFile } from '../source/parser.js';
import { DocumentError, checkDocument } from '../workspace/documents.js';
import { OntologyApiError } from './ontology.js';
/*
 * The Documents page's API over a project's files: Docket Cloud's
 * `documents.list`, `documents.get`, `documents.import` and
 * `documents.retire`, at `/api/documents`:
 *
 *   GET    /api/documents                        every document, with what the validator says of it
 *   GET    /api/documents/one?path=<p>[&rev=<n>] one document's text, and its revisions
 *   POST   /api/documents                        { files: [{ name, text }] }: write them where they belong
 *   DELETE /api/documents/one?path=<p>           retire one: its file goes, git keeps its history
 *
 * A project's documents are its files: their revisions are the commits git
 * has of each (oldest first), and the file as it is now when it differs from
 * the last commit. Writing or retiring needs `write`.
 */
const run = promisify(execFile);
/** A git command in the project, or null when it is not a repository or git is not there. */
const git = async (cwd, args) => {
    try {
        return (await run('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 })).stdout;
    }
    catch {
        return null;
    }
};
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const localUser = () => {
    try {
        return userInfo().username || 'local';
    }
    catch {
        return 'local';
    }
};
/** How many commits git has of each path under `root`, and who made the first. */
async function historyByPath(cwd, root) {
    const out = new Map();
    const log = await git(cwd, ['-c', 'core.quotePath=false', 'log', '--format=%x00%an', '--name-only', '--relative', '--diff-filter=ACMRT', '--', root]);
    if (log === null)
        return out;
    for (const block of log.split('\0').slice(1)) {
        const [author = '', ...paths] = block.split('\n').filter((line) => line !== '');
        for (const path of paths) {
            const known = out.get(path);
            // git log runs newest first: the last author seen is the first to commit it.
            out.set(path, { commits: (known?.commits ?? 0) + 1, firstAuthor: author });
        }
    }
    return out;
}
/** The paths under `root` whose file differs from its last commit: changed since HEAD, or not yet committed. */
async function uncommitted(cwd, root) {
    const [changed, untracked] = await Promise.all([
        git(cwd, ['diff', '--name-only', '--relative', '-z', 'HEAD', '--', root]),
        git(cwd, ['ls-files', '-z', '--others', '--exclude-standard', '--', root])
    ]);
    return new Set(`${changed ?? ''}\0${untracked ?? ''}`.split('\0').filter((path) => path !== ''));
}
/** A document's revisions, oldest first: each commit git has of it, then the file as it is now when it differs from HEAD. */
async function revisionsOf(cwd, path, now) {
    const log = await git(cwd, ['log', '--format=%H%x09%an%x09%aI', '--diff-filter=ACMRT', '--', path]);
    const commits = (log ?? '')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => line.split('\t'))
        .reverse();
    const revisions = commits.map(([sha, by, at], index) => ({ revision: index + 1, sha, by, at }));
    const committed = revisions.length ? await git(cwd, ['show', `HEAD:./${path}`]) : null;
    if (now !== null && committed !== now) {
        revisions.push({ revision: revisions.length + 1, sha: null, by: localUser(), at: new Date().toISOString() });
    }
    return revisions;
}
/** A document's text as its frontmatter block and its body. */
function partsOf(raw) {
    const lines = raw.split('\n');
    if (!/^---\s*$/.test(lines[0] ?? ''))
        return { frontmatter: null, body: raw };
    const end = lines.findIndex((line, index) => index > 0 && /^---\s*$/.test(line));
    if (end < 0)
        return { frontmatter: null, body: raw };
    return { frontmatter: lines.slice(1, end).join('\n'), body: lines.slice(end + 1).join('\n').replace(/^\n/, '') };
}
const documentOf = (workspace, path) => workspace.documents.find((entry) => entry.path === path);
/**
 * Answers one request to the Documents page's API over the project at `cwd`,
 * or null when `rest` (the path below `/api/documents`) names nothing here.
 */
export async function documentsApi(cwd, request, access) {
    const { method, rest } = request;
    const allow = (...methods) => {
        if (!methods.includes(method))
            throw new OntologyApiError(405, `/api/documents${rest} answers ${methods.join(' and ')}, not ${method}.`, { allow: methods.join(', ') });
    };
    const write = () => {
        if (!access.write)
            throw new OntologyApiError(403, 'You cannot write documents here.');
    };
    const resolved = await loadConfig(cwd);
    const root = resolved.projectRoot;
    if (rest === '' || rest === '/') {
        allow('GET', 'HEAD', 'POST');
        if (method === 'POST') {
            write();
            const body = await request.body();
            const files = isObject(body) && Array.isArray(body.files) ? body.files : null;
            if (!files || files.length === 0 || files.length > 100 || !files.every((file) => isObject(file) && typeof file.name === 'string' && typeof file.text === 'string')) {
                throw new OntologyApiError(400, 'Send { "files": [{ "name": "...", "text": "..." }] }: one to 100 docket Markdown files.');
            }
            const outcome = await writeLock(resolved, async () => {
                const workspace = await readWorkspace(resolved);
                const written = [];
                const problems = [];
                const placed = new Map();
                let unchanged = 0;
                for (const file of files) {
                    const parsed = parseMemoryFile(file.text, file.name);
                    const document = parsed.document;
                    const errors = parsed.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
                    if (!document || errors.length) {
                        problems.push(`${file.name}: ${errors.map((diagnostic) => diagnostic.message).join('; ') || 'not a docket Markdown file'}`);
                        continue;
                    }
                    // Where the record already lives, else where a new one of its type goes.
                    const existing = workspace.documents.find((entry) => entry.document?.id === document.id);
                    const path = existing?.path ?? placed.get(document.id) ?? (await freeDocumentPath(workspace, { id: document.id, type: document.type }));
                    if (path === null) {
                        problems.push(`${file.name}: no free path for a document of ${document.id}.`);
                        continue;
                    }
                    const text = file.text.endsWith('\n') ? file.text : `${file.text}\n`;
                    if (existing?.raw === text) {
                        unchanged += 1;
                        continue;
                    }
                    try {
                        checkDocument(path, text);
                    }
                    catch (caught) {
                        if (!(caught instanceof DocumentError))
                            throw caught;
                        problems.push(`${file.name}: ${caught.message}`);
                        continue;
                    }
                    await writeText(absolute(resolved, path), text);
                    placed.set(document.id, path);
                    if (!written.includes(document.id))
                        written.push(document.id);
                }
                return { written, unchanged, problems };
            });
            return { status: 200, body: outcome };
        }
        const [workspace, checked] = await Promise.all([readWorkspace(resolved), validate({ cwd })]);
        const [byPath, dirty] = await Promise.all([historyByPath(root, workspace.root), uncommitted(root, workspace.root)]);
        const findings = new Map();
        for (const diagnostic of checked.diagnostics) {
            if (!diagnostic.path)
                continue;
            const list = findings.get(diagnostic.path) ?? [];
            list.push({ severity: diagnostic.severity, code: diagnostic.code, message: diagnostic.message });
            findings.set(diagnostic.path, list);
        }
        const documents = workspace.documents.map((entry) => {
            const known = byPath.get(entry.path);
            return {
                path: entry.path,
                resource_id: entry.document?.id ?? entry.path,
                resource_type: entry.document?.type ?? 'unknown',
                title: entry.document?.title ?? null,
                origin: 'repo',
                revision: Math.max(1, (known?.commits ?? 0) + (dirty.has(entry.path) ? 1 : 0)),
                created_by: known?.firstAuthor ?? localUser(),
                diagnostics: [...(entry.error ? [{ severity: 'error', code: 'unreadable', message: entry.error }] : []), ...(findings.get(entry.path) ?? [])]
            };
        });
        const published = await headOf(workspace);
        const head = published ? { number: published.version } : null;
        return { status: 200, body: { documents, limit: null, head, write: access.write ?? false } };
    }
    if (rest === '/one') {
        allow('GET', 'HEAD', 'DELETE');
        const path = request.query.get('path') ?? '';
        const workspace = await readWorkspace(resolved);
        const entry = path ? documentOf(workspace, path) : undefined;
        if (!entry)
            throw new OntologyApiError(404, `No document at ${path || '(no path)'}.`);
        if (method === 'DELETE') {
            write();
            const id = entry.document?.id ?? path;
            await writeLock(resolved, () => removeFile(absolute(resolved, path)));
            return { status: 200, body: { path, resource_id: id } };
        }
        const current = entry.raw ?? (await readFile(absolute(resolved, path), 'utf8').catch(() => null));
        const revisions = await revisionsOf(root, path, current);
        const latest = revisions.at(-1)?.revision ?? 1;
        const asked = request.query.get('rev');
        const wanted = asked === null ? latest : Number(asked);
        if (!Number.isInteger(wanted) || wanted < 1 || wanted > Math.max(latest, 1))
            throw new OntologyApiError(404, `No revision ${asked} of ${path}.`);
        const chosen = revisions.find((revision) => revision.revision === wanted);
        const text = chosen?.sha ? await git(root, ['show', `${chosen.sha}:./${path}`]) : current;
        const parts = text === null ? null : partsOf(text);
        return {
            status: 200,
            body: {
                document: {
                    path,
                    resource_id: entry.document?.id ?? path,
                    resource_type: entry.document?.type ?? 'unknown',
                    title: entry.document?.title ?? null,
                    origin: 'repo',
                    origin_ref: null,
                    revision: latest,
                    created_by: revisions[0]?.by ?? localUser(),
                    created_at: revisions[0]?.at ?? new Date().toISOString()
                },
                shown: {
                    revision: wanted,
                    current: wanted === latest,
                    error: parts === null ? 'This revision could not be read.' : entry.error && wanted === latest ? entry.error : null,
                    frontmatter: parts?.frontmatter ?? null,
                    body: parts?.body ?? ''
                },
                revisions: revisions.map((revision) => ({ revision: revision.revision, created_by: revision.by, created_at: revision.at })).reverse()
            }
        };
    }
    return null;
}
