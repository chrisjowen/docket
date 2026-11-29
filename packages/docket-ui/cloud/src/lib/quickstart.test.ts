// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'

import { AGENTS, agentOf, boldParts, captureHooks, choiceQuery, oneLine, surfaceOf } from './quickstart'

describe('the quick start’s assistants', () => {
  it('are Claude, ChatGPT, Grok and Muse, each with an app and a coding tool', () => {
    expect(AGENTS.map((agent) => [agent.name, agent.app.label, agent.tool.label])).toEqual([
      ['Claude', 'Claude', 'Claude Code'],
      ['ChatGPT', 'ChatGPT', 'Codex'],
      ['Grok', 'Grok', 'Grok Build'],
      ['Muse', 'Muse', 'Muse Code'],
    ])
    // Only Claude's and ChatGPT's apps have a directory to be listed in for a real one click.
    expect(AGENTS.filter((agent) => agent.app.oneClick).map((agent) => agent.id)).toEqual(['claude', 'chatgpt'])
  })

  it('connect every coding tool to the one bare address', () => {
    for (const agent of AGENTS) expect(agent.tool.cmd('https://docket.example/mcp')).toMatch(/ docket (--url )?https:\/\/docket\.example\/mcp( |$)/)
    expect(oneLine('docket.example')).toBe('Set up Docket using docket.example/AGENTS.md')
  })

  it('give each coding tool the two capture hooks AGENTS.md describes, on the pinned capture release', () => {
    const run = (event: string, agent: string) => `npx -y @chrisjowen/docket@0.17.0 capture --event ${event} --agent ${agent}`
    const claude = JSON.parse(captureHooks(agentOf('claude').tool))
    expect(claude.hooks.PostToolUse[0].hooks[0]).toEqual({ type: 'command', command: run('post-tool', 'claude-code'), async: true })
    expect(claude.hooks.SessionEnd[0].hooks[0]).toEqual({ type: 'command', command: run('session-end', 'claude-code') })
    const codex = JSON.parse(captureHooks(agentOf('chatgpt').tool))
    expect(codex.PostToolUse[0].hooks[0]).toEqual({ type: 'command', command: run('post-tool', 'codex') })
    expect(codex.SessionEnd[0].hooks[0]).toEqual({ type: 'command', command: run('session-end', 'codex'), timeout: 3 })
    expect(captureHooks(agentOf('grok').tool)).toContain(run('post-tool', 'grok-build'))
  })

  it('read the choices back from the address, falling back to Claude Code', () => {
    expect(agentOf('nope').id).toBe('claude')
    expect(surfaceOf('app')).toBe('app')
    expect(surfaceOf(null)).toBe('tool')
    expect(choiceQuery('grok', 'app', { capture: 'ask' })).toBe('?agent=grok&surface=app&capture=ask')
    expect(boldParts('Open **Settings › Connectors** now')).toEqual([
      { text: 'Open ', bold: false },
      { text: 'Settings › Connectors', bold: true },
      { text: ' now', bold: false },
    ])
  })
})
