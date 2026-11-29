// SPDX-License-Identifier: AGPL-3.0-only
import { personalMcpUrl } from '@docket/platform-auth'

import template from './AGENTS.md?raw'

/**
 * The setup instructions any AI assistant follows (quick start): this
 * server's `/AGENTS.md`, served to anyone as Markdown. "Set up Docket using
 * <host>/AGENTS.md" is the one line a person pastes; the assistant then
 * connects the bare MCP address with browser sign-in, says how to use it,
 * and asks before it adds capture hooks.
 *
 * The text names this server, not a fixed host: `{{mcp}}` is its bare MCP
 * address, `{{host}}` its host, and `{{signin}}` the ways in it offers
 * ("GitHub", "Google or GitHub").
 */
export function agentsMarkdown(input: { origin: string; github: boolean; oidc: readonly { label: string }[]; password?: boolean }): string {
  const ways = [...input.oidc.map((provider) => provider.label), ...(input.github ? ['GitHub'] : [])]
  const signin = ways.length === 0 ? (input.password ? 'the login they were given' : 'their account') : ways.length === 1 ? ways[0]! : `${ways.slice(0, -1).join(', ')} or ${ways.at(-1)}`
  const values: Record<string, string> = {
    mcp: personalMcpUrl(input.origin),
    host: new URL(input.origin).host,
    signin,
  }
  return template.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => values[name] ?? whole)
}
