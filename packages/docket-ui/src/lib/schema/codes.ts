// SPDX-License-Identifier: Apache-2.0
/** The short code a record type is badged with: SVC, API, DS... */

const TYPE_CODES: Record<string, string> = {
  service: 'SVC',
  api: 'API',
  datastore: 'DS',
  'data-store': 'DS',
  database: 'DB',
  queue: 'Q',
  team: 'TM',
  person: 'PER',
  decision: 'DEC',
  incident: 'INC',
  runbook: 'RB',
  system: 'SYS',
  library: 'LIB',
  repository: 'REPO',
  repo: 'REPO',
  document: 'DOC',
  environment: 'ENV'
}

export function typeCode(type: string): string {
  const known = TYPE_CODES[type.toLowerCase()]
  if (known) return known
  return type.replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase() || '?'
}
