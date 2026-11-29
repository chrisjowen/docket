// SPDX-License-Identifier: AGPL-3.0-only
import { createServer, type AddressInfo, type Server } from 'node:net'

// For tests only: nothing in the server imports it.

/** A fake SMTP server on this machine (RFC 5321's replies), which offers no STARTTLS and keeps each conversation. */
export async function fakeSmtp(): Promise<{ server: Server; port: number; sessions: { commands: string[]; data: string }[] }> {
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

/** The plain-text body of a message the fake server kept: its headers dropped, its base64 decoded. */
export function bodyOf(data: string): string {
  return Buffer.from(data.split('\r\n\r\n')[1] ?? '', 'base64').toString('utf8')
}
