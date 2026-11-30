import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeText } from '../mcp/local/files.js';
const CHAT_ID = /^[A-Za-z0-9_-]{1,80}$/;
export const isChatId = (id) => CHAT_ID.test(id);
/** Where one asker's chats are kept: a digest of who they are, so no name becomes a path. */
const dirOf = (resolved, asker) => join(resolved.memoryRoot, '.cache', 'chats', createHash('sha256').update(asker).digest('hex').slice(0, 24));
export async function readChat(resolved, asker, id) {
    if (!isChatId(id))
        return null;
    try {
        return JSON.parse(await readFile(join(dirOf(resolved, asker), `${id}.json`), 'utf8'));
    }
    catch {
        return null;
    }
}
export async function listChats(resolved, asker) {
    let names;
    try {
        names = await readdir(dirOf(resolved, asker));
    }
    catch {
        return [];
    }
    const chats = [];
    for (const name of names) {
        if (!name.endsWith('.json'))
            continue;
        const chat = await readChat(resolved, asker, name.slice(0, -'.json'.length));
        if (chat)
            chats.push({ id: chat.id, title: chat.title, updatedAt: chat.updatedAt, turns: chat.turns.length });
    }
    return chats.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}
export async function writeChat(resolved, asker, chat) {
    await mkdir(dirOf(resolved, asker), { recursive: true });
    await writeText(join(dirOf(resolved, asker), `${chat.id}.json`), `${JSON.stringify(chat)}\n`);
}
export async function deleteChat(resolved, asker, id) {
    if (!(await readChat(resolved, asker, id)))
        return false;
    await rm(join(dirOf(resolved, asker), `${id}.json`), { force: true });
    return true;
}
/** A new chat, titled by its first question. */
export const newChat = (question, now) => ({
    id: randomUUID(),
    title: question.length > 80 ? `${question.slice(0, 77)}…` : question,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    turns: []
});
