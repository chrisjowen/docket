// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { isIP, connect as netConnect, type Socket } from 'node:net'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { connect as tlsConnect, TLSSocket, type ConnectionOptions } from 'node:tls'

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
 * - `smtp://host[:port]` or `smtps://host[:port]`: sends each message over
 *   SMTP, from `DOCKET_MAIL_FROM`, signing in as `DOCKET_SMTP_USER` with
 *   `DOCKET_SMTP_PASSWORD` (or `DOCKET_SMTP_PASSWORD_FILE`) when given.
 *
 * Tests use `memoryMailer`, which keeps what it was given and sends nothing.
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
  readonly kind: 'log' | 'none' | 'memory' | 'dir' | 'smtp'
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

/** Where `DOCKET_MAIL=smtp://` sends, from whom, and as whom. */
export interface SmtpOptions {
  /** `smtp://host[:port]` (587 by default, upgraded by STARTTLS) or `smtps://host[:port]` (465 by default, TLS from the start). */
  url: string
  /** The From address (`DOCKET_MAIL_FROM`): `docket@example.com` or `Docket <docket@example.com>`. */
  from: string
  user?: string
  password?: string
  /** For a test: how to trust the server's certificate. */
  tls?: Pick<ConnectionOptions, 'ca' | 'rejectUnauthorized'>
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const SMTP_TIMEOUT_MS = 30_000

function headerSafe(name: string, value: string): string {
  if (/[\r\n]/.test(value)) throw new Error(`mail ${name} may not contain a line break`)
  return value
}

function addressOf(name: string, value: string): string {
  const address = (/<([^<>]+)>\s*$/.exec(value)?.[1] ?? value).trim()
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(address)) throw new Error(`mail ${name} is not an email address: ${value}`)
  return address
}

function encodedWord(text: string): string {
  return /^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`
}

/** One plain-text message, its body in base64 so no line of it can end the DATA. */
function smtpMessage(from: string, mail: Mail): string {
  const domain = addressOf('from', from).split('@')[1]
  const body = (Buffer.from(mail.text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join('\r\n')
  return [
    `From: ${headerSafe('from', from)}`,
    `To: ${headerSafe('to', mail.to)}`,
    `Subject: ${encodedWord(headerSafe('subject', mail.subject))}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n')
}

/** An SMTP conversation: one command at a time, each answered by a (possibly multi-line) reply. */
function smtpConversation(socket: Socket) {
  let buffered = ''
  let lines: string[] = []
  let waiting: { resolve: (reply: { code: number; lines: string[] }) => void; reject: (error: Error) => void } | undefined
  let failed: Error | undefined
  let current = socket
  const fail = (error: Error) => {
    failed ??= error
    waiting?.reject(failed)
    waiting = undefined
  }
  const onData = (chunk: Buffer) => {
    buffered += chunk.toString('utf8')
    let end: number
    while ((end = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, end).replace(/\r$/, '')
      buffered = buffered.slice(end + 1)
      lines.push(line)
      if (line[3] !== '-') {
        const reply = { code: Number(line.slice(0, 3)), lines }
        lines = []
        const pending = waiting
        waiting = undefined
        pending?.resolve(reply)
      }
    }
  }
  const listen = (to: Socket) => {
    to.on('data', onData)
    to.on('error', fail)
    to.on('close', () => fail(new Error('SMTP server closed the connection')))
    to.setTimeout(SMTP_TIMEOUT_MS, () => {
      fail(new Error('SMTP server did not answer in time'))
      to.destroy()
    })
  }
  listen(socket)
  const reply = (what: string, ...expected: number[]) =>
    new Promise<string[]>((resolve, reject) => {
      if (failed) return reject(failed)
      waiting = {
        resolve: ({ code, lines: text }) => (expected.includes(code) ? resolve(text) : reject(new Error(`SMTP ${what} refused: ${text.join(' ')}`))),
        reject,
      }
    })
  return {
    get socket() {
      return current
    },
    reply,
    send(line: string, what: string, ...expected: number[]) {
      const answer = reply(what, ...expected)
      current.write(`${line}\r\n`)
      return answer
    },
    async upgrade(options: ConnectionOptions) {
      current.removeAllListeners('data')
      current.removeAllListeners('close')
      current.setTimeout(0)
      const secure = tlsConnect({ ...options, socket: current })
      current = secure
      listen(secure)
      await new Promise<void>((resolve, reject) => {
        secure.once('secureConnect', resolve)
        secure.once('error', reject)
        secure.once('close', () => reject(failed ?? new Error('SMTP server closed the connection')))
      })
    },
  }
}

/**
 * Sends each message over SMTP, one connection a message. `smtp://` must
 * upgrade by STARTTLS unless the server is on this machine; `smtps://` is
 * TLS from the start. Credentials go only over TLS. Neither the password
 * nor a message's body is ever logged, nor put in an error.
 */
export function smtpMailer(options: SmtpOptions): Mailer {
  const url = new URL(options.url)
  const implicit = url.protocol === 'smtps:'
  if (!implicit && url.protocol !== 'smtp:') throw new Error(`DOCKET_MAIL=smtp:// or smtps://, not ${url.protocol}`)
  if (url.username || url.password) throw new Error('DOCKET_MAIL names the SMTP server only: give its user and password in DOCKET_SMTP_USER and DOCKET_SMTP_PASSWORD')
  const host = url.hostname
  if (!host) throw new Error('DOCKET_MAIL=smtp://host[:port] names the SMTP server')
  const port = Number(url.port || (implicit ? 465 : 587))
  const from = headerSafe('from', options.from.trim())
  const sender = addressOf('DOCKET_MAIL_FROM', from)
  if (options.password !== undefined && !options.user) throw new Error('DOCKET_SMTP_PASSWORD needs DOCKET_SMTP_USER')
  const servername = host.replace(/^\[|\]$/g, '')
  const trust: ConnectionOptions = { ...(isIP(servername) ? {} : { servername }), ...options.tls }
  return {
    kind: 'smtp',
    delivers: true,
    async send(mail) {
      const recipient = addressOf('to', mail.to)
      const message = smtpMessage(from, mail)
      const socket = implicit ? tlsConnect({ host: servername, port, ...trust }) : netConnect({ host: servername, port })
      const smtp = smtpConversation(socket)
      try {
        await smtp.reply('greeting', 220)
        let features = await smtp.send(`EHLO ${hostname()}`, 'EHLO', 250)
        if (!implicit) {
          if (features.some((line) => /^250[- ]STARTTLS\b/i.test(line))) {
            await smtp.send('STARTTLS', 'STARTTLS', 220)
            await smtp.upgrade(trust)
            features = await smtp.send(`EHLO ${hostname()}`, 'EHLO', 250)
          } else if (!LOOPBACK.has(host)) {
            throw new Error(`SMTP server ${host} offers no STARTTLS, and mail is not sent to it in the clear`)
          }
        }
        if (options.user) {
          if (!(smtp.socket instanceof TLSSocket)) throw new Error(`SMTP server ${host} offers no TLS, and the SMTP password is not sent in the clear`)
          const plain = Buffer.from(`\0${options.user}\0${options.password ?? ''}`, 'utf8').toString('base64')
          await smtp.send(`AUTH PLAIN ${plain}`, 'AUTH', 235)
        }
        await smtp.send(`MAIL FROM:<${sender}>`, 'MAIL FROM', 250)
        await smtp.send(`RCPT TO:<${recipient}>`, 'RCPT TO', 250, 251)
        await smtp.send('DATA', 'DATA', 354)
        await smtp.send(`${message}\r\n.`, 'message', 250)
        await smtp.send('QUIT', 'QUIT', 221).catch(() => {})
      } finally {
        smtp.socket.destroy()
      }
    },
  }
}

/** The mailer `DOCKET_MAIL` names: `log` (the default), `none`, `smtp://` or `smtps://`, or `dir:<path>` outside production. */
export function mailerFrom(raw: string | undefined, options: { production?: boolean; smtp?: Omit<SmtpOptions, 'url' | 'from'> & { from?: string } } = {}): Mailer {
  const text = (raw ?? '').trim()
  if (/^smtps?:/i.test(text)) {
    const from = options.smtp?.from?.trim()
    if (!from) throw new Error('DOCKET_MAIL=smtp:// needs DOCKET_MAIL_FROM, the address its emails come from')
    return smtpMailer({ ...options.smtp, url: text, from })
  }
  if (/^dir:/i.test(text)) {
    if (options.production) throw new Error('DOCKET_MAIL=dir: is for a local preview or a test, and is refused in production')
    const directory = text.slice(4).trim()
    if (!directory) throw new Error('DOCKET_MAIL=dir:<path> names the directory to write messages to')
    return dirMailer(directory)
  }
  const kind = text.toLowerCase() || 'log'
  if (kind === 'log') return logMailer(undefined, { signinBodies: !options.production })
  if (kind === 'none') return noMailer
  throw new Error(`DOCKET_MAIL is log, none, smtp://host[:port], smtps://host[:port] or dir:<path>, not ${raw}`)
}
