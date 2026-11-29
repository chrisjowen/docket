// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Email (tenancy v2 §6: invites go by link and email). The server had no
 * mailer before invites needed one, so sending is pluggable: a `Mailer`
 * takes a message and delivers it somehow. `DOCKET_MAIL` picks one:
 *
 * - `log` (the default): writes who it is to and its subject to the server's
 *   log, never its body, which carries a one-use invite link. Nothing leaves
 *   the server; whoever invites copies the link from the page instead.
 *   Outside production, a sign-in email's body is logged too (confirming an
 *   email, resetting a password), so a local preview can follow its link.
 * - `none`: sends nothing and logs nothing.
 * - `dir:<path>`: outside production only, writes each message whole to a
 *   JSON file in that directory, for a test or a local preview to read.
 *
 * Tests use `memoryMailer`, which keeps what it was given and sends nothing.
 * A real transport (SMTP, a provider's API) is one more `Mailer`.
 */

export interface Mail {
  to: string
  subject: string
  text: string
  /** `signin`: confirming an email or resetting a password, whose link only its reader should follow. Default `invite`. */
  kind?: 'invite' | 'signin'
}

export interface Mailer {
  /** What the server's start-up line and the invite page call it. */
  readonly kind: 'log' | 'none' | 'memory' | 'dir'
  /** Whether a message really reaches its address, so a page can say "emailed" or "copy the link". */
  readonly delivers: boolean
  send(mail: Mail): Promise<void>
}

/**
 * Writes each message's address and subject to the log; the body stays out
 * of it, except a sign-in email's where `signinBodies` (outside production).
 */
export function logMailer(write: (line: string) => void = (line) => console.info(line), options: { signinBodies?: boolean } = {}): Mailer {
  return {
    kind: 'log',
    delivers: false,
    async send(mail) {
      write(`mail (log only, not sent): to ${mail.to}: ${mail.subject}`)
      if (options.signinBodies && mail.kind === 'signin') write(mail.text.replace(/^/gm, '  | '))
    },
  }
}

/** Writes each message whole to a JSON file in `directory`: a local outbox, for a test or a preview. */
export function dirMailer(directory: string): Mailer {
  mkdirSync(directory, { recursive: true })
  let sent = 0
  return {
    kind: 'dir',
    delivers: false,
    async send(mail) {
      const at = new Date()
      const name = `${at.getTime()}-${process.pid}-${++sent}.json`
      writeFileSync(join(directory, name), JSON.stringify({ at: at.toISOString(), kind: mail.kind ?? 'invite', to: mail.to, subject: mail.subject, text: mail.text }, null, 2), { mode: 0o600 })
    },
  }
}

export const noMailer: Mailer = { kind: 'none', delivers: false, send: async () => {} }

/** A test double: keeps every message, sends none. */
export function memoryMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = []
  return { kind: 'memory', delivers: true, sent, send: async (mail) => void sent.push(mail) }
}

/** The mailer `DOCKET_MAIL` names: `log` (the default), `none`, or `dir:<path>` outside production. */
export function mailerFrom(raw: string | undefined, options: { production?: boolean } = {}): Mailer {
  const text = (raw ?? '').trim()
  if (/^dir:/i.test(text)) {
    if (options.production) throw new Error('DOCKET_MAIL=dir: is for a local preview or a test, and is refused in production')
    const directory = text.slice(4).trim()
    if (!directory) throw new Error('DOCKET_MAIL=dir:<path> names the directory to write messages to')
    return dirMailer(directory)
  }
  const kind = text.toLowerCase() || 'log'
  if (kind === 'log') return logMailer(undefined, { signinBodies: !options.production })
  if (kind === 'none') return noMailer
  throw new Error(`DOCKET_MAIL is log, none or dir:<path>, not ${raw}`)
}
