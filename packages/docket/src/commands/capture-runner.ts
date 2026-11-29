// The detached runner `docket capture` starts (see capture.ts), with its job
// in DOCKET_CAPTURE_JOB and its output going to the session's capture log.

import { CAPTURE_JOB_ENV, clearPending, runCaptureJob, type CaptureJob } from './capture.js'

const raw = process.env[CAPTURE_JOB_ENV]
delete process.env[CAPTURE_JOB_ENV]

if (raw) {
  const job = JSON.parse(raw) as CaptureJob
  try {
    await runCaptureJob(job)
  } catch (cause) {
    process.stdout.write(`${new Date().toISOString()} capture review failed: ${cause instanceof Error ? cause.stack : String(cause)}\n`)
    process.exitCode = 1
  } finally {
    clearPending(job.pendingFile)
  }
}
