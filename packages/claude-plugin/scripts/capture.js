#!/usr/bin/env node
// PostToolUse and SessionEnd hook: automatic capture into Docket Cloud.
//
//   node capture.js <post-tool|session-end>
//
// Off until the person turns it on with DOCKET_CAPTURE=cloud (set when they say
// yes to their assistant asking). Then, when the repository has no `.docket/` -
// so the local review (review.js) has nothing to write into - and the MCP
// server named `docket` Claude Code uses here is Docket's personal address,
// `https://<host>/mcp`, this hands the hook's JSON to
// `docket capture --event <event> --agent claude-code`, which reviews the
// session in the background with a headless `claude -p` and saves what is
// worth keeping into the person's own Me docket through that server. A team
// account's or a single docket's address is never captured into. The CLI is
// started detached, so the hook returns at once even while npx fetches it.

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { NPX_COMMAND } = require("./cli.js");
const { canonicalPath, isRunning, projectRoot, readJson } = require("./common.js");

const EVENTS = ["post-tool", "session-end"];
const AGENT = "claude-code";

/** Mirrors `docket capture`'s threshold, so most tool calls never start the CLI. */
const CAPTURE_LINES = 200;

/** The CLI's capture directory: `$DOCKET_CACHE_DIR/capture`, by default `~/.cache/docket/capture`. */
function captureDir(env = process.env) {
  return path.join(env.DOCKET_CACHE_DIR || path.join(os.homedir(), ".cache", "docket"), "capture");
}

/** The CLI's file stem for a session's state, pending runner and log. Must match `docket capture`. */
function sessionBase(input, env = process.env) {
  const transcript = input.transcript_path;
  const raw = typeof input.session_id === "string" && input.session_id ? input.session_id : path.basename(transcript, path.extname(transcript));
  const session = raw.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "session";
  return path.join(captureDir(env), `${AGENT}-${session}`);
}

/** Whether an MCP server is Docket's personal address: a URL whose path is the bare `/mcp`. */
function isPersonal(server) {
  if (!server || typeof server !== "object" || typeof server.url !== "string") return false;
  try {
    const url = new URL(server.url);
    return (url.protocol === "https:" || url.protocol === "http:") && url.pathname.replace(/\/+$/, "") === "/mcp";
  } catch {
    return false;
  }
}

/** Claude Code's user config: `~/.claude.json`, or under `CLAUDE_CONFIG_DIR` when that is set. */
function claudeConfigFiles(env = process.env) {
  const files = [path.join(os.homedir(), ".claude.json")];
  if (env.CLAUDE_CONFIG_DIR) files.unshift(path.join(env.CLAUDE_CONFIG_DIR, ".claude.json"));
  return files;
}

/**
 * The MCP server named `docket` Claude Code uses in this project, by its own
 * precedence: local scope (`projects[<root>].mcpServers` in ~/.claude.json),
 * then project scope (the project's `.mcp.json`), then user scope
 * (`mcpServers` in ~/.claude.json).
 */
function docketServer(root, env = process.env) {
  const roots = [...new Set([root, canonicalPath(root)])];
  const configs = claudeConfigFiles(env)
    .map((file) => readJson(file, null))
    .filter((config) => config && typeof config === "object");
  for (const config of configs) {
    const projects = config.projects || {};
    for (const key of roots) {
      const servers = projects[key] && projects[key].mcpServers;
      if (servers && servers.docket) return servers.docket;
    }
  }
  const project = readJson(path.join(root, ".mcp.json"), null);
  if (project && project.mcpServers && project.mcpServers.docket) return project.mcpServers.docket;
  for (const config of configs) {
    if (config.mcpServers && config.mcpServers.docket) return config.mcpServers.docket;
  }
  return null;
}

/** Whether the `docket` server Claude Code uses here is Docket's personal address. */
function personalDocketConnected(root, env = process.env) {
  return isPersonal(docketServer(root, env));
}

/** Lines in a JSONL file. Each entry ends with a newline, so count those. */
function countLines(text) {
  let lines = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lines += 1;
  return lines;
}

/**
 * Whether a post-tool review could be due, by the CLI's own state: enough
 * unreviewed lines and no review of the session pending. The CLI decides; this
 * only spares starting it after every tool call.
 */
function postToolDue(input, env = process.env) {
  let text;
  try {
    text = fs.readFileSync(input.transcript_path, "utf8");
  } catch {
    return false;
  }
  const base = sessionBase(input, env);
  const lines = countLines(text);
  const reviewed = Math.min(Number(readJson(`${base}.json`, {}).lines) || 0, lines);
  if (lines - reviewed < CAPTURE_LINES) return false;
  return !isRunning(readJson(`${base}.pending`, {}).pid);
}

/** Whether this hook run hands the session to `docket capture`, and why not when it does not. */
function decide(event, input, env = process.env) {
  if (!EVENTS.includes(event)) return { run: false, reason: "unknown event" };
  const mode = (env.DOCKET_CAPTURE || "").toLowerCase();
  if (mode !== "cloud") return { run: false, reason: mode === "off" ? "capture is off" : "capture is not turned on" };
  if (env.DOCKET_CAPTURE_RUNNING || env.DOCKET_REVIEW) return { run: false, reason: "inside a review" };
  if (!input || typeof input.transcript_path !== "string" || !input.transcript_path) return { run: false, reason: "no transcript" };
  const root = projectRoot(input);
  if (fs.existsSync(path.join(root, ".docket"))) return { run: false, reason: "the local review covers this repository" };
  if (!personalDocketConnected(root, env)) return { run: false, reason: "Docket is not connected at its personal /mcp address" };
  if (event === "post-tool" && !postToolDue(input, env)) return { run: false, reason: "no review due" };
  return { run: true, root };
}

/**
 * Starts `docket capture` detached, with the hook's JSON on its stdin. Always
 * the pinned release: an installed `docket` may predate `capture`.
 */
function startCapture(event, raw, input, root, env = process.env) {
  const [command, args] = NPX_COMMAND;
  let log = "ignore";
  try {
    fs.mkdirSync(captureDir(env), { recursive: true });
    log = fs.openSync(`${sessionBase(input, env)}.log`, "a");
  } catch {}
  const child = spawn(command, [...args, "capture", "--event", event, "--agent", AGENT], {
    cwd: root,
    detached: true,
    stdio: ["pipe", "ignore", log],
    env,
    shell: process.platform === "win32",
  });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stdin.end(raw);
  child.unref();
  if (typeof log === "number") fs.closeSync(log);
}

function main() {
  const event = process.argv[2];
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {}
  let input = {};
  try {
    input = JSON.parse(raw || "{}");
  } catch {}
  const decision = decide(event, input);
  if (decision.run) startCapture(event, raw, input, decision.root);
}

if (require.main === module) {
  try {
    main();
  } catch {}
} else {
  module.exports = { captureDir, decide, personalDocketConnected, postToolDue, sessionBase };
}
