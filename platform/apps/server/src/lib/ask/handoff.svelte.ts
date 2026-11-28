// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A question the command menu hands to the Ask page to send: the menu sets
 * it, then opens the page, and the page sends it once and clears it. It is
 * kept in the tab's session storage too, since the menu may sit on a page the
 * web UI draws and Ask on one the server renders: a full page load apart.
 */
export const handoff = $state<{ question: string | null }>({ question: null })

const KEY = 'docket.ask.handoff'
/** How long a question handed over survives a page load: the Ask page opens at once, or not at all. */
const FRESH_MS = 60_000

/** Hands `question` to the Ask page about to open. */
export function handOff(question: string): void {
  handoff.question = question
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ question, at: Date.now() }))
  } catch {
    // No session storage: the in-memory hand-off still reaches an Ask page in the same app.
  }
}

/** The question handed over, if any, from memory or (after a page load) the session. */
export function handedOff(): string | null {
  if (handoff.question !== null) return handoff.question
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { question?: unknown; at?: unknown } | null
    return kept && typeof kept.question === 'string' && typeof kept.at === 'number' && Date.now() - kept.at < FRESH_MS ? kept.question : null
  } catch {
    return null
  }
}

/** The question is sent: nothing is handed over any more. */
export function clearHandoff(): void {
  handoff.question = null
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    // Nothing kept.
  }
}
