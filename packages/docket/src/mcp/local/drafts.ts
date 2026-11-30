import { randomUUID } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

import { absolute, draftPath, recordFile, removeFile, writeText, type Store } from './files.js'

/*
 * The ontology's drafts and published texts as a project keeps them, beside
 * its ontology under the docket's root, so they are committed with the rest:
 *
 *   ontology-drafts/<id>.yaml     a draft: a short header, then its text
 *   ontology-versions/v<n>.yaml   the text each version was published with
 *
 * A draft's header is comment lines: `# Draft <id>, against v<n>...`, then
 * `# <key>: <value>` for its author, where it started and its message. A
 * draft `docket_propose_ontology_change` wrote before these keys has the
 * first line alone, and the rest of the file is its text.
 */

/** A draft as the Schema page lists it. */
export interface LocalDraft {
  id: string
  author: string
  /** Where it started: `editor` (the head), `template:<id>`, `import`, `rollback:v<n>`, `mcp`. */
  source: string
  message: string | null
  /** The head it was started from, or last rebased onto. */
  parentNumber: number
  updatedAt: string
  yaml: string
}

/** A draft id: a UUID, or anything else made of letters, digits, `-` and `_` (never a path). */
const DRAFT_ID = /^[A-Za-z0-9_-]{1,100}$/

export const isDraftId = (id: string): boolean => DRAFT_ID.test(id)

const FIRST_LINE = /^# Draft ([A-Za-z0-9_-]+), against v(\d+)\b.*$/
const FIELD = /^# (author|source|message): (.*)$/
/** The keys `draftHeader` writes, in order, each at most once. */
const HEADER_KEYS = ['author', 'source', 'message'] as const

/** The string a header's JSON-quoted value holds, or null when it is not one. */
const jsonString = (text: string): string | null => {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'string' ? parsed : null
  } catch {
    return null
  }
}

/** A draft file's header lines. */
export function draftHeader(draft: { id: string; parentNumber: number; author: string; source: string; message: string | null; classification?: string | undefined }): string {
  const lines = [
    `# Draft ${draft.id}, against v${draft.parentNumber}${draft.classification ? `: ${draft.classification}` : ''}.`,
    `# author: ${oneLine(draft.author)}`,
    `# source: ${oneLine(draft.source)}`,
    ...(draft.message ? [`# message: ${JSON.stringify(draft.message)}`] : [])
  ]
  return `${lines.join('\n')}\n`
}

const oneLine = (text: string): string => text.replace(/[\r\n]+/g, ' ').trim()

/** A draft file's header and text, or null when it is not a draft's. */
export function parseDraftFile(id: string, raw: string, updatedAt: string): LocalDraft | null {
  const lines = raw.split('\n')
  const first = FIRST_LINE.exec(lines[0] ?? '')
  if (!first) return null
  const fields: Record<string, string> = {}
  let at = 1
  for (const key of HEADER_KEYS) {
    const field = FIELD.exec(lines[at] ?? '')
    if (!field || field[1] !== key) break
    const value = key === 'message' ? jsonString(field[2] as string) : (field[2] as string)
    if (value === null) break
    fields[key] = value
    at++
  }
  const message = fields.message?.trim() ? fields.message : null
  return {
    id,
    author: fields.author ?? 'unknown',
    source: fields.source ?? 'mcp',
    message,
    parentNumber: Number(first[2]),
    updatedAt,
    yaml: lines.slice(at).join('\n')
  }
}

const draftsDir = (workspace: Store): string => absolute(workspace.resolved, dirname(draftPath(workspace, 'x')))

/** One draft, or null when there is none by that id. */
export async function readDraft(workspace: Store, id: string): Promise<LocalDraft | null> {
  if (!isDraftId(id)) return null
  const file = absolute(workspace.resolved, draftPath(workspace, id))
  try {
    const [raw, info] = await Promise.all([readFile(file, 'utf8'), stat(file)])
    return parseDraftFile(id, raw, info.mtime.toISOString())
  } catch {
    return null
  }
}

/** Every open draft, the most recently changed first. */
export async function listDrafts(workspace: Store): Promise<LocalDraft[]> {
  let names: string[]
  try {
    names = await readdir(draftsDir(workspace))
  } catch {
    return []
  }
  const drafts: LocalDraft[] = []
  for (const name of names) {
    if (!name.endsWith('.yaml')) continue
    const draft = await readDraft(workspace, name.slice(0, -'.yaml'.length))
    if (draft) drafts.push(draft)
  }
  return drafts.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
}

/** Writes a draft whole: its header, then its text. */
export async function writeDraft(workspace: Store, draft: Omit<LocalDraft, 'updatedAt'> & { classification?: string | undefined }): Promise<void> {
  const yaml = draft.yaml.endsWith('\n') ? draft.yaml : `${draft.yaml}\n`
  await writeText(absolute(workspace.resolved, draftPath(workspace, draft.id)), `${draftHeader(draft)}${yaml}`)
}

/** Starts a draft and returns its id. */
export async function createDraft(workspace: Store, draft: Omit<LocalDraft, 'id' | 'updatedAt'>): Promise<string> {
  const id = randomUUID()
  await writeDraft(workspace, { ...draft, id })
  return id
}

export const discardDraft = (workspace: Store, id: string): Promise<void> => removeFile(absolute(workspace.resolved, draftPath(workspace, id)))

/** Where the text version `number` was published with is kept. */
export const versionTextPath = (workspace: Store, number: number): string => recordFile(workspace, `ontology-versions/v${number}.yaml`)

/** The text version `number` was published with, or null when it was published before docket kept them. */
export async function readVersionText(workspace: Store, number: number): Promise<string | null> {
  try {
    return await readFile(absolute(workspace.resolved, versionTextPath(workspace, number)), 'utf8')
  } catch {
    return null
  }
}

export const writeVersionText = (workspace: Store, number: number, yaml: string): Promise<void> =>
  writeText(absolute(workspace.resolved, versionTextPath(workspace, number)), yaml)
