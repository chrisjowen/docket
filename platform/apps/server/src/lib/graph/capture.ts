// SPDX-License-Identifier: AGPL-3.0-only
/** What the graph browser's capture forms are shaped by (§14.2), shared by the server and the page. */

export interface CaptureAttribute {
  name: string
  type: string
  enum: (string | number)[] | null
  description: string | null
}

/** What the capture forms offer: the published ontology's types, relationships and evidence sources. */
export interface CaptureVocabulary {
  types: { name: string; description: string | null; attributes: CaptureAttribute[] }[]
  relationships: { name: string; description: string | null; from: '*' | string[]; to: '*' | string[] }[]
  sources: { name: string; description: string | null; requires: string[]; requiresAny: string[] }[]
  locationFields: string[]
}

/** A suggested id for a new resource: `<type>.<slug of the title>`, as docket names them. */
export function suggestId(type: string, title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug ? `${type}.${slug}` : ''
}

/** A problem a capture form shows, as the validator words its own. */
export interface CaptureProblem {
  severity: 'error' | 'warning'
  code: string
  message: string
}

const field = (form: FormData, name: string) => String(form.get(name) ?? '').replace(/\r\n/g, '\n').trim()

/** The one evidence entry a capture form carries: `evidence.source`, its location fields, a note and a date. */
export function evidenceFromForm(form: FormData, locationFields: readonly string[]): Record<string, unknown>[] {
  const source = field(form, 'evidence.source')
  if (!source) return []
  const entry: Record<string, unknown> = { source }
  for (const name of locationFields) {
    const value = field(form, `evidence.${name}`)
    if (!value) continue
    if (name === 'urls') entry.urls = value.split(/\s+/).filter(Boolean).slice(0, 10)
    else entry[name] = value.slice(0, name === 'endpoint' || name === 'repository' ? 2000 : 500)
  }
  const note = field(form, 'evidence.note')
  if (note) entry.note = note.slice(0, 1000)
  const observedAt = field(form, 'evidence.observedAt')
  if (/^\d{4}-\d{2}-\d{2}$/.test(observedAt)) entry.observedAt = observedAt
  return [entry]
}

/**
 * Attribute values from `attr.<name>` fields, typed as the ontology declares
 * them. Empty fields are left out; a value that does not read as its type is
 * a problem for the form to show.
 */
export function attributesFromForm(form: FormData, attributes: readonly CaptureAttribute[]): { values: Record<string, unknown>; problems: CaptureProblem[] } {
  const values: Record<string, unknown> = {}
  const problems: CaptureProblem[] = []
  for (const attribute of attributes) {
    const raw = field(form, `attr.${attribute.name}`)
    if (attribute.type === 'boolean') {
      if (raw === 'true' || raw === 'false') values[attribute.name] = raw === 'true'
      continue
    }
    if (!raw) continue
    const list = raw.split(',').map((item) => item.trim()).filter(Boolean)
    const number = (text: string) => (text !== '' && Number.isFinite(Number(text)) ? Number(text) : null)
    if (attribute.type === 'number') {
      const value = number(raw)
      if (value === null) problems.push({ severity: 'error', code: 'attribute-type-mismatch', message: `${attribute.name} must be a number.` })
      else values[attribute.name] = value
    } else if (attribute.type === 'number[]') {
      const numbers = list.map(number)
      if (numbers.some((value) => value === null)) problems.push({ severity: 'error', code: 'attribute-type-mismatch', message: `${attribute.name} must be numbers, separated by commas.` })
      else values[attribute.name] = numbers
    } else if (attribute.type === 'string[]') {
      values[attribute.name] = list
    } else {
      values[attribute.name] = raw
    }
  }
  return { values, problems }
}
