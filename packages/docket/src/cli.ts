#!/usr/bin/env node
import { CAPTURE_AGENTS, CAPTURE_EVENTS, capture, type CaptureAgent, type CaptureEvent } from './commands/capture.js'

/**
 * `docket capture --event <event> --agent <agent>`, the command a hook runs
 * after every tool call, without loading the rest of the CLI. Any other
 * command line goes to program.ts.
 */
function captureCall(argv: readonly string[]): { event: CaptureEvent; agent: CaptureAgent } | null {
  if (argv[0] !== 'capture' || argv.length !== 5) return null
  const values = new Map<string, string | undefined>()
  for (let i = 1; i < argv.length; i += 2) values.set(argv[i]!, argv[i + 1])
  const event = CAPTURE_EVENTS.find((name) => name === values.get('--event'))
  const agent = CAPTURE_AGENTS.find((name) => name === values.get('--agent'))
  return event && agent ? { event, agent } : null
}

const call = captureCall(process.argv.slice(2))
if (call) {
  // A hook run never fails and never prints; what happened is in the log
  // under ~/.cache/docket/capture/.
  capture(call)
  process.exit(0)
}
await import('./program.js')
