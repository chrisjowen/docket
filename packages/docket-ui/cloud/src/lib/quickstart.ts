// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The quick start (`/quickstart`): two simple ways in. On the website, sign in, get a personal account with a docket
 * called Me at once, pick the assistant you use and copy one thing into it. Or ask your assistant: paste one line and
 * it follows this server's `/AGENTS.md`. What each assistant needs is here, in one place.
 *
 * Menu names and plan rules for the chat apps come from the vendors' guides as of November 2026; `unverified` marks
 * the ones only third-party guides describe, to check before relying on them.
 */

export type Surface = 'app' | 'tool'
export type AgentId = 'claude' | 'chatgpt' | 'grok' | 'muse'

export interface ChatApp {
  label: string
  where: string
  /** Where the browser goes back to after consent, as the consent screen will say it. */
  redirect: string
  /** The app's settings, where a custom connector is added. */
  settings: string
  settingsUrl: string
  /** The clicks, in order; `**bold**` marks what to click. */
  steps: string[]
  plan: string
  unverified?: string
  /** True one click: only from a directory listing, which Docket does not have yet. */
  oneClick: string | null
  /** Where a standing custom instruction goes. */
  instructionsWhere: string
}

export interface CodingTool {
  label: string
  where: string
  redirect: string
  /** The command that connects it, for someone who would rather run it themselves. */
  cmd: (mcp: string) => string
  after: string
  hooksFile: string
  /** `docket capture --agent`. */
  captureAgent: 'claude-code' | 'codex' | 'grok-build' | 'muse-code'
  unverified?: string
}

export interface Agent {
  id: AgentId
  name: string
  maker: string
  color: string
  letter: string
  app: ChatApp
  tool: CodingTool
}

export const AGENTS: readonly Agent[] = [
  {
    id: 'claude',
    name: 'Claude',
    maker: 'Anthropic',
    color: '#c96442',
    letter: 'C',
    app: {
      label: 'Claude',
      where: 'claude.ai, desktop or phone',
      redirect: 'claude.ai',
      settings: 'Settings › Connectors',
      settingsUrl: 'https://claude.ai/settings/connectors',
      steps: ['Open **Settings › Connectors** in Claude', 'Click **Add custom connector**', 'Name it **Docket** and paste the address', 'Click **Add**, then **Connect**'],
      plan: 'Works on every Claude plan. Free plans get one custom connector.',
      oneClick: 'Once Docket is listed in Claude’s connector directory',
      instructionsWhere: 'Settings › Profile › personal preferences',
    },
    tool: {
      label: 'Claude Code',
      where: 'in your terminal',
      redirect: 'localhost (this computer)',
      cmd: (mcp) => `claude mcp add --transport http --scope user docket ${mcp}`,
      after: 'Then type /mcp, pick docket and choose Authenticate.',
      hooksFile: '~/.claude/settings.json',
      captureAgent: 'claude-code',
    },
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    maker: 'OpenAI',
    color: '#10a37f',
    letter: 'G',
    app: {
      label: 'ChatGPT',
      where: 'chatgpt.com, desktop or phone',
      redirect: 'chatgpt.com',
      settings: 'Settings › Apps',
      settingsUrl: 'https://chatgpt.com/#settings',
      steps: [
        'Open **Settings › Apps** in ChatGPT',
        'Click **Create app** (some plans: turn on **Developer mode** first, under Advanced)',
        'Name it **Docket**, paste the address, sign-in: **OAuth**',
        'Click **Create**, then turn Docket on in a new chat',
      ],
      plan: 'Which plans can add their own apps, and whether those apps can write, keeps changing.',
      unverified: 'ChatGPT’s menu names and plan rules',
      oneClick: 'Once Docket is published in ChatGPT’s app directory',
      instructionsWhere: 'Settings › Personalization › Custom instructions',
    },
    tool: {
      label: 'Codex',
      where: 'in your terminal',
      redirect: 'localhost (this computer)',
      cmd: (mcp) => `codex mcp add docket --url ${mcp} && codex mcp login docket`,
      after: 'Codex opens your browser to sign in.',
      hooksFile: '~/.codex/hooks.json',
      captureAgent: 'codex',
    },
  },
  {
    id: 'grok',
    name: 'Grok',
    maker: 'xAI',
    color: '#1d1d1b',
    letter: 'X',
    app: {
      label: 'Grok',
      where: 'grok.com or the Grok app',
      redirect: 'grok.com',
      settings: 'grok.com/connectors',
      settingsUrl: 'https://grok.com/connectors',
      steps: ['Go to **grok.com/connectors**', 'Click **New connector**, then **Custom**', 'Paste the address', 'Sign in when Grok asks'],
      plan: 'Custom connectors are on paid Grok plans.',
      unverified: 'Grok’s connector steps and plans',
      oneClick: null,
      instructionsWhere: 'Settings › Customize › custom instructions',
    },
    tool: {
      label: 'Grok Build',
      where: 'in your terminal',
      redirect: 'localhost (this computer)',
      cmd: (mcp) => `grok mcp add --transport http docket ${mcp}`,
      after: 'Grok Build opens your browser to sign in.',
      hooksFile: '~/.grok/hooks/',
      captureAgent: 'grok-build',
      unverified: 'Grok Build’s command and hook location',
    },
  },
  {
    id: 'muse',
    name: 'Muse',
    maker: 'Meta',
    color: '#0866ff',
    letter: 'M',
    app: {
      label: 'Muse',
      where: 'the Muse app or meta.ai',
      redirect: 'meta.ai',
      settings: 'Settings › Connectors',
      settingsUrl: 'https://www.meta.ai/',
      steps: ['Open **Settings › Connectors** in Muse', 'Choose **Add custom connector**', 'Paste the address', 'Sign in when Muse asks'],
      plan: 'Muse’s connector screen is new, and its steps may differ a little.',
      unverified: 'Muse’s connector steps',
      oneClick: null,
      instructionsWhere: 'Muse’s memory or instructions settings',
    },
    tool: {
      label: 'Muse Code',
      where: 'in your terminal',
      redirect: 'localhost (this computer)',
      cmd: (mcp) => `muse mcp add docket ${mcp} && muse mcp login docket`,
      after: 'Muse Code opens your browser to sign in.',
      hooksFile: '~/.config/muse/settings.json',
      captureAgent: 'muse-code',
      unverified: 'Muse Code’s commands',
    },
  },
]

export const agentOf = (id: string | null | undefined): Agent => AGENTS.find((agent) => agent.id === id) ?? AGENTS[0]!
export const surfaceOf = (value: string | null | undefined): Surface => (value === 'app' ? 'app' : 'tool')

/** The one line a person pastes into any assistant: it follows this server's AGENTS.md. */
export const oneLine = (host: string) => `Set up Docket using ${host}/AGENTS.md`

/** What a chat app is told once, in its own custom instructions, since it cannot capture in the background. */
export const STANDING_INSTRUCTION =
  'You’re connected to my Docket ("me"). Before answering about my people, plans, preferences or past decisions, search it. ' +
  'When I tell you something worth keeping, save it with docket_remember, saying where it came from. Never save passwords, keys or ' +
  'card numbers. Near the end of a useful chat, offer once to save what we figured out.'

/** Things to say to an assistant once it is connected, to see Docket fill. */
export const TRY_SAYING = [
  'Remember that I’m vegetarian and allergic to peanuts.',
  'My sister’s birthday is 14 March. Remind me to plan something.',
  'We decided to move the garden project to spring; it’s too wet now.',
] as const

/** A step's choices in the address, so a reload or a shared link keeps them. */
export function choiceQuery(agent: AgentId, surface: Surface, extra: Record<string, string> = {}): string {
  return `?${new URLSearchParams({ agent, surface, ...extra })}`
}

/** `**bold**` in a step, as text and emphasis, for a template to draw without HTML. */
export function boldParts(text: string): { text: string; bold: boolean }[] {
  return text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part) => (part.startsWith('**') ? { text: part.slice(2, -2), bold: true } : { text: part, bold: false }))
}

/** The capture command a hook runs, for one tool and event. */
export const captureCommand = (tool: CodingTool, event: 'post-tool' | 'session-end') => `npx -y @chrisjowen/docket@0.17.0 capture --event ${event} --agent ${tool.captureAgent}`

/** The two capture hooks for a tool, as its hooks file takes them (AGENTS.md step 6 says the same). */
export function captureHooks(tool: CodingTool): string {
  const hook = (event: 'post-tool' | 'session-end', extra = '') => `[{ "hooks": [{ "type": "command", "command": "${captureCommand(tool, event)}"${extra} }] }]`
  switch (tool.captureAgent) {
    case 'claude-code':
      return `{\n  "hooks": {\n    "PostToolUse": ${hook('post-tool', ', "async": true')},\n    "SessionEnd":  ${hook('session-end')}\n  }\n}`
    case 'codex':
      return `{\n  "PostToolUse": ${hook('post-tool')},\n  "SessionEnd":  ${hook('session-end', ', "timeout": 3')}\n}`
    default:
      return `after a tool runs:    ${captureCommand(tool, 'post-tool')}\nwhen a session ends:  ${captureCommand(tool, 'session-end')}`
  }
}
