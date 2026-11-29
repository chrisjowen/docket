import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { isatty } from 'node:tty'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/*
 * `docket capture`: automatic capture into Docket from a coding agent's hooks.
 *
 * A hook runs `docket capture --event <post-tool|session-end> --agent <agent>`
 * with the hook's JSON on stdin. This only decides whether the part of the
 * session no review has seen yet is worth a review, and if so starts a
 * detached runner (`capture-runner.js`) and returns: Codex gives a SessionEnd
 * hook three seconds. The runner drives the agent's own headless mode over the
 * transcript, which reads it and saves what is worth keeping through the
 * Docket MCP server the user already connected. The transcript itself never
 * goes to Docket.
 *
 * Batching follows the Claude Code plugin's local reviews
 * (packages/claude-plugin/scripts/review.js): per agent and session, a state
 * file holds how many transcript lines were reviewed, a pending file the pid
 * of the runner queued or running, and a log everything this writes.
 *
 * A hook run never fails and never prints: every outcome exits 0 with stdout
 * untouched, and what happened goes to the log.
 */

export const CAPTURE_EVENTS = ['post-tool', 'session-end'] as const
export type CaptureEvent = (typeof CAPTURE_EVENTS)[number]

export const CAPTURE_AGENTS = ['claude-code', 'codex', 'grok-build', 'muse-code'] as const
export type CaptureAgent = (typeof CAPTURE_AGENTS)[number]

/** The docket the review saves into unless `--docket` names another. */
export const DEFAULT_CAPTURE_DOCKET = 'me'

/** Unreviewed transcript lines that make a post-tool hook start a review. `DOCKET_CAPTURE_LINES` overrides it. */
export const DEFAULT_CAPTURE_LINES = 200

/** Claude Code's model for the review unless `DOCKET_CAPTURE_MODEL` names another. */
export const DEFAULT_CLAUDE_CAPTURE_MODEL = 'haiku'

/** Set for the headless agent, so its own hooks' `docket capture` does nothing. */
export const CAPTURE_RUNNING_ENV = 'DOCKET_CAPTURE_RUNNING'
/** `off` turns capture off. */
export const CAPTURE_SWITCH_ENV = 'DOCKET_CAPTURE'
/** How the hook passes the job to the detached runner. */
export const CAPTURE_JOB_ENV = 'DOCKET_CAPTURE_JOB'

/** The Docket MCP tools the review may call: the MCP server is named `docket`. */
export const CAPTURE_MCP_TOOLS = [
  'docket_list',
  'docket_ontology',
  'docket_search',
  'docket_get',
  'docket_remember',
  'docket_add_evidence',
  'docket_update_notes',
  'docket_supersede'
] as const

type Env = Record<string, string | undefined>

export interface CaptureJob {
  agent: CaptureAgent
  event: CaptureEvent
  docket: string
  transcript: string
  session: string
  /** Where the agent runs: the session's directory, so it finds the same MCP configuration. */
  cwd: string
  /** Lines already reviewed; the review covers lines from+1..to. */
  from: number
  to: number
  date: string
  stateFile: string
  pendingFile: string
  lockFile: string
  logFile: string
}

/** One agent's headless command line for a prompt. */
export interface AgentCommand {
  command: string
  args: string[]
}

/**
 * How each agent runs headless. The one place to correct when a vendor's flags
 * differ: Grok Build's and Muse Code's are unverified.
 */
export const AGENT_COMMANDS: Record<CaptureAgent, (prompt: string, env: Env) => AgentCommand> = {
  'claude-code': (prompt, env) => ({
    command: 'claude',
    args: [
      '-p',
      prompt,
      '--model',
      env.DOCKET_CAPTURE_MODEL || DEFAULT_CLAUDE_CAPTURE_MODEL,
      '--no-session-persistence',
      // No hooks: the reviewer's own would review the reviewer.
      '--settings',
      JSON.stringify({ disableAllHooks: true }),
      '--permission-mode',
      'dontAsk',
      '--allowedTools',
      'Read',
      ...CAPTURE_MCP_TOOLS.map((tool) => `mcp__docket__${tool}`)
    ]
  }),
  // `codex exec` is non-interactive; the read-only sandbox keeps it from editing files.
  codex: (prompt) => ({ command: 'codex', args: ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', prompt] }),
  'grok-build': (prompt) => ({ command: 'grok', args: ['-p', prompt] }),
  'muse-code': (prompt) => ({ command: 'muse', args: ['-p', prompt] })
}

export function agentCommand(agent: CaptureAgent, prompt: string, env: Env = process.env): AgentCommand {
  return AGENT_COMMANDS[agent](prompt, env)
}

/** The prompt the headless agent gets for lines from+1..to of the job's transcript. */
export function capturePrompt(job: Pick<CaptureJob, 'docket' | 'transcript' | 'to' | 'date'>, from: number): string {
  const docket = JSON.stringify(job.docket)
  return `You are reviewing part of a coding session to keep the user's Docket up to date. Docket is the user's memory that their AI can check. It is reached through the MCP server named \`docket\`, which is already connected. Pass docket: ${docket} to every Docket tool you call.

The session transcript is at:
${job.transcript}

Read only lines ${from + 1} to ${job.to}; earlier lines were already reviewed. Read them in chunks of about 100 lines. Read no other file.

Look for what is worth remembering about the user:
- people, and how they relate to the user
- preferences and routines
- projects, goals and commitments, with their dates
- decisions, and the reasons for them
- anything the user said to remember

First call docket_ontology once, in docket ${docket}, to see the types of record and the evidence it accepts; write only those. Then, for each subject, call docket_search in docket ${docket}: it may already be there.

Then save what is worth keeping with docket_remember in docket ${docket}, written as a few clear sentences. Give each piece evidence: for something the user said, leave the evidence's source out (the user is the source) and quote what they said in its note; for something seen in a file, a page or a command, say which one. Use observedAt ${job.date}.

When Docket already has it, update it rather than saving it again: add to it with docket_update_notes, confirm it with docket_add_evidence, or, when it has changed, replace it with docket_supersede.

Never save passwords, keys, tokens, card or bank numbers, and never save health, money or relationship details unless the user asked you to remember them. Never send the transcript itself to Docket, only what you write about it. Do not keep code, transient debugging details or things that only matter to this session.

Do not edit, create or delete any files, and do not run commands.

If nothing in these lines is worth keeping, say so in one line and stop.`
}

/** Where capture keeps its state, logs and locks: `$DOCKET_CACHE_DIR/capture`, by default `~/.cache/docket/capture`. */
export function captureDir(env: Env = process.env): string {
  return join(env.DOCKET_CACHE_DIR || join(homedir(), '.cache', 'docket'), 'capture')
}

/** How many unreviewed lines this event needs. Only post-tool waits for the session to grow. */
export function captureThreshold(event: CaptureEvent, env: Env = process.env): number {
  if (event === 'session-end') return 1
  const lines = Number(env.DOCKET_CAPTURE_LINES)
  return Number.isInteger(lines) && lines > 0 ? lines : DEFAULT_CAPTURE_LINES
}

/** Lines in a JSONL file. Each entry ends with a newline, so count those. */
export function countLines(text: string): number {
  let lines = 0
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lines += 1
  return lines
}

/**
 * Whether the user said anything in these Claude Code transcript lines. A
 * stretch with no prompt - a session opened and closed, or only tool calls
 * since the last review - has nothing to review.
 */
export function hasUserPrompt(lines: readonly string[]): boolean {
  return lines.some((line) => {
    let entry: { type?: unknown; isMeta?: unknown; message?: { content?: unknown } }
    try {
      entry = JSON.parse(line)
    } catch {
      return false
    }
    if (!entry || entry.type !== 'user' || entry.isMeta) return false
    const content = entry.message?.content
    if (typeof content === 'string') return content.trim() !== ''
    return Array.isArray(content) && content.some((block) => block && (block as { type?: unknown }).type === 'text')
  })
}

export function isRunning(pid: unknown): boolean {
  if (!Number.isInteger(pid) || (pid as number) <= 0) return false
  try {
    process.kill(pid as number, 0)
    return true
  } catch (cause) {
    // EPERM: alive, but owned by another user.
    return (cause as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

/** Lines of the session already reviewed, from its state file. */
export function reviewedLines(stateFile: string): number {
  const lines = readJson<{ lines?: unknown }>(stateFile, {}).lines
  return Number.isInteger(lines) && (lines as number) > 0 ? (lines as number) : 0
}

/** A hook payload, as Claude Code and Codex send it; Grok Build and Muse Code are assumed to match. */
export interface HookInput {
  transcript_path?: unknown
  session_id?: unknown
  cwd?: unknown
  hook_event_name?: unknown
}

/** The hook's JSON from stdin, or nothing when there is none (a terminal) or it is not JSON. */
export function readHookInput(fd = 0): HookInput {
  try {
    // isatty, not process.stdin: no stream that could hold the process open.
    if (isatty(fd)) return {}
    const parsed: unknown = JSON.parse(readFileSync(fd, 'utf8') || '{}')
    return parsed && typeof parsed === 'object' ? (parsed as HookInput) : {}
  } catch {
    return {}
  }
}

const safeName = (value: string): string => value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'session'

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export interface CaptureOptions {
  event: CaptureEvent
  agent: CaptureAgent
  docket?: string
}

export type CapturePlan = { review: false; reason: string; logFile?: string } | { review: true; job: CaptureJob }

/** Whether this hook run should start a review, and of what. Reads the transcript and the state; writes nothing. */
export function planCapture(input: HookInput, options: CaptureOptions, env: Env = process.env, cwd = process.cwd()): CapturePlan {
  if (env[CAPTURE_RUNNING_ENV]) return { review: false, reason: 'inside a capture review' }
  if ((env[CAPTURE_SWITCH_ENV] || '').toLowerCase() === 'off') return { review: false, reason: 'capture is off' }
  if (typeof input.transcript_path !== 'string' || input.transcript_path === '') return { review: false, reason: 'no transcript' }

  const transcript = input.transcript_path
  const dir = captureDir(env)
  const rawSession = typeof input.session_id === 'string' && input.session_id ? input.session_id : basename(transcript, extname(transcript))
  const session = safeName(rawSession)
  const base = join(dir, `${options.agent}-${session}`)
  const logFile = `${base}.log`

  let text: string
  try {
    text = readFileSync(transcript, 'utf8')
  } catch {
    return { review: false, reason: `cannot read ${transcript}` }
  }
  const lines = countLines(text)
  const stateFile = `${base}.json`
  const pendingFile = `${base}.pending`
  // A transcript shorter than what was reviewed was rewritten; review it from where it now ends.
  const reviewed = Math.min(reviewedLines(stateFile), lines)
  const fresh = lines - reviewed

  if (fresh < captureThreshold(options.event, env)) return { review: false, reason: `${fresh} new lines`, logFile }
  if (options.event !== 'session-end' && isRunning(readJson<{ pid?: unknown }>(pendingFile, {}).pid)) {
    return { review: false, reason: 'a review of this session is pending', logFile }
  }
  if (options.agent === 'claude-code' && !hasUserPrompt(text.split('\n').slice(reviewed, lines))) {
    return { review: false, reason: `no user prompt in lines ${reviewed + 1}-${lines}`, logFile }
  }

  const sessionCwd =
    (options.agent === 'claude-code' && env.CLAUDE_PROJECT_DIR) || (typeof input.cwd === 'string' && input.cwd) || cwd
  return {
    review: true,
    job: {
      agent: options.agent,
      event: options.event,
      docket: options.docket || DEFAULT_CAPTURE_DOCKET,
      transcript,
      session: rawSession,
      cwd: isDirectory(sessionCwd) ? sessionCwd : homedir(),
      from: reviewed,
      to: lines,
      date: new Date().toISOString().slice(0, 10),
      stateFile,
      pendingFile,
      // One review of a session at a time: the session-end review waits for a post-tool one.
      lockFile: `${base}.lock`,
      logFile
    }
  }
}

/** The runner module the hook starts, next to this one once built. */
export function captureRunnerPath(): string {
  return fileURLToPath(new URL('./capture-runner.js', import.meta.url))
}

/** Starts the runner detached, its output to the log, and returns its pid. */
export type StartRunner = (job: CaptureJob, log: number, env: Env) => number | undefined

export const startDetachedRunner: StartRunner = (job, log, env) => {
  const child = spawn(process.execPath, [captureRunnerPath()], {
    cwd: job.cwd,
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...env, [CAPTURE_JOB_ENV]: JSON.stringify(job) }
  })
  child.on('error', () => {})
  child.unref()
  return child.pid
}

export interface CaptureResult {
  started: boolean
  reason?: string
  job?: CaptureJob
}

const stamp = (message: string): string => `${new Date().toISOString()} ${message}\n`

function appendLog(file: string | undefined, message: string): void {
  if (!file) return
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, stamp(message), { flag: 'a' })
  } catch {}
}

/**
 * One hook run: decides, and starts the runner when a review is due. Never
 * throws and never writes to stdout or stderr.
 */
export function capture(
  options: CaptureOptions,
  context: { input?: HookInput; env?: Env; cwd?: string; startRunner?: StartRunner } = {}
): CaptureResult {
  const env = context.env ?? process.env
  let logFile: string | undefined
  try {
    if (env[CAPTURE_RUNNING_ENV] || (env[CAPTURE_SWITCH_ENV] || '').toLowerCase() === 'off') {
      return { started: false, reason: env[CAPTURE_RUNNING_ENV] ? 'inside a capture review' : 'capture is off' }
    }
    const input = context.input ?? readHookInput()
    const plan = planCapture(input, options, env, context.cwd)
    if (!plan.review) {
      logFile = plan.logFile
      return { started: false, reason: plan.reason }
    }

    const { job } = plan
    logFile = job.logFile
    mkdirSync(captureDir(env), { recursive: true })
    const log = openSync(job.logFile, 'a')
    try {
      writeSync(log, `\n--- ${new Date().toISOString()} ${job.event}: queued lines ${job.from + 1}-${job.to} of ${job.transcript} for ${job.agent} into docket ${job.docket}\n`)
      const pid = (context.startRunner ?? startDetachedRunner)(job, log, env)
      if (pid) writeFileSync(job.pendingFile, JSON.stringify({ pid }))
    } finally {
      closeSync(log)
    }
    return { started: true, job }
  } catch (cause) {
    appendLog(logFile ?? join(captureDir(env), 'capture.log'), `capture failed: ${cause instanceof Error ? cause.stack : String(cause)}`)
    return { started: false, reason: 'failed' }
  }
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/** Exclusive create, so two runners can never both believe they hold the lock. */
function tryLock(lockFile: string): boolean {
  try {
    writeFileSync(lockFile, JSON.stringify({ pid: process.pid }), { flag: 'wx' })
    return true
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause
  }
  let held: string
  try {
    held = readFileSync(lockFile, 'utf8')
  } catch {
    return false
  }
  if (isRunning(readJson<{ pid?: unknown } | null>(lockFile, null)?.pid)) return false
  // Left by a runner that died. Remove it only if it is still the one just read.
  try {
    if (readFileSync(lockFile, 'utf8') === held) unlinkSync(lockFile)
  } catch {}
  return false
}

function unlock(lockFile: string): void {
  try {
    if (readJson<{ pid?: unknown } | null>(lockFile, null)?.pid === process.pid) unlinkSync(lockFile)
  } catch {}
}

function runAgent(command: AgentCommand, cwd: string, env: Env, log: (message: string) => void): Promise<number> {
  return new Promise((done) => {
    const child = spawn(command.command, command.args, {
      cwd,
      stdio: ['ignore', 'inherit', 'inherit'],
      env,
      shell: process.platform === 'win32'
    })
    child.on('error', (cause) => {
      log(`could not start ${command.command}: ${cause.message}`)
      done(127)
    })
    child.on('exit', (code, signal) => done(signal ? 1 : (code ?? 1)))
  })
}

export type RunOutcome = 'reviewed' | 'failed' | 'already-reviewed' | 'lock-timeout'

/**
 * Runs one review: waits its turn on the session's lock, runs the agent over
 * the lines still unreviewed, and marks them reviewed only when it exits 0. A
 * missing or failing agent leaves them for the next review of the session.
 */
export async function runCaptureJob(
  job: CaptureJob,
  options: { env?: Env; lockWaitMs?: number; lockPollMs?: number; log?: (message: string) => void } = {}
): Promise<RunOutcome> {
  const env = options.env ?? process.env
  const log = options.log ?? ((message: string) => process.stdout.write(stamp(message)))
  const lockWaitMs = options.lockWaitMs ?? (Number(env.DOCKET_CAPTURE_LOCK_WAIT_MS) || 30 * 60 * 1000)
  const lockPollMs = options.lockPollMs ?? (Number(env.DOCKET_CAPTURE_LOCK_POLL_MS) || 5000)

  const deadline = Date.now() + lockWaitMs
  while (!tryLock(job.lockFile)) {
    if (Date.now() > deadline) {
      log('another review of this session held the lock for too long; skipped')
      return 'lock-timeout'
    }
    await sleep(lockPollMs)
  }

  try {
    // A review of this session may have finished while this one waited.
    const from = Math.max(job.from, reviewedLines(job.stateFile))
    if (from >= job.to) {
      log('already reviewed')
      return 'already-reviewed'
    }

    const command = agentCommand(job.agent, capturePrompt(job, from), env)
    const agentEnv: Env = { ...env, [CAPTURE_RUNNING_ENV]: '1' }
    delete agentEnv[CAPTURE_JOB_ENV]
    log(`reviewing lines ${from + 1}-${job.to} with ${command.command}`)
    const code = await runAgent(command, existsSync(job.cwd) ? job.cwd : homedir(), agentEnv, log)
    if (code === 0) {
      writeFileSync(job.stateFile, JSON.stringify({ lines: job.to }))
      log(`reviewed lines ${from + 1}-${job.to}`)
      return 'reviewed'
    }
    log(`${command.command} exited with ${code}; lines ${from + 1}-${job.to} stay unreviewed`)
    return 'failed'
  } finally {
    unlock(job.lockFile)
  }
}

/** Removes the session's pending file if it still names this runner. */
export function clearPending(pendingFile: string, pid = process.pid): void {
  try {
    if (readJson<{ pid?: unknown } | null>(pendingFile, null)?.pid === pid) unlinkSync(pendingFile)
  } catch {}
}
