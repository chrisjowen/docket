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

  it("gives each coding tool hooks that run the pinned capture release, Claude Code's post-tool one in the background", () => {
    const blocks = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => JSON.parse(match[1]!))
    const claude = blocks.find((block) => block.hooks)
    const codex = blocks.find((block) => block.PostToolUse)
    const run = (event: string, agent: string) => `npx -y @chrisjowen/docket@0.17.0 capture --event ${event} --agent ${agent}`
    expect(claude.hooks.PostToolUse[0].hooks[0]).toEqual({ type: 'command', command: run('post-tool', 'claude-code'), async: true })
    expect(claude.hooks.SessionEnd[0].hooks[0]).toEqual({ type: 'command', command: run('session-end', 'claude-code') })
    expect(codex.PostToolUse[0].hooks[0]).toEqual({ type: 'command', command: run('post-tool', 'codex') })
    expect(codex.SessionEnd[0].hooks[0]).toEqual({ type: 'command', command: run('session-end', 'codex'), timeout: 3 })
    for (const agent of ['grok-build', 'muse-code']) expect(text).toContain(`--agent ${agent}`)
  })

  it('is served at /AGENTS.md to anyone, as Markdown', async () => {
    const response = await GET({} as never)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(await response.text()).toContain('# Set up Docket')
  })
})
