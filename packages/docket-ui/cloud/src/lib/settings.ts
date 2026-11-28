// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The model picker's fields (`model-slots.svelte`), as the settings
 * operations take them: each use's model ('' for the place above's: null),
 * and each use's `allowed_<use>` checkboxes - as the server's pages read
 * them (`modelsFrom`).
 */
export function modelsOf(form: FormData, uses: readonly string[]) {
  const models: Record<string, string | null> = {}
  const allowed: Record<string, string[]> = {}
  for (const use of uses) {
    models[use] = String(form.get(use) ?? '').trim() || null
    allowed[use] = form.getAll(`allowed_${use}`).map(String)
  }
  return { models, allowed }
}

export const money = (value: number) => `$${value.toFixed(2)}`
