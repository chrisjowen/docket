import { SCOPE_LABELS, type Scope } from '../auth/scopes.js'

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

const STYLE = `body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f5f2;color:#1d1d1b}
main{background:#fff;padding:2rem;border-radius:12px;box-shadow:0 1px 3px #0002;display:grid;gap:1rem;width:min(30rem,calc(100vw - 2rem))}
form{display:grid;gap:1rem}h1{font-size:1.25rem;margin:0}label{display:grid;gap:.25rem;font-size:.9rem}label.check{display:flex;gap:.5rem;align-items:center}
input,select,button{font:inherit;padding:.5rem .75rem;border:1px solid #ccc;border-radius:8px}.buttons{display:flex;gap:.5rem}
button{background:#1d1d1b;color:#fff;border:0;cursor:pointer}button.secondary{background:none;color:inherit;border:1px solid #ccc}
.error{color:#a12a1a;margin:0}p{margin:0;color:#555;font-size:.9rem}ul{margin:0;padding-left:1.2rem;font-size:.9rem}code{overflow-wrap:anywhere}
@media (prefers-color-scheme:dark){body{background:#161615;color:#eee}main{background:#22221f}input,select{background:#161615;color:#eee;border-color:#444}button{background:#eee;color:#161615}button.secondary{color:#eee;border-color:#444}p{color:#aaa}}`

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Docket</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`

/** What the consent page asks about. */
export interface ConsentPage {
  /** The pending request's id, posted back with the answer. */
  request: string
  client: string
  /** Where the person is sent back to: the client's address, so they can tell who is asking. */
  redirectHost: string
  scopes: readonly Scope[]
  /** The workspace the client asked for; null lets the person pick from `workspaces`. */
  workspace: string | null
  workspaces: readonly string[]
  /** The token the browser is signed in with; null asks for one. */
  signedIn: { name: string; role: string } | null
  error?: string | undefined
}

/** The page a person allows or refuses an MCP client's connection on, signing in with a token first if they have not. */
export function consentPage(view: ConsentPage): string {
  const workspace = view.workspace
    ? `<input type="hidden" name="workspace" value="${escapeHtml(view.workspace)}">`
    : `<label>Workspace <select name="workspace">${view.workspaces.map((slug) => `<option>${escapeHtml(slug)}</option>`).join('')}</select></label>`
  const who = view.signedIn
    ? `<p>You are signed in as <strong>${escapeHtml(view.signedIn.name)}</strong> (${escapeHtml(view.signedIn.role)}). It will act as this token, never beyond it, and stop when the token is revoked.</p>`
    : `<p>Sign in with a token from <code>docket serve token create</code>. The connection will act as that token, never beyond it, and stop when the token is revoked.</p>
<label>Token <input name="token" type="password" autocomplete="off" required autofocus></label>`
  return page(
    'Connect an agent',
    `<h1>Allow <em>${escapeHtml(view.client)}</em> to use Docket?</h1>
<p>It will send you back to <code>${escapeHtml(view.redirectHost)}</code>. It asks to:</p>
<ul>${view.scopes.map((scope) => `<li>${escapeHtml(SCOPE_LABELS[scope])}</li>`).join('')}</ul>
${view.error ? `<p class="error" role="alert">${escapeHtml(view.error)}</p>` : ''}
<form method="post" action="/oauth/authorize">
<input type="hidden" name="request" value="${escapeHtml(view.request)}">
${who}${workspace}
<label class="check"><input type="checkbox" name="read_only"> Read only: search, read and ask, never write</label>
<div class="buttons"><button type="submit" name="decision" value="allow">Allow</button><button class="secondary" type="submit" name="decision" value="deny">Deny</button></div>
</form>`
  )
}

/** A problem the person is shown, when it cannot be sent back to the client. */
export const oauthProblemPage = (description: string): string =>
  page('Cannot connect', `<h1>This connection cannot go ahead</h1><p class="error" role="alert">${escapeHtml(description)}</p>`)
