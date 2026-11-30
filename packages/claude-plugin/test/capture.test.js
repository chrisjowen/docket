const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { afterEach, describe, it } = require("node:test");
const { CLI_PACKAGE, CLI_VERSION } = require("../scripts/cli.js");
const { sandbox, transcriptLines, until } = require("./helpers.js");

const SCRIPT = "capture.js";
const SESSION = "session-1";

// An `npx` (or `docket`) that records how it was called and what it got on stdin.
const FAKE_DOCKET = `#!/usr/bin/env node
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
fs.appendFileSync(process.env.FAKE_CALLS, JSON.stringify({
  name: require("node:path").basename(process.argv[1]),
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  stdin,
}) + "\\n");
setTimeout(() => {}, Number(process.env.FAKE_SLEEP_MS) || 0);
`;

const sandboxes = [];
afterEach(() => {
  for (const box of sandboxes.splice(0)) fs.rmSync(box.dir, { recursive: true, force: true, maxRetries: 10 });
});

/** A repository with no `.docket/`, a transcript, and a fake `npx` that records its stdin. */
function setup({ lines = 3, local = false } = {}) {
  const box = sandbox();
  sandboxes.push(box);
  if (!local) fs.rmSync(path.join(box.repo, ".docket"), { recursive: true, force: true });
  const transcript = path.join(box.dir, `${SESSION}.jsonl`);
  fs.writeFileSync(transcript, transcriptLines(lines));
  fs.writeFileSync(path.join(box.dir, "bin", "npx"), FAKE_DOCKET, { mode: 0o755 });
  const input = { session_id: SESSION, transcript_path: transcript, cwd: box.repo, hook_event_name: "SessionEnd" };
  const env = (extra = {}) => box.env({ CLAUDE_PROJECT_DIR: box.repo, DOCKET_CACHE_DIR: path.join(box.home, "cache"), ...extra });
  return { box, transcript, input, env };
}

/** Docket's personal address, the one `claude mcp add --transport http --scope user docket <url>` adds from AGENTS.md. */
const PERSONAL = { type: "http", url: "https://docket.example/mcp" };

/** Connects Docket in ~/.claude.json, as `claude mcp add --transport http --scope user docket <url>` would. */
function connectUser(box, server = PERSONAL) {
  fs.writeFileSync(path.join(box.home, ".claude.json"), JSON.stringify({ mcpServers: { docket: server } }));
}

/** The opt-in the person's yes writes: `"env": { "DOCKET_CAPTURE": "cloud" }` in ~/.claude/settings.json. */
const OPTED_IN = { DOCKET_CAPTURE: "cloud" };

const docketCalls = (box) => box.readCalls().filter((call) => call.name === "docket" || call.name === "npx");

describe("capture hook", () => {
  it("hands the session to docket capture once turned on, with Docket connected at its personal /mcp address", async () => {
    const { box, input, env } = setup();
    connectUser(box);

    // The CLI takes 3 s here; the hook must be long gone by then.
    const hook = runCapture("session-end", input, env({ ...OPTED_IN, FAKE_SLEEP_MS: "3000" }));
    assert.equal(hook.status, 0);
    assert.equal(hook.stdout, "");
    assert.ok(hook.elapsedMs < 3000, `hook took ${hook.elapsedMs} ms`);
    const [call] = await until(() => docketCalls(box).length && docketCalls(box), "docket capture to be called");
    assert.equal(call.name, "npx");
    assert.deepEqual(call.argv, ["-y", `${CLI_PACKAGE}@${CLI_VERSION}`, "capture", "--event", "session-end", "--agent", "claude-code"]);
    assert.equal(call.cwd, box.repo);
    assert.deepEqual(JSON.parse(call.stdin), input);
  });

  it("detects the personal address under the project in ~/.claude.json and in the project's .mcp.json", async () => {
    const local = setup();
    fs.writeFileSync(
      path.join(local.box.home, ".claude.json"),
      JSON.stringify({ projects: { [local.box.repo]: { mcpServers: { docket: { type: "http", url: "https://x/mcp" } } } } }),
    );
    assert.equal(runCapture("session-end", local.input, local.env(OPTED_IN)).status, 0);
    await until(() => docketCalls(local.box).length, "capture for a local-scope server");

    const project = setup();
    fs.writeFileSync(path.join(project.box.repo, ".mcp.json"), JSON.stringify({ mcpServers: { docket: { url: "https://x/mcp/" } } }));
    assert.equal(runCapture("session-end", project.input, project.env(OPTED_IN)).status, 0);
    await until(() => docketCalls(project.box).length, "capture for a project-scope server");
  });

  it("captures nothing after an upgrade, for someone whose docket server is a team's, until they turn it on", async () => {
    const { box, input, env } = setup({ lines: 300 });
    connectUser(box, { type: "http", url: "https://docket.example/mcp/acme" });
    for (const event of ["post-tool", "session-end"]) assert.equal(runCapture(event, input, env()).status, 0);

    // Turned on, a team account's or a single team docket's address is still never captured into.
    for (const url of ["https://docket.example/mcp/acme", "https://docket.example/mcp/acme/work"]) {
      connectUser(box, { type: "http", url });
      for (const event of ["post-tool", "session-end"]) assert.equal(runCapture(event, input, env(OPTED_IN)).status, 0);
    }
    await new Promise((done) => setTimeout(done, 300));
    assert.deepEqual(docketCalls(box), []);
  });

  it("runs the pinned release even when the project or PATH has another docket, which may predate capture", async () => {
    const { box, input, env } = setup();
    connectUser(box);
    box.installDocket();
    const global = box.installGlobalDocket();
    assert.equal(runCapture("session-end", input, env({ ...OPTED_IN, PATH: `${global}${path.delimiter}${env().PATH}` })).status, 0);
    const [call] = await until(() => docketCalls(box).length && docketCalls(box), "npx to be called");
    await new Promise((done) => setTimeout(done, 300));
    assert.deepEqual(docketCalls(box).map((c) => c.name), ["npx"]);
    assert.deepEqual(call.argv, ["-y", `${CLI_PACKAGE}@${CLI_VERSION}`, "capture", "--event", "session-end", "--agent", "claude-code"]);
  });
});

/** Runs the hook with its event argument, as hooks.json does. */
function runCapture(event, input, env) {
  const { spawnSync } = require("node:child_process");
  const started = Date.now();
  const result = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", SCRIPT), event], {
    input: JSON.stringify(input),
    env,
    cwd: input.cwd,
    encoding: "utf8",
    timeout: 10_000,
  });
  return { ...result, elapsedMs: Date.now() - started };
}

describe("capture decisions", () => {
  const { decide } = require("../scripts/capture.js");

  /** Runs `decide` with HOME pointed at the sandbox, since it reads ~/.claude.json. */
  function decideIn(box, event, input, env) {
    const home = process.env.HOME;
    process.env.HOME = box.home;
    try {
      return decide(event, input, env);
    } finally {
      process.env.HOME = home;
    }
  }

  it("does nothing when the repository has its own .docket/: the local review covers it", () => {
    const { box, input, env } = setup({ local: true });
    connectUser(box);
    assert.deepEqual(decideIn(box, "session-end", input, env(OPTED_IN)), { run: false, reason: "the local review covers this repository" });
  });

  it("does nothing until turned on, however Docket is connected", () => {
    const { box, input, env } = setup();
    connectUser(box);
    assert.deepEqual(decideIn(box, "session-end", input, env()), { run: false, reason: "capture is not turned on" });
    assert.equal(decideIn(box, "session-end", input, env(OPTED_IN)).run, true);
  });

  it("captures only through the personal /mcp address of the docket server Claude Code uses here", () => {
    const { box, input, env } = setup();
    const notPersonal = { run: false, reason: "Docket is not connected at its personal /mcp address" };
    assert.deepEqual(decideIn(box, "session-end", input, env(OPTED_IN)), notPersonal);

    for (const server of [
      { type: "stdio", command: "docket", args: ["serve"] },
      { type: "http", url: "https://docket.example/mcp/acme" },
      { type: "http", url: "https://docket.example/mcp/acme/work" },
      { type: "http", url: "not a url" },
    ]) {
      connectUser(box, server);
      assert.deepEqual(decideIn(box, "session-end", input, env(OPTED_IN)), notPersonal, JSON.stringify(server));
    }

    // The personal address in user scope, but the project's .mcp.json names a team's: Claude Code uses the project's.
    connectUser(box);
    fs.writeFileSync(path.join(box.repo, ".mcp.json"), JSON.stringify({ mcpServers: { docket: { url: "https://docket.example/mcp/acme" } } }));
    assert.deepEqual(decideIn(box, "session-end", input, env(OPTED_IN)), notPersonal);
  });

  it("does nothing when DOCKET_CAPTURE=off, inside a review, or without a transcript", () => {
    const { box, input, env } = setup();
    connectUser(box);
    assert.equal(decideIn(box, "session-end", input, env({ DOCKET_CAPTURE: "off" })).reason, "capture is off");
    assert.equal(decideIn(box, "session-end", input, env({ ...OPTED_IN, DOCKET_CAPTURE_RUNNING: "1" })).reason, "inside a review");
    assert.equal(decideIn(box, "session-end", input, env({ ...OPTED_IN, DOCKET_REVIEW: "1" })).reason, "inside a review");
    assert.equal(decideIn(box, "session-end", { cwd: box.repo }, env(OPTED_IN)).reason, "no transcript");
    assert.equal(decideIn(box, "bogus", input, env(OPTED_IN)).reason, "unknown event");
  });

  it("starts the CLI after a tool call only once a review could be due", () => {
    const { box, input, transcript, env: base } = setup({ lines: 199 });
    const env = (extra = {}) => base({ ...OPTED_IN, ...extra });
    connectUser(box);
    assert.deepEqual(decideIn(box, "post-tool", input, env()), { run: false, reason: "no review due" });

    fs.writeFileSync(transcript, transcriptLines(200));
    assert.equal(decideIn(box, "post-tool", input, env()).run, true);

    // The CLI's own state: lines reviewed, and a review pending.
    const dir = path.join(box.home, "cache", "capture");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `claude-code-${SESSION}.pending`), JSON.stringify({ pid: process.pid }));
    assert.equal(decideIn(box, "post-tool", input, env()).run, false);
    assert.equal(decideIn(box, "session-end", input, env()).run, true, "session end always goes to the CLI");
    fs.rmSync(path.join(dir, `claude-code-${SESSION}.pending`));
    fs.writeFileSync(path.join(dir, `claude-code-${SESSION}.json`), JSON.stringify({ lines: 100 }));
    assert.equal(decideIn(box, "post-tool", input, env()).run, false);
  });

  it("does not start the CLI when nothing is due after a tool call", async () => {
    const { box, input, env } = setup({ lines: 3 });
    connectUser(box);
    const result = runCapture("post-tool", input, env(OPTED_IN));
    assert.equal(result.status, 0);
    await new Promise((done) => setTimeout(done, 300));
    assert.deepEqual(docketCalls(box), []);
  });
});
