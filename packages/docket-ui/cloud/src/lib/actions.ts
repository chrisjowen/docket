// SPDX-License-Identifier: AGPL-3.0-only
import { applyAction } from '$app/forms'
import { invalidateAll } from '$app/navigation'
import type { ActionResult } from '@sveltejs/kit'
import * as devalue from 'devalue'
import { onMount } from 'svelte'
import { writable } from 'svelte/store'

import { ApiError } from './api'

/**
 * The server's pages post their forms to their own actions (`?/name`), and
 * their components were written for that: `use:enhance` with its callbacks,
 * the page's `form` prop, a redirect after a change. Here there is no server
 * to post to. A page declares its actions instead (`useActions`), each making
 * its change through the API, and the forms reach them unchanged:
 *
 * - an enhanced form's post (`use:enhance` fetches the action) is answered
 *   here, in the browser, by the page's action, as an `ActionResult` - so the
 *   component's own callbacks, its reset, the page's `form` and the reload
 *   all run as they did on the server's page;
 * - a plain form's post (no `use:enhance`) is caught before the browser
 *   sends it, and its result applied the same way, as the server's page
 *   answered a native post: the page read again, its `form` the result.
 *
 * Forms posting elsewhere (sign out, sign in, the theme) are left alone.
 */

/** What an action returns: its data becomes the page's `form`. */
export type ActionData = Record<string, unknown>

/** One action: the form's data and the address it was posted to. A refusal is thrown (an `ApiError`) or returned (`fail`). */
export type PageAction = (data: FormData, at: { url: URL }) => Promise<ActionData | Failure | Redirect | void>

class Failure {
  constructor(
    readonly status: number,
    readonly data: ActionData,
  ) {}
}

class Redirect {
  constructor(readonly location: string) {}
}

/** A refusal with the data the page's `form` shows, as the server's `fail` gave it. */
export const fail = (status: number, data: ActionData) => new Failure(status, data)

/** After the change, go to `location`, as the server's actions redirected. */
export const redirectTo = (location: string) => new Redirect(location)

/** What a refusal reads as on a page that does not word it itself: the API's words, under the names the pages read. */
export const refusalOf = (cause: unknown): ActionData => {
  const message = cause instanceof ApiError ? cause.message : 'That could not be done. Try again.'
  return { problem: message, error: message, message }
}

/** The actions of the page now drawn, with what it makes of a refusal. */
let current: { actions: Record<string, PageAction>; refused: (cause: unknown, name: string) => ActionData } | null = null

/** The action a post names: `?/name` in its address, or the page's `default`. */
export function actionName(url: URL): string {
  return /^\?\/([\w-]+)/.exec(url.search)?.[1] ?? 'default'
}

/** Runs the page's action for a post to `url`, as the server's page would have answered it. */
export async function runAction(url: URL, data: FormData): Promise<ActionResult> {
  const name = actionName(url)
  const page = current
  const action = page?.actions[name]
  if (!page || !action) return { type: 'error', status: 404, error: { message: `This page has no action "${name}".` } }
  try {
    const out = await action(data, { url })
    if (out instanceof Failure) return { type: 'failure', status: out.status, data: out.data }
    if (out instanceof Redirect) return { type: 'redirect', status: 303, location: out.location }
    return { type: 'success', status: 200, data: out ?? undefined }
  } catch (cause) {
    if (cause instanceof ApiError) {
      // Signed out meanwhile: to sign-in and back, as a page load is.
      if (cause.status === 401) return { type: 'redirect', status: 303, location: `/signin?next=${encodeURIComponent(location.pathname + location.search)}` }
      return { type: 'failure', status: cause.status, data: page.refused(cause, name) }
    }
    console.error(cause)
    return { type: 'failure', status: 500, data: page.refused(cause, name) }
  }
}

/** A post's body as form data: `use:enhance` sends a form without files URL-encoded. */
function formDataOf(body: BodyInit | null | undefined): FormData {
  if (body instanceof FormData) return body
  const data = new FormData()
  if (body instanceof URLSearchParams) for (const [key, value] of body) data.append(key, value)
  return data
}

/**
 * Bumped when a plain form's post succeeds: the root layout draws the page afresh (`{#key}`), as the server's page
 * was drawn again after a native post. Resetting the form instead would empty every field the page fills from its
 * data, since the browser keeps a value set from script as no default to reset to.
 */
export const redrawn = writable(0)

let installed = false

/**
 * Answers `use:enhance`'s posts to the page's actions in the browser, and catches plain forms' posts: once, from
 * the root layout.
 */
export function installActions(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  const native = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    if ((init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase() === 'POST' && headers.get('x-sveltekit-action') === 'true') {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.origin === location.origin) {
        const result = await runAction(url, formDataOf(init?.body))
        const body = 'data' in result && result.data !== undefined ? { ...result, data: devalue.stringify(result.data) } : result
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
      }
    }
    return native(input, init)
  }
  // A plain form: not enhanced, so nothing prevented its post. Bubbling, so `use:enhance` (on the form) goes first.
  document.addEventListener('submit', async (event) => {
    const form = event.target
    if (event.defaultPrevented || !(form instanceof HTMLFormElement)) return
    const submitter = event.submitter instanceof HTMLElement ? event.submitter : null
    const method = (submitter?.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get').toLowerCase()
    const named = submitter?.getAttribute('formaction') ?? form.getAttribute('action')
    if (method !== 'post' || (named !== null && named !== '' && !named.startsWith('?/'))) return
    event.preventDefault()
    const url = new URL(named || '', location.href)
    const result = await runAction(url, new FormData(form, submitter))
    // As the server's page answered a native post: read again and drawn afresh - its fields as the page's data
    // fills them, not as they were typed - then the result.
    if (result.type === 'success') {
      await invalidateAll()
      redrawn.update((count) => count + 1)
    }
    await applyAction(result)
  })
}

/**
 * The page's actions, while it is drawn: call from the page's script. `refused` words a refusal for the page's
 * `form` (default: `refusalOf`).
 */
export function useActions(actions: Record<string, PageAction>, refused: (cause: unknown, name: string) => ActionData = refusalOf): void {
  const page = { actions, refused }
  onMount(() => {
    current = page
    return () => {
      if (current === page) current = null
    }
  })
}

/** A form field as text, line breaks as the server's pages read them (`formText`). */
export const text = (data: FormData, name: string) => String(data.get(name) ?? '').replace(/\r\n/g, '\n')
