// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { inviteEmail, inviteGives } from './invites'
import { logMailer, mailerFrom, memoryMailer, noMailer, smtpMailer } from './mail'
import { resetEmail, signupEmail, verifyEmail } from './signin-mail'

describe('mailers', () => {
  it('log an email by its address and subject, never its body, which carries a one-use link', async () => {
    const lines: string[] = []
    await logMailer((line) => lines.push(line)).send({ to: 'pat@example.com', subject: 'Join Acme', text: 'https://docket.example/invite/dki_secret' })
    expect(lines).toEqual(['mail (log only, not sent): to pat@example.com: Join Acme'])
  })

  it('keep what a test sends, and pick a mailer by DOCKET_MAIL', async () => {
    const memory = memoryMailer()
    await memory.send({ to: 'a@example.com', subject: 's', text: 't' })
    expect(memory.sent).toEqual([{ to: 'a@example.com', subject: 's', text: 't' }])
    expect(mailerFrom(undefined).kind).toBe('log')
    expect(mailerFrom('').kind).toBe('log')
    expect(mailerFrom('NONE')).toBe(noMailer)
    expect(() => mailerFrom('smtp')).toThrow(/DOCKET_MAIL is log, none, smtp:\/\/host\[:port\]/)
  })

  it('log a sign-in email whole outside production only, so a local preview can follow its link', async () => {
    const mail = { to: 'pat@example.com', subject: 'Confirm', text: 'Open https://docket.example/signin/verify?token=abc', kind: 'signin' as const }
    const local: string[] = []
    await logMailer((line) => local.push(line), { signinBodies: true }).send(mail)
    expect(local.join('\n')).toContain('token=abc')
    // An invite's link stays out of the log, wherever it runs.
    await logMailer((line) => local.push(line), { signinBodies: true }).send({ to: 'pat@example.com', subject: 'Join', text: 'dki_secret' })
    expect(local.join('\n')).not.toContain('dki_secret')
    const production: string[] = []
    await logMailer((line) => production.push(line)).send(mail)
    expect(production.join('\n')).not.toContain('token=abc')
  })

  it('write each message to a directory outside production, and refuse that in production', async () => {
    const directory = join(mkdtempSync(join(tmpdir(), 'docket-mail-')), 'outbox')
    const mailer = mailerFrom(`dir:${directory}`)
    expect(mailer).toMatchObject({ kind: 'dir', delivers: false })
    await mailer.send({ to: 'pat@example.com', subject: 'Hi', text: 'Body', kind: 'signin' })
    const [file] = readdirSync(directory)
    expect(JSON.parse(readFileSync(join(directory, file as string), 'utf8'))).toMatchObject({ to: 'pat@example.com', subject: 'Hi', text: 'Body', kind: 'signin' })
    expect(() => mailerFrom(`dir:${directory}`, { production: true })).toThrow(/refused in production/)
    expect(() => mailerFrom('dir:')).toThrow(/names the directory/)
  })
})

/** A fake SMTP server on this machine (RFC 5321's replies), which offers no STARTTLS and keeps each conversation. */
async function fakeSmtp(): Promise<{ server: Server; port: number; sessions: { commands: string[]; data: string }[] }> {
  const sessions: { commands: string[]; data: string }[] = []
  const server = createServer((socket) => {
    const session = { commands: [] as string[], data: '' }
    sessions.push(session)
    let buffered = ''
    let inData = false
    socket.write('220 fake.test ESMTP\r\n')
    socket.on('data', (chunk) => {
      buffered += chunk.toString('utf8')
      for (;;) {
        if (inData) {
          const end = buffered.indexOf('\r\n.\r\n')
          if (end < 0) return
          session.data = buffered.slice(0, end)
          buffered = buffered.slice(end + 5)
          inData = false
          socket.write('250 2.0.0 queued\r\n')
          continue
        }
        const end = buffered.indexOf('\r\n')
        if (end < 0) return
        const line = buffered.slice(0, end)
        buffered = buffered.slice(end + 2)
        session.commands.push(line)
        const verb = line.split(' ')[0]?.toUpperCase()
        if (verb === 'EHLO') socket.write('250-fake.test\r\n250 8BITMIME\r\n')
        else if (verb === 'DATA') {
          inData = true
          socket.write('354 go ahead\r\n')
        } else if (verb === 'QUIT') socket.end('221 bye\r\n')
        else if (verb === 'MAIL' || verb === 'RCPT') socket.write('250 ok\r\n')
        else socket.write('502 not here\r\n')
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, port: (server.address() as AddressInfo).port, sessions }
}

describe('the SMTP mailer', () => {
  it('delivers a sign-up confirmation whose body carries the verify link, and keeps the body out of the commands', async () => {
    const { server, port, sessions } = await fakeSmtp()
    try {
      const mailer = mailerFrom(`smtp://127.0.0.1:${port}`, { production: true, smtp: { from: 'Docket <docket@docket.example>' } })
      expect(mailer).toMatchObject({ kind: 'smtp', delivers: true })
      await mailer.send(verifyEmail({ origin: 'https://docket.example', to: 'pat@example.com', token: 'tok_smtp' }))
      const [session] = sessions
      expect(session?.commands.slice(1)).toEqual(['MAIL FROM:<docket@docket.example>', 'RCPT TO:<pat@example.com>', 'DATA', 'QUIT'])
      const [head, body] = (session?.data ?? '').split('\r\n\r\n')
      expect(head).toContain('To: pat@example.com')
      expect(head).toContain('Content-Transfer-Encoding: base64')
      const text = Buffer.from(body ?? '', 'base64').toString('utf8')
      expect(new URL(/https:\S+/.exec(text)?.[0] ?? '').href).toBe('https://docket.example/signin/verify?token=tok_smtp')
    } finally {
      server.close()
    }
  })

  it('refuses to send its password where the server offers no TLS', async () => {
    const { server, port, sessions } = await fakeSmtp()
    try {
      const mailer = smtpMailer({ url: `smtp://127.0.0.1:${port}`, from: 'docket@docket.example', user: 'docket', password: 'hunter2' })
      const failure = mailer.send({ to: 'pat@example.com', subject: 'Hi', text: 'Body' })
      await expect(failure).rejects.toThrow(/password is not sent in the clear/)
      await expect(failure).rejects.not.toThrow(/hunter2/)
      expect(sessions.flatMap((session) => session.commands).some((line) => /^AUTH/i.test(line))).toBe(false)
    } finally {
      server.close()
    }
  })

  it('needs a From address, keeps credentials out of the URL, and lets no header take a line break', async () => {
    expect(() => mailerFrom('smtp://mail.example.com')).toThrow(/DOCKET_MAIL_FROM/)
    expect(() => mailerFrom('smtps://u:p@mail.example.com', { smtp: { from: 'docket@example.com' } })).toThrow(/DOCKET_SMTP_USER/)
    const mailer = smtpMailer({ url: 'smtp://127.0.0.1:1', from: 'docket@example.com' })
    await expect(mailer.send({ to: 'pat@example.com', subject: 'Hi\r\nBcc: eve@example.com', text: 'x' })).rejects.toThrow(/line break/)
  })
})

describe('the sign-in emails', () => {
  const origin = 'https://docket.example'
  it('confirm a sign-up by a link to the verify page, which expires in a day', () => {
    const mail = verifyEmail({ origin, to: 'pat@example.com', token: 'tok_1' })
    expect(mail).toMatchObject({ to: 'pat@example.com', kind: 'signin' })
    expect(mail.text).toContain('https://docket.example/signin/verify?token=tok_1')
    expect(mail.text).toContain('24 hours')
    expect(mail.text).toContain('ignore this email')
  })
  it('tell the owner of an email with an account how to sign in, with no link that signs in', () => {
    const mail = signupEmail({ origin, to: 'pat@example.com' })
    expect(mail.text).toContain('https://docket.example/signin')
    expect(mail.text).toContain('https://docket.example/signin/forgot')
    expect(mail.text).not.toContain('token=')
  })
  it('reset a password by a link that expires in an hour', () => {
    const mail = resetEmail({ origin, to: 'pat@example.com', token: 'tok_2' })
    expect(mail.text).toContain('https://docket.example/signin/reset?token=tok_2')
    expect(mail.text).toContain('1 hour')
  })
})

describe('the invite email', () => {
  it('says who invited whom to what, with the link and until when it works', () => {
    const mail = inviteEmail({
      to: 'pat@example.com',
      accountName: 'Acme',
      gives: inviteGives({ owner: false, roleName: 'Writer', guest: false }, 'Engineering (space)'),
      invitedBy: 'chris',
      link: 'https://docket.example/invite/dki_x',
      expiresAt: new Date('2026-12-05T10:00:00Z'),
    })
    expect(mail.subject).toBe('@chris invited you to Acme on Docket')
    expect(mail.text).toContain('as Writer on Engineering (space).')
    expect(mail.text).toContain('https://docket.example/invite/dki_x')
    expect(mail.text).toContain('until 2026-12-05')
    expect(inviteGives({ owner: true, roleName: 'Admin', guest: false }, 'x')).toBe('Owner')
    expect(inviteGives({ owner: false, roleName: 'Reader', guest: true }, 'Legal (space)')).toBe('Reader on Legal (space), as a guest')
  })
})
