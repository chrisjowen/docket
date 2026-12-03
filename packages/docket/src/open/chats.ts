import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import type { ResolvedConfig } from '../config/config.js'
import { writeText } from '../mcp/local/files.js'
import type { UiChatAnswer } from './types.js'

/*
 * Saved chats, Docket Cloud's `chats.*` over a project: each chat its
 * asker's alone, kept in the docket's disposable `.cache/chats/<asker>/<id>.json`
 * (gitignored like the summary cache: deleting it only loses the chats).
 *
 *   GET    /api/chats          the asker's chats, newest first
 *   GET    /api/chats/<id>     one chat, every turn with its answer
 *   DELETE /api/chats/<id>     deletes it
 *   POST   /api/chats/ask      { question, chat? }: asks, as a stream of JSON lines
 *                              (application/x-ndjson): `chat`, then `adapter` as each
 *                              adapter settles, then `answer`, then `done` - or `problem`
 */

export interface ChatTurnRecord {
  question: string
  at: string
  reply: UiChatAnswer | null
  error: string | null
}

export interface ChatRecord {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  turns: ChatTurnRecord[]
}

const CHAT_ID = /^[A-Za-z0-9_-]{1,80}$/

export const isChatId = (id: string): boolean => CHAT_ID.test(id)

/** Where one asker's chats are kept: a digest of who they are, so no name becomes a path. */
const dirOf = (resolved: ResolvedConfig, asker: string): string =>
  join(resolved.memoryRoot, '.cache', 'chats', createHash('sha256').update(asker).digest('hex').slice(0, 24))

export async function readChat(resolved: ResolvedConfig, asker: string, id: string): Promise<ChatRecord | null> {
  if (!isChatId(id)) return null
  try {
    return JSON.parse(await readFile(join(dirOf(resolved, asker), `${id}.json`), 'utf8')) as ChatRecord
  } catch {
    return null
  }
}

export async function listChats(resolved: ResolvedConfig, asker: string): Promise<{ id: string; title: string; updatedAt: string; turns: number }[]> {
  let names: string[]
  try {
    names = await readdir(dirOf(resolved, asker))
  } catch {
    return []
  }
  const chats: { id: string; title: string; updatedAt: string; turns: number }[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const chat = await readChat(resolved, asker, name.slice(0, -'.json'.length))
    if (chat) chats.push({ id: chat.id, title: chat.title, updatedAt: chat.updatedAt, turns: chat.turns.length })
  }
  return chats.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
}

/** Appends being written, per chat file: one at a time, each onto the chat as last saved. */
const appending = new Map<string, Promise<unknown>>()

/**
 * Adds a turn to a chat as it is saved now, not as it was when the question
 * was asked: a turn asked meanwhile into the same chat is kept too.
 */
export async function appendTurn(resolved: ResolvedConfig, asker: string, chat: ChatRecord, turn: ChatTurnRecord): Promise<ChatRecord> {
  const file = join(dirOf(resolved, asker), `${chat.id}.json`)
  const appended = (appending.get(file) ?? Promise.resolve()).then(async () => {
    const saved = (await readChat(resolved, asker, chat.id)) ?? chat
    const next: ChatRecord = { ...saved, turns: [...saved.turns, turn], updatedAt: new Date().toISOString() }
    await mkdir(dirOf(resolved, asker), { recursive: true })
    await writeText(file, `${JSON.stringify(next)}\n`)
    return next
  })
  const settled = appended.catch(() => undefined)
  appending.set(file, settled)
  void settled.then(() => {
    if (appending.get(file) === settled) appending.delete(file)
  })
  return appended
}

export async function deleteChat(resolved: ResolvedConfig, asker: string, id: string): Promise<boolean> {
  if (!(await readChat(resolved, asker, id))) return false
  await rm(join(dirOf(resolved, asker), `${id}.json`), { force: true })
  return true
}

/** A new chat, titled by its first question. */
export const newChat = (question: string, now: Date): ChatRecord => ({
  id: randomUUID(),
  title: question.length > 80 ? `${question.slice(0, 77)}…` : question,
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
  turns: []
})
