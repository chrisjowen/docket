import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  CAPTURE_MCP_TOOLS,
  agentCommand,
  capture,
  capturePrompt,
  hasUserPrompt,
  planCapture,
  runCaptureJob,
  type CaptureJob,
  type StartRunner
} from './capture.js'

let dir: string
let cache: string
let project: string
let transcript: string
let env: Record<string, string | undefined>

const USER = JSON.stringify({ type: 'user', message: { role: 'user', content: 'My sister Ana is visiting on 12 December.' } })
const TOOL = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read' }] } })
const TOOL_RESULT = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'file text' }] } })

/** A transcript of `count` lines, a user prompt first unless told otherwise. */
const writeTranscript = (count: number, options: { prompt?: boolean } = {}): void => {
  const lines = Array.from({ length: count }, (_, i) => (i === 0 && options.prompt !== false ? USER : i % 2 ? TOOL : TOOL_RESULT))
  writeFileSync(transcript, lines.map((line) => `${line}\n`).join(''))
}

const appendTranscript = (count: number, options: { prompt?: boolean } = {}): void => {
  const lines = Array.from({ length: count }, (_, i) => (i === 0 && options.prompt !== false ? USER : TOOL))
  writeFileSync(transcript, lines.map((line) => `${line}\n`).join(''), { flag: 'a' })
}

const input = (extra: Record<string, unknown> = {}) => ({
  transcript_path: transcript,
  session_id: 'sess-1',
  cwd: project,
  hook_event_name: 'PostToolUse',
  ...extra
})

const stateFile = (agent = 'claude-code', session = 'sess-1') => join(cache, 'capture', `${agent}-${session}.json`)
const pendingFile = (agent = 'claude-code', session = 'sess-1') => join(cache, 'capture', `${agent}-${session}.pending`)

beforeEach(() => {
  // Real-pathed: macOS's tmpdir is a symlink, and the agent reports its real cwd.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'docket-capture-')))
  cache = join(dir, 'cache')
  project = join(dir, 'project')
  mkdirSync(project)
  transcript = join(dir, 'transcript.jsonl')
  env = { HOME: join(dir, 'home'), DOCKET_CACHE_DIR: cache, PATH: process.env.PATH }
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('planCapture', () => {
  it('starts a post-tool review only once 200 lines are unreviewed', () => {
    writeTranscript(199)
    expect(planCapture(input(), { event: 'post-tool', agent: 'claude-code' }, env)).toMatchObject({ review: false, reason: '199 new lines' })

    writeTranscript(200)
    const plan = planCapture(input(), { event: 'post-tool', agent: 'claude-code' }, env)
    expect(plan).toMatchObject({ review: true, job: { from: 0, to: 200, cwd: project, docket: 'me', session: 'sess-1', agent: 'claude-code' } })
  })

  it('takes the post-tool threshold from DOCKET_CAPTURE_LINES', () => {
    writeTranscript(5)
    expect(planCapture(input(), { event: 'post-tool', agent: 'codex' }, { ...env, DOCKET_CAPTURE_LINES: '5' })).toMatchObject({ review: true })
    expect(planCapture(input(), { event: 'post-tool', agent: 'codex' }, { ...env, DOCKET_CAPTURE_LINES: '6' })).toMatchObject({ review: false })
  })

  it('counts only the lines after those already reviewed', () => {
    writeTranscript(300)
    mkdirSync(join(cache, 'capture'), { recursive: true })
    writeFileSync(stateFile(), JSON.stringify({ lines: 150 }))
    expect(planCapture(input(), { event: 'post-tool', agent: 'claude-code' }, env)).toMatchObject({ review: false, reason: '150 new lines' })

    appendTranscript(50)
    expect(planCapture(input(), { event: 'post-tool', agent: 'claude-code' }, env)).toMatchObject({ review: true, job: { from: 150, to: 350 } })
  })

  it('reviews whatever is left at session end, even one line', () => {
    writeTranscript(1)
    expect(planCapture(input(), { event: 'session-end', agent: 'claude-code' }, env)).toMatchObject({ review: true, job: { from: 0, to: 1 } })

    mkdirSync(join(cache, 'capture'), { recursive: true })
    writeFileSync(stateFile(), JSON.stringify({ lines: 1 }))
    expect(planCapture(input(), { event: 'session-end', agent: 'claude-code' }, env)).toMatchObject({ review: false, reason: '0 new lines' })
  })

  it('skips post-tool while a review of the session is pending, but not session end', () => {
    writeTranscript(250)
    mkdirSync(join(cache, 'capture'), { recursive: true })
    writeFileSync(pendingFile(), JSON.stringify({ pid: process.pid }))
    expect(planCapture(input(), { event: 'post-tool', agent: 'claude-code' }, env)).toMatchObject({
      review: false,
      reason: 'a review of this session is pending'
    })
    expect(planCapture(input(), { event: 'session-end', agent: 'claude-code' }, env)).toMatchObject({ review: true })

    // A pending file left by a runner that died does not block.
    writeFileSync(pendingFile(), JSON.stringify({ pid: 2 ** 22 + 12345 }))
    expect(planCapture(input(), { event: 'post-tool', agent: 'claude-code' }, env)).toMatchObject({ review: true })
  })

  it('skips a Claude Code stretch with no user prompt, but is lenient with other agents', () => {
    writeTranscript(250, { prompt: false })
    expect(planCapture(input(), { event: 'session-end', agent: 'claude-code' }, env)).toMatchObject({ review: false })
    expect(planCapture(input(), { event: 'session-end', agent: 'codex' }, env)).toMatchObject({ review: true })
    expect(planCapture(input(), { event: 'session-end', agent: 'grok-build' }, env)).toMatchObject({ review: true })
  })

  it('does nothing without a readable transcript', () => {
    expect(planCapture({}, { event: 'session-end', agent: 'claude-code' }, env)).toMatchObject({ review: false, reason: 'no transcript' })
    expect(planCapture(input(), { event: 'session-end', agent: 'claude-code' }, env)).toMatchObject({ review: false })
  })

  it('keeps state per agent and session, and names a session without an id after its transcript', () => {
    writeTranscript(3)
    const plan = planCapture(input({ session_id: undefined }), { event: 'session-end', agent: 'muse-code' }, env)
    expect(plan).toMatchObject({ review: true, job: { session: 'transcript', stateFile: join(cache, 'capture', 'muse-code-transcript.json') } })
  })

  it('runs Claude Code in the project directory rather than wherever the session cd-ed to', () => {
    writeTranscript(1)
    const sub = join(project, 'sub')
    mkdirSync(sub)
    const plan = planCapture(input({ cwd: sub }), { event: 'session-end', agent: 'claude-code' }, { ...env, CLAUDE_PROJECT_DIR: project })
    expect(plan).toMatchObject({ job: { cwd: project } })
    expect(planCapture(input({ cwd: sub }), { event: 'session-end', agent: 'codex' }, env)).toMatchObject({ job: { cwd: sub } })
  })
})

describe('capture', () => {
  const recordingRunner = () => {
    const started: CaptureJob[] = []
    const startRunner: StartRunner = (job) => {
      started.push(job)
      return process.pid
    }
    return { started, startRunner }
  }

  it('starts the runner, records it as pending and logs the review', () => {
    writeTranscript(10)
    const { started, startRunner } = recordingRunner()
    const result = capture({ event: 'session-end', agent: 'codex', docket: 'work' }, { input: input(), env, startRunner })
    expect(result.started).toBe(true)
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({ agent: 'codex', docket: 'work', from: 0, to: 10, transcript })
    expect(JSON.parse(readFileSync(pendingFile('codex'), 'utf8'))).toEqual({ pid: process.pid })
    expect(readFileSync(join(cache, 'capture', 'codex-sess-1.log'), 'utf8')).toContain('session-end: queued lines 1-10')
  })

  it('does nothing inside a capture review: the recursion guard', () => {
    writeTranscript(300)
    const { started, startRunner } = recordingRunner()
    const result = capture({ event: 'session-end', agent: 'claude-code' }, { input: input(), env: { ...env, DOCKET_CAPTURE_RUNNING: '1' }, startRunner })
    expect(result).toMatchObject({ started: false, reason: 'inside a capture review' })
    expect(started).toHaveLength(0)
    expect(existsSync(join(cache, 'capture'))).toBe(false)
  })

  it('does nothing when DOCKET_CAPTURE=off', () => {
    writeTranscript(300)
    const { started, startRunner } = recordingRunner()
    const result = capture({ event: 'session-end', agent: 'claude-code' }, { input: input(), env: { ...env, DOCKET_CAPTURE: 'off' }, startRunner })
    expect(result).toMatchObject({ started: false, reason: 'capture is off' })
    expect(started).toHaveLength(0)
  })

  it('never throws, even when the runner cannot start', () => {
    writeTranscript(3)
    const result = capture(
      { event: 'session-end', agent: 'claude-code' },
      {
        input: input(),
        env,
        startRunner: () => {
          throw new Error('boom')
        }
      }
    )
    expect(result).toMatchObject({ started: false, reason: 'failed' })
    expect(readFileSync(join(cache, 'capture', 'claude-code-sess-1.log'), 'utf8')).toContain('capture failed: Error: boom')
  })
})

describe('agent command lines', () => {
  it('runs Claude Code headless on haiku, without hooks, limited to Read and the Docket tools', () => {
    expect(agentCommand('claude-code', 'PROMPT', {})).toEqual({
      command: 'claude',
      args: [
        '-p',
        'PROMPT',
        '--model',
        'haiku',
        '--no-session-persistence',
        '--settings',
        '{"disableAllHooks":true}',
        '--permission-mode',
        'dontAsk',
        '--allowedTools',
        'Read',
        'mcp__docket__docket_list',
        'mcp__docket__docket_ontology',
        'mcp__docket__docket_search',
        'mcp__docket__docket_get',
        'mcp__docket__docket_remember',
        'mcp__docket__docket_add_evidence',
        'mcp__docket__docket_update_notes',
        'mcp__docket__docket_supersede'
      ]
    })
    expect(agentCommand('claude-code', 'PROMPT', { DOCKET_CAPTURE_MODEL: 'sonnet' }).args).toContain('sonnet')
    expect(CAPTURE_MCP_TOOLS).toHaveLength(8)
  })

  it('runs Codex, Grok Build and Muse Code headless', () => {
    expect(agentCommand('codex', 'PROMPT', {})).toEqual({ command: 'codex', args: ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', 'PROMPT'] })
    expect(agentCommand('grok-build', 'PROMPT', {})).toEqual({ command: 'grok', args: ['-p', 'PROMPT'] })
    expect(agentCommand('muse-code', 'PROMPT', {})).toEqual({ command: 'muse', args: ['-p', 'PROMPT'] })
  })

  it('asks for the unreviewed lines, a search first, and saves into the chosen docket', () => {
    const prompt = capturePrompt({ docket: 'work', transcript: '/t.jsonl', to: 420, date: '2026-11-29' }, 200)
    expect(prompt).toContain('/t.jsonl')
    expect(prompt).toContain('lines 201 to 420')
    expect(prompt).toContain('docket_search in docket "work"')
    expect(prompt).toContain('docket_remember in docket "work"')
    expect(prompt).toContain('docket_supersede')
    expect(prompt).toContain('Never save passwords')
    expect(prompt).toContain('Do not edit, create or delete any files')
    expect(prompt).toContain('say so in one line and stop')
  })
})

describe('hasUserPrompt', () => {
  it('counts typed prompts, not tool results or meta entries', () => {
    expect(hasUserPrompt([USER])).toBe(true)
    expect(hasUserPrompt([TOOL, TOOL_RESULT, 'not json'])).toBe(false)
    expect(hasUserPrompt([JSON.stringify({ type: 'user', isMeta: true, message: { content: 'x' } })])).toBe(false)
    expect(hasUserPrompt([JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: 'hi' }] } })])).toBe(true)
  })
})

describe('runCaptureJob, end to end with a fake agent', () => {
  // Records its argv, cwd and the env capture sets, then exits with FAKE_EXIT.
  const FAKE_AGENT = `#!/usr/bin/env node
const fs = require('node:fs')
fs.appendFileSync(process.env.FAKE_CALLS, JSON.stringify({
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  running: process.env.DOCKET_CAPTURE_RUNNING || null,
  job: process.env.DOCKET_CAPTURE_JOB || null
}) + '\\n')
process.exit(Number(process.env.FAKE_EXIT) || 0)
`

  let bin: string
  let calls: string

  beforeEach(() => {
    bin = join(dir, 'bin')
    mkdirSync(bin)
    for (const name of ['claude', 'codex']) {
      writeFileSync(join(bin, name), FAKE_AGENT)
      chmodSync(join(bin, name), 0o755)
    }
    // The fake's `#!/usr/bin/env node` finds this node, and nothing else beside it.
    symlinkSync(process.execPath, join(bin, 'node'))
    calls = join(dir, 'calls.jsonl')
  })

  const fakeEnv = (extra: Record<string, string> = {}) => ({
    ...env,
    PATH: [bin, '/usr/bin', '/bin'].join(delimiter),
    FAKE_CALLS: calls,
    DOCKET_CAPTURE_JOB: '{"left":"over"}',
    ...extra
  })

  /** Queues a review through `capture`, then runs the job it would have handed the runner, in process. */
  const queue = (agent: 'claude-code' | 'codex', runEnv: Record<string, string | undefined>): CaptureJob => {
    let queued: CaptureJob | undefined
    capture({ event: 'session-end', agent }, { input: input(), env: runEnv, startRunner: (job) => ((queued = job), process.pid) })
    if (!queued) throw new Error('no review was queued')
    return queued
  }

  const recorded = () =>
    readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { argv: string[]; cwd: string; running: string | null; job: string | null })

  it('marks the lines reviewed when the agent exits 0', async () => {
    writeTranscript(12)
    const runEnv = fakeEnv()
    const job = queue('claude-code', runEnv)
    const log: string[] = []
    await expect(runCaptureJob(job, { env: runEnv, log: (m) => log.push(m) })).resolves.toBe('reviewed')

    const [call] = recorded()
    expect(call?.cwd).toBe(project)
    expect(call?.running).toBe('1')
    expect(call?.job).toBeNull()
    expect(call?.argv.slice(0, 1)).toEqual(['-p'])
    expect(call?.argv[1]).toContain('lines 1 to 12')
    expect(call?.argv).toContain('mcp__docket__docket_remember')
    expect(JSON.parse(readFileSync(stateFile(), 'utf8'))).toEqual({ lines: 12 })
    expect(existsSync(job.lockFile)).toBe(false)

    // The next review starts where this one ended.
    appendTranscript(3)
    const next = queue('claude-code', runEnv)
    expect(next).toMatchObject({ from: 12, to: 15 })
  })

  it('leaves the lines unreviewed when the agent fails', async () => {
    writeTranscript(12)
    const runEnv = fakeEnv({ FAKE_EXIT: '1' })
    const job = queue('codex', runEnv)
    const log: string[] = []
    await expect(runCaptureJob(job, { env: runEnv, log: (m) => log.push(m) })).resolves.toBe('failed')
    expect(recorded()[0]?.argv.slice(0, 4)).toEqual(['exec', '--skip-git-repo-check', '--sandbox', 'read-only'])
    expect(existsSync(stateFile('codex'))).toBe(false)
    expect(log.join('\n')).toContain('codex exited with 1; lines 1-12 stay unreviewed')
    expect(queue('codex', runEnv)).toMatchObject({ from: 0, to: 12 })
  })

  it('leaves the lines unreviewed when the agent is not installed', async () => {
    writeTranscript(4)
    const runEnv = fakeEnv()
    const job = queue('codex', runEnv)
    const log: string[] = []
    await expect(runCaptureJob({ ...job, agent: 'grok-build' }, { env: runEnv, log: (m) => log.push(m) })).resolves.toBe('failed')
    expect(log.join('\n')).toContain('could not start grok')
    expect(existsSync(job.stateFile)).toBe(false)
  })

  it('waits for the review holding the session lock, then skips lines it already reviewed', async () => {
    writeTranscript(12)
    const runEnv = fakeEnv()
    const job = queue('claude-code', runEnv)
    mkdirSync(join(cache, 'capture'), { recursive: true })
    writeFileSync(job.lockFile, JSON.stringify({ pid: process.pid }))
    setTimeout(() => {
      writeFileSync(stateFile(), JSON.stringify({ lines: 12 }))
      rmSync(job.lockFile)
    }, 100)
    const log: string[] = []
    await expect(runCaptureJob(job, { env: runEnv, lockPollMs: 20, log: (m) => log.push(m) })).resolves.toBe('already-reviewed')
    expect(existsSync(calls)).toBe(false)
  })

  it('gives up when the lock is held too long', async () => {
    writeTranscript(12)
    const runEnv = fakeEnv()
    const job = queue('claude-code', runEnv)
    writeFileSync(job.lockFile, JSON.stringify({ pid: process.pid }))
    await expect(runCaptureJob(job, { env: runEnv, lockWaitMs: 50, lockPollMs: 10, log: () => {} })).resolves.toBe('lock-timeout')
  })
})
