// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest'

import { agentsMarkdown } from './index'

const runtime = vi.hoisted(() => ({ origin: 'https://docket.example', github: {} as object | null, oidc: new Map<string, { label: string }>(), password: false }))
vi.mock('$lib/server/runtime', () => ({ getRuntime: () => runtime }))
const { GET } = await import('../../../routes/AGENTS.md/+server')

describe('AGENTS.md, the setup instructions an assistant follows', () => {
  const text = agentsMarkdown({ origin: 'https://docket.example', github: true, oidc: [{ label: 'Google' }] })

  it("names this server's one MCP address, its host and its ways in, and leaves no placeholder or draft note", () => {
    expect(text).toContain('claude mcp add --transport http --scope user docket https://docket.example/mcp\n')
    expect(text).toContain('codex mcp add docket --url https://docket.example/mcp')
    expect(text).toContain('sign in with Google or GitHub')
    expect(text).toContain('Me docket at\ndocket.example.')
    expect(text).not.toMatch(/\{\{|\}\}|\[new\]|<!--|DRAFT/)
    expect(agentsMarkdown({ origin: 'https://docket.example', github: true, oidc: [] })).toContain('sign in with GitHub.')
  })

  it('connects with browser sign-in and never asks for a key', () => {
    expect(text).toContain('Never ask them for a password, key or token. Signing in always happens in their browser.')
    expect(text).toContain('Do not ask them to paste a key instead.')
  })

  it('recommends automatic capture in the coding tools, and has the agent ask before it adds the two hooks', () => {
    expect(text).toContain('## 6. Ask before turning on automatic capture (coding tools only)')
    expect(text).toContain('**it is optional and you must ask first.**')
    expect(text).toContain('Only on a clear yes, add the hooks for your tool.')
    for (const agent of ['claude-code', 'codex', 'grok-build', 'muse-code']) {
      expect(text).toContain(`--agent ${agent}`)
    }
    expect(text).toContain('npx -y @chrisjowen/docket capture --event post-tool --agent claude-code')
    expect(text).toContain('npx -y @chrisjowen/docket capture --event session-end --agent codex", "timeout": 3')
  })

  it('is served at /AGENTS.md to anyone, as Markdown', async () => {
    const response = await GET({} as never)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(await response.text()).toContain('# Set up Docket')
  })
})
