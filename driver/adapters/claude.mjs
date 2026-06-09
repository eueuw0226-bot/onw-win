// ONW2 second adapter: claude -p (blueprint §10, B1 deliverable).
//
// Same contract as adapters/codex.mjs: spawnWindow({prompt, cwd, sandbox,
// outputSchemaPath, resumeSessionId, model, timeoutMs, logPath}) → {ok,
// exitCode, lastMessage, lastJson, sessionId, usage, durationMs, timedOut}.
//
// Live-probed facts (claude CLI 2.1.168, 2026-06-07):
// - `claude -p --output-format stream-json --verbose` emits JSONL:
//     {"type":"system","subtype":"init","session_id":"<uuid>",...}   first
//     {"type":"result","subtype":"success","is_error":false,
//      "result":"<final text>","structured_output":<obj when --json-schema>,
//      "num_turns":N,"session_id":"...","usage":{"input_tokens":N,
//      "cache_read_input_tokens":N,"cache_creation_input_tokens":N,
//      "output_tokens":N},...}                                        last
// - resume: `claude -p --resume <session-id>` accepts the SAME flag set
//   (no codex-style narrowing; verified live) and keeps the session_id.
// - structured output: --json-schema takes an INLINE schema string (codex
//   takes a file path) and the parsed object lands in result.structured_output.
// - prompt goes via stdin (no prompt argument) — no ARG_MAX/quoting hazards.
//
// Sandbox mapping — claude has no OS sandbox, so the tool surface is the
// lever and the driver's diff guard stays the actual trust boundary (it
// already is for codex workspace-write):
//   read-only        → --tools "Read,Glob,Grep"  (no Bash: without an OS
//                      sandbox a shell IS a write surface)
//   workspace-write  → --tools "Bash,Edit,Write,Read,Glob,Grep"
//                      --permission-mode bypassPermissions (headless builds
//                      can't answer prompts; isolation comes from the
//                      worktree + diff guard + protected globs)
// Plus --setting-sources "" everywhere: windows must not inherit user/project
// settings or hooks (injection-only doctrine, blueprint §7).

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile, ensureDir, killProcessTree, win32SpawnArgs } from "../util.mjs";
import { extractJson } from "../recorder.mjs";

export const ADAPTER_NAME = "claude-print";

export function buildArgv({ resumeSessionId, sandbox, schemaJson, model }) {
  const argv = ["-p", "--output-format", "stream-json", "--verbose", "--setting-sources", ""];
  if (resumeSessionId) argv.push("--resume", resumeSessionId);
  if (model) argv.push("--model", model);
  if (sandbox === "read-only") {
    argv.push("--tools", "Read,Glob,Grep");
  } else {
    argv.push("--tools", "Bash,Edit,Write,Read,Glob,Grep", "--permission-mode", "bypassPermissions");
  }
  if (schemaJson) argv.push("--json-schema", schemaJson);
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
  binary = process.env.ONW_CLAUDE_BIN || "claude",
}) {
  // contract parity with codex: outputSchemaPath is a PATH; claude wants the
  // schema inline, so the adapter reads it here.
  let schemaJson = null;
  if (outputSchemaPath) {
    try {
      schemaJson = JSON.stringify(JSON.parse(readFileSync(outputSchemaPath, "utf8")));
    } catch {
      schemaJson = null; // unreadable schema → behave like no schema, station validates in-code
    }
  }
  const argv = buildArgv({ resumeSessionId, sandbox, schemaJson, model });

  return new Promise((resolve) => {
    const started = Date.now();
    // win32: `claude` is a .cmd shim — route through cmd.exe with quoted argv.
    // Note: --json-schema is inline JSON; winQuote escapes embedded " as "" so
    // cmd.exe reconstructs it. codex (path-only argv) is the safer win32 adapter.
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
          // non-JSON noise: skip (defensive parsing, blueprint §9)
        }
      }

      let sessionId = resumeSessionId || null;
      let result = null;
      for (const ev of events) {
        if (ev.type === "system" && ev.subtype === "init" && ev.session_id) sessionId = ev.session_id;
        if (ev.type === "result") result = ev;
      }
      if (result?.session_id) sessionId = result.session_id;

      const usage = {
        input_tokens: result?.usage?.input_tokens ?? 0,
        cached_input_tokens: result?.usage?.cache_read_input_tokens ?? 0,
        output_tokens: result?.usage?.output_tokens ?? 0,
        turns: result?.num_turns ?? 0,
      };

      const lastMessage = (result?.result ?? "").trim();
      const lastJson = result?.structured_output ?? (lastMessage ? extractJson(lastMessage) : null);
      const ok = exitCode === 0 && !timedOut && result?.is_error !== true;

      if (logPath) {
        ensureDir(join(logPath, ".."));
        atomicWriteFile(
          logPath,
          [
            `# adapter: ${ADAPTER_NAME}`,
            `# argv: ${JSON.stringify([binary, ...argv])}`,
            `# cwd: ${cwd}`,
            `# exit_code: ${exitCode}${timedOut ? " (timeout)" : ""}${spawnErr ? ` (${spawnErr})` : ""}`,
            `# is_error: ${result?.is_error ?? "n/a"}  subtype: ${result?.subtype ?? "n/a"}`,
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

      resolve({
        ok,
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

// Test hook: stub binary replaying canned claude-style JSONL (mirror of the
// codex stub; ESM .mjs).
export function writeStubScript(path, { events, exitCode = 0 }) {
  const script = [
    "#!/usr/bin/env node",
    "// ONW driver-test stub for claude -p (ESM: file is .mjs)",
    `const events = ${JSON.stringify(events)};`,
    "process.stdin.resume();",
    "process.stdin.on('end', () => {",
    "  for (const e of events) console.log(JSON.stringify(e));",
    `  process.exit(${exitCode});`,
    "});",
  ].join("\n");
  writeFileSync(path, script, { mode: 0o755 }); // exec bit: the stub is spawned as a binary
}
