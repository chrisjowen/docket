import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { absolute, draftPath, recordFile, removeFile, writeText } from './files.js';
/** A draft id: a UUID, or anything else made of letters, digits, `-` and `_` (never a path). */
const DRAFT_ID = /^[A-Za-z0-9_-]{1,100}$/;
export const isDraftId = (id) => DRAFT_ID.test(id);
const FIRST_LINE = /^# Draft ([A-Za-z0-9_-]+), against v(\d+)\b.*$/;
const FIELD = /^# (author|source|message): (.*)$/;
/** The keys `draftHeader` writes, in order, each at most once. */
const HEADER_KEYS = ['author', 'source', 'message'];
/** The string a header's JSON-quoted value holds, or null when it is not one. */
const jsonString = (text) => {
    try {
        const parsed = JSON.parse(text);
        return typeof parsed === 'string' ? parsed : null;
    }
    catch {
        return null;
    }
};
/** A draft file's header lines. */
export function draftHeader(draft) {
    const lines = [
        `# Draft ${draft.id}, against v${draft.parentNumber}${draft.classification ? `: ${draft.classification}` : ''}.`,
        `# author: ${oneLine(draft.author)}`,
        `# source: ${oneLine(draft.source)}`,
        ...(draft.message ? [`# message: ${JSON.stringify(draft.message)}`] : [])
    ];
    return `${lines.join('\n')}\n`;
}
const oneLine = (text) => text.replace(/[\r\n]+/g, ' ').trim();
/** A draft file's header and text, or null when it is not a draft's. */
export function parseDraftFile(id, raw, updatedAt) {
    const lines = raw.split('\n');
    const first = FIRST_LINE.exec(lines[0] ?? '');
    if (!first)
        return null;
    const fields = {};
    let at = 1;
    for (const key of HEADER_KEYS) {
        const field = FIELD.exec(lines[at] ?? '');
        if (!field || field[1] !== key)
            break;
        const value = key === 'message' ? jsonString(field[2]) : field[2];
        if (value === null)
            break;
        fields[key] = value;
        at++;
    }
    const message = fields.message?.trim() ? fields.message : null;
    return {
        id,
        author: fields.author ?? 'unknown',
        source: fields.source ?? 'mcp',
        message,
        parentNumber: Number(first[2]),
        updatedAt,
        yaml: lines.slice(at).join('\n')
    };
}
const draftsDir = (workspace) => absolute(workspace.resolved, dirname(draftPath(workspace, 'x')));
/** One draft, or null when there is none by that id. */
export async function readDraft(workspace, id) {
    if (!isDraftId(id))
        return null;
    const file = absolute(workspace.resolved, draftPath(workspace, id));
    try {
        const [raw, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
        return parseDraftFile(id, raw, info.mtime.toISOString());
    }
    catch {
        return null;
    }
}
/** Every open draft, the most recently changed first. */
export async function listDrafts(workspace) {
    let names;
    try {
        names = await readdir(draftsDir(workspace));
    }
    catch {
        return [];
    }
    const drafts = [];
    for (const name of names) {
        if (!name.endsWith('.yaml'))
            continue;
        const draft = await readDraft(workspace, name.slice(0, -'.yaml'.length));
        if (draft)
            drafts.push(draft);
    }
    return drafts.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}
/** Writes a draft whole: its header, then its text. */
export async function writeDraft(workspace, draft) {
    const yaml = draft.yaml.endsWith('\n') ? draft.yaml : `${draft.yaml}\n`;
    await writeText(absolute(workspace.resolved, draftPath(workspace, draft.id)), `${draftHeader(draft)}${yaml}`);
}
/** Starts a draft and returns its id. */
export async function createDraft(workspace, draft) {
    const id = randomUUID();
    await writeDraft(workspace, { ...draft, id });
    return id;
}
export const discardDraft = (workspace, id) => removeFile(absolute(workspace.resolved, draftPath(workspace, id)));
/** Where the text version `number` was published with is kept. */
export const versionTextPath = (workspace, number) => recordFile(workspace, `ontology-versions/v${number}.yaml`);
/** The text version `number` was published with, or null when it was published before docket kept them. */
export async function readVersionText(workspace, number) {
    try {
        return await readFile(absolute(workspace.resolved, versionTextPath(workspace, number)), 'utf8');
    }
    catch {
        return null;
    }
}
export const writeVersionText = (workspace, number, yaml) => writeText(absolute(workspace.resolved, versionTextPath(workspace, number)), yaml);
