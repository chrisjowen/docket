// SPDX-License-Identifier: Apache-2.0
/*
 * The Documents pages' data, as documents-list.svelte and document-view.svelte
 * read it: Docket Cloud's `documents.list` and `documents.get`, and docket
 * open's `/api/documents` (packages/docket/src/open/documents.ts), each made
 * into this by its page.
 */

export interface Finding {
  severity: string
  code: string
  message: string
}

export interface DocumentRow {
  path: string
  resourceId: string
  resourceType: string
  title: string | null
  origin: string
  revision: number
  createdBy: string
  diagnostics: Finding[]
}

export interface DocumentsList {
  documents: DocumentRow[]
  /** How many documents the docket may hold; null for no limit. */
  limit: number | null
  /** The published ontology the documents are checked against; null when none is. */
  head: { number: number } | null
  write: boolean
}

export interface DocumentDetail {
  document: {
    path: string
    resourceId: string
    resourceType: string
    title: string | null
    origin: string
    originRef: string | null
    revision: number
    createdBy: string
    createdAt: string
  }
  shown: { revision: number; current: boolean; error: string | null; frontmatter: string | null; body: string }
  revisions: { revision: number; createdBy: string; createdAt: string }[]
}
