// SPDX-License-Identifier: Apache-2.0
import type { DraftCheck } from './check'

/** What the editor's change-check panel shows: the last dry run's answer. */
export type CheckState =
  | { status: 'checking' | 'idle' }
  | { status: 'ok'; check: DraftCheck }
  | { status: 'invalid'; diagnostics: { message: string }[] }
  | { status: 'migration'; problems: string[] }
  | { status: 'error'; message: string }
