// SPDX-License-Identifier: AGPL-3.0-only
import { invalidateAll } from '$app/navigation'

import { ApiError } from './api'

/**
 * The server's pages post their forms to their own actions (`?/name`). Here
 * there are none: a page draws the same forms and makes each action an API
 * call. `apiForms` (on an element) and `pageForms` (on the whole page) catch
 * every form that posts to one of the page's actions - before the form's own
 * `use:enhance` sees it - and call the page's action for it by name, with the
 * form's data and the button that sent it; forms that post elsewhere (sign
 * out) are left alone.
 * What the action returns becomes the page's `form`, as an action's result
 * does on the server's page; a refusal becomes `{ problem, error }` in the
 * API's own words (or what `failed` makes of it), and the page reads its
 * data again, as `use:enhance` does.
 */

/** What an action came to, as the page's `form` shows it. */
export type Result = Record<string, unknown>

/** One action: the form's data, the form, and the button that sent it. Throws an `ApiError` for a refusal. */
export type Action = (data: FormData, form: HTMLFormElement, submitter: HTMLElement | null) => Promise<Result | void>

export interface FormOptions {
  /** The page's actions, by the name in `?/name` (`default` for a form with no action named). */
  actions: Record<string, Action>
  /** The action's result, or its refusal, for the page's `form`. */
  done: (result: Result | null, name: string) => void
  /** What a refusal reads as on the page (default: `{ problem: message, error: message }`). */
  failed?: (message: string, name: string, data: FormData) => Result
  /** Whether to read the page's data again after a change (default: yes). */
  reload?: boolean
}

/** The action a form names: `?/name`, from the button that sent it or the form itself. */
export function actionName(form: HTMLFormElement, submitter: HTMLElement | null): string {
  const named = submitter?.getAttribute('formaction') ?? form.getAttribute('action') ?? ''
  return /[?&]\/([\w-]+)/.exec(named)?.[1] ?? 'default'
}

/** The words a failed call shows: the API's, or a plain retry. */
export const problemOf = (cause: unknown) => (cause instanceof ApiError ? cause.message : 'That could not be done. Try again.')

/** Whether a form posts to one of the page's own actions: `?/name`, or no action at all (the page's default). */
export function postsToPage(form: HTMLFormElement, submitter: HTMLElement | null): boolean {
  if (form.method.toLowerCase() !== 'post') return false
  const named = submitter?.getAttribute('formaction') ?? form.getAttribute('action')
  return named === null || named === '' || named.startsWith('?/')
}

/** A submit listener that makes the page's actions API calls (`options()` read at each submit). */
function listener(options: () => FormOptions) {
  const busy = new WeakSet<HTMLFormElement>()
  return async (event: SubmitEvent) => {
    const form = event.target
    const submitter = event.submitter instanceof HTMLElement ? event.submitter : null
    if (!(form instanceof HTMLFormElement) || !postsToPage(form, submitter)) return
    // Ours alone: the form's own enhance (written for the server's actions) never sees it.
    event.preventDefault()
    event.stopPropagation()
    if (busy.has(form)) return
    const { actions, done, failed, reload } = options()
    const name = actionName(form, submitter)
    const action = actions[name]
    const data = new FormData(form, submitter)
    if (!action) {
      done({ problem: `This page cannot do "${name}".` }, name)
      return
    }
    busy.add(form)
    form.setAttribute('aria-busy', 'true')
    try {
      const result = await action(data, form, submitter)
      done(result ?? null, name)
      if (!result || result.keep !== true) form.reset()
      if (reload !== false) await invalidateAll()
    } catch (cause) {
      const message = problemOf(cause)
      done(failed ? failed(message, name, data) : { problem: message, error: message }, name)
      if (!(cause instanceof ApiError)) console.error(cause)
    } finally {
      busy.delete(form)
      form.removeAttribute('aria-busy')
    }
  }
}

/** Svelte action: `<div use:apiForms={{ actions, done }}>`, for the page's forms inside that element. */
export function apiForms(node: HTMLElement, initial: FormOptions) {
  let options = initial
  const submitted = listener(() => options)
  // Capturing: before the form's own listeners.
  node.addEventListener('submit', submitted, true)
  return {
    update(next: FormOptions) {
      options = next
    },
    destroy() {
      node.removeEventListener('submit', submitted, true)
    },
  }
}

/**
 * Every form on the page that posts to the page's own actions, wherever the page's components draw it: call in
 * the page's `onMount`, which runs the returned function on leaving. Forms posting elsewhere (sign-out, the
 * theme) are left alone.
 */
export function pageForms(options: () => FormOptions): () => void {
  const submitted = listener(options)
  document.addEventListener('submit', submitted, true)
  return () => document.removeEventListener('submit', submitted, true)
}

/** A form field as text, line breaks as the server's pages read them (`formText`). */
export const text = (data: FormData, name: string) => String(data.get(name) ?? '').replace(/\r\n/g, '\n')
