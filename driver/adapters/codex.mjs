// ONW2 reference adapter: codex exec (blueprint §10, decision #4).
//
// Contract: spawnWindow({prompt, cwd, sandbox, outputSchemaPath, resumeSessionId,
// model, timeoutMs, logPath}) → {ok, exitCode, lastMessage, lastJson, sessionId,
// usage, durationMs, timedOut}
//
// - Prompt goes via stdin ("-") — no ARG_MAX/quoting hazards.
// - --json JSONL events parsed defensively (non-JSON lines skipped).
//   Observed shapes (codex-cli 0.137.0, live-verified):
//     {"type":"thread.started","thread_id":"..."}
//     {"type":"item.completed","item":{"type":"agent_message","text":"..."}}
//     {"type":"turn.completed","usage":{"input_tokens":N,"cached_input_tokens":N,"output_tokens":N,...}}
// - usage is summed across turn.completed events of THIS invocation.
// - -C <cwd> is always explicit (codex may otherwise re-resolve the workdir).
// - The builder window gets sandbox=workspace-write rooted at the worktree;
//   frame/map/prove windows get read-only — their artifacts come back as the
//   final message and are written to disk by the driver, not the agent.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { atomicWriteFile, ensureDir, killProcessTree, win32SpawnArgs } from "../util.mjs";
import { extractJson } from "../recorder.mjs";

export const ADAPTER_NAME = "codex-exec";

// `codex exec resume` accepts a NARROWER flag set than `codex exec`
// (measured live, codex-cli 0.137.0: --color/-C/-s are rejected with exit 2;
// cwd and sandbox are restored from the resumed session itself). Keep this a
// pure function — the flag-set mismatch burned a live run once already.
function tomlString(value) {
  return JSON.stringify(String(value));
}

function tomlArray(values) {
  return `[${values.map((v) => tomlString(v)).join(", ")}]`;
}

function tomlInlineTable(obj) {
  const entries = Object.entries(obj ?? {});
  return `{${entries.map(([k, v]) => `${k}=${tomlString(v)}`).join(", ")}}`;
}

function pushMcpConfigArgs(argv, mcpServers = []) {
  for (const server of mcpServers) {
    if (!server?.name || !server?.command) continue;
    const prefix = `mcp_servers.${server.name}`;
    argv.push("-c", `${prefix}.command=${tomlString(server.command)}`);
    argv.push("-c", `${prefix}.args=${tomlArray(server.args ?? [])}`);
    if (server.env && Object.keys(server.env).length) {
      argv.push("-c", `${prefix}.env=${tomlInlineTable(server.env)}`);
    }
  }
}

export function buildArgv({ resumeSessionId, cwd, sandbox, lastMsgPath, outputSchemaPath, model, mcpServers = [] }) {
  const argv = ["exec"];
  if (resumeSessionId) {
    argv.push("resume", resumeSessionId, "--json", "--skip-git-repo-check", "-o", lastMsgPath);
  } else {
    argv.push("--json", "--color", "never", "-C", cwd);
    // sandbox "bypass": drop the OS sandbox entirely. This is the ONLY codex mode
    // that lets the sandboxed builder spawn child processes — on Windows the
    // `workspace-write` restricted token blocks the spawn vitest needs for esbuild
    // (EPERM -4048). The trust boundary is NOT the OS sandbox but the worktree +
    // diff guard + per-spawn framework-pin re-verify (recorder.mjs) — the same
    // posture the claude adapter already runs P4 under. Only the builder window
    // ever passes "bypass" (policy.windows.builder_sandbox); read-only/
    // workspace-write windows are unaffected. Resume inherits the session sandbox.
    if (sandbox === "bypass") argv.push("--dangerously-bypass-approvals-and-sandbox");
    else argv.push("-s", sandbox);
    argv.push("--skip-git-repo-check", "-o", lastMsgPath);
    pushMcpConfigArgs(argv, mcpServers);
  }
  if (outputSchemaPath) argv.push("--output-schema", outputSchemaPath);
  if (model) argv.push("-m", model);
  argv.push("-");
  return argv;
}

export function spawnWindow({
  prompt,
  cwd,
  sandbox = "read-only",
  outputSchemaPath = null,
  resumeSessionId = null,
  model = null,
  timeoutMs = 1_800_000,
  logPath = null,
  mcpServers = [],
  binary = process.env.ONW_CODEX_BIN || "codex",
}) {
  const scratch = mkdtempSync(join(tmpdir(), "onw-codex-"));
  const lastMsgPath = join(scratch, "last-message.txt");
  const argv = buildArgv({ resumeSessionId, cwd, sandbox, lastMsgPath, outputSchemaPath, model, mcpServers: resumeSessionId ? [] : mcpServers });

  return new Promise((resolve) => {
    const started = Date.now();
    // win32: `codex` is a .cmd shim — route through cmd.exe with quoted argv
    // (argv carries paths: -C <cwd>, -o <lastMsgPath>, --output-schema <path>).
    const sp = win32SpawnArgs(binary, argv);
    const child = spawn(sp.command, sp.args, { cwd, stdio: ["pipe", "pipe", "pipe"], shell: sp.shell, windowsHide: true });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);

    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.stdin.write(prompt);
    child.stdin.end();

    child.on("error", (err) => {
      clearTimeout(timer);
      finish(125, `spawn error: ${err}`);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish(typeof code === "number" ? code : (timedOut ? 124 : 125), null);
    });

    function finish(exitCode, spawnErr) {
      const durationMs = Date.now() - started;
      const events = [];
      for (const line of stdout.split("\n")) {
        const t = line.trim();
        if (!t) continue;
        try {
          events.push(JSON.parse(t));
        } catch {
          // banner / non-JSON noise: skip (defensive parsing, blueprint §9)
        }
      }

      let sessionId = resumeSessionId || null;
      const usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
      let turns = 0;
      const agentMessages = [];
      for (const ev of events) {
        if (ev.type === "thread.started" && ev.thread_id) sessionId = ev.thread_id;
        if (ev.type === "session.created" && ev.session_id) sessionId = ev.session_id;
        if (ev.type === "turn.completed" && ev.usage) {
          turns += 1;
          usage.input_tokens += ev.usage.input_tokens ?? 0;
          usage.cached_input_tokens += ev.usage.cached_input_tokens ?? 0;
          usage.output_tokens += ev.usage.output_tokens ?? 0;
        }
        if (ev.type === "item.completed" && ev.item?.type === "agent_message" && ev.item.text) {
          agentMessages.push(ev.item.text);
        }
      }
      usage.turns = turns;

      let lastMessage = "";
      try {
        lastMessage = readFileSync(lastMsgPath, "utf8").trim();
      } catch {
        lastMessage = agentMessages.length ? agentMessages[agentMessages.length - 1] : "";
      }
      const lastJson = lastMessage ? extractJson(lastMessage) : null;

      if (logPath) {
        ensureDir(join(logPath, ".."));
        atomicWriteFile(
          logPath,
          [
            `# adapter: ${ADAPTER_NAME}`,
            `# argv: ${JSON.stringify([binary, ...argv])}`,
            `# cwd: ${cwd}`,
            `# exit_code: ${exitCode}${timedOut ? " (timeout)" : ""}${spawnErr ? ` (${spawnErr})` : ""}`,
            `# duration_ms: ${durationMs}`,
            `# usage: ${JSON.stringify(usage)}`,
            "",
            "## events (stdout JSONL)",
            stdout,
            "",
            "## stderr",
            stderr,
            "",
            "## last message",
            lastMessage,
          ].join("\n"),
        );
      }
      try {
        rmSync(scratch, { recursive: true, force: true });
      } catch {
        // scratch cleanup is best-effort
      }

      resolve({
        ok: exitCode === 0 && !timedOut,
        exitCode,
        timedOut,
        spawnError: spawnErr,
        sessionId,
        usage,
        lastMessage,
        lastJson,
        durationMs,
        eventsCount: events.length,
        stderrTail: stderr.split("\n").slice(-8).join("\n"),
      });
    }
  });
}

// Test hook: a stub binary can be injected with ONW_CODEX_BIN for driver tests;
// writeStubScript creates one that replays canned JSONL events.
export function writeStubScript(path, { events, lastMessage, exitCode = 0 }) {
  const script = [
    "#!/usr/bin/env node",
    "// ONW driver-test stub for codex exec (ESM: file is .mjs)",
    "import { writeFileSync } from 'node:fs';",
    `const events = ${JSON.stringify(events)};`,
    `const lastMessage = ${JSON.stringify(lastMessage)};`,
    "const oIdx = process.argv.indexOf('-o');",
    "if (oIdx !== -1) writeFileSync(process.argv[oIdx + 1], lastMessage);",
    "process.stdin.resume();",
    "process.stdin.on('end', () => {",
    "  for (const e of events) console.log(JSON.stringify(e));",
    `  process.exit(${exitCode});`,
    "});",
  ].join("\n");
  if (process.platform === "win32" && path.toLowerCase().endsWith(".cmd")) {
    const jsPath = `${path}.mjs`;
    writeFileSync(jsPath, script);
    writeFileSync(path, `@echo off\r\nnode "%~dp0${basename(jsPath)}" %*\r\n`);
    return;
  }
  writeFileSync(path, script, { mode: 0o755 });
}
