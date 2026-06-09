// claude -p adapter tests (stubbed; live smoke is a manual step recorded in
// docs — the probed facts the stub encodes are dated 2026-06-07, CLI 2.1.168).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildArgv, spawnWindow, writeStubScript, ADAPTER_NAME } from "../driver/adapters/claude.mjs";
import { getAdapter } from "../driver/adapters/index.mjs";

function tmp() {
  return mkdtempSync(join(tmpdir(), "onw-claude-"));
}

test("buildArgv: read-only window gets NO shell and NO permission bypass", () => {
  const argv = buildArgv({ resumeSessionId: null, sandbox: "read-only", schemaJson: null, model: null });
  const tools = argv[argv.indexOf("--tools") + 1];
  assert.ok(!tools.includes("Bash"), "read-only must not expose a shell (claude has no OS sandbox)");
  assert.ok(!tools.includes("Write") && !tools.includes("Edit"));
  assert.ok(!argv.includes("--permission-mode"));
  assert.ok(argv.includes("--setting-sources"), "windows must not inherit user/project settings");
});

test("buildArgv: workspace-write maps to tool surface + bypassPermissions", () => {
  const argv = buildArgv({ resumeSessionId: null, sandbox: "workspace-write", schemaJson: '{"type":"object"}', model: "opus" });
  const tools = argv[argv.indexOf("--tools") + 1];
  assert.ok(tools.includes("Bash") && tools.includes("Edit") && tools.includes("Write"));
  assert.equal(argv[argv.indexOf("--permission-mode") + 1], "bypassPermissions");
  assert.equal(argv[argv.indexOf("--json-schema") + 1], '{"type":"object"}');
  assert.equal(argv[argv.indexOf("--model") + 1], "opus");
});

test("buildArgv: resume keeps the same flag set (no codex-style narrowing — measured live)", () => {
  const fresh = buildArgv({ resumeSessionId: null, sandbox: "read-only", schemaJson: null, model: null });
  const resume = buildArgv({ resumeSessionId: "sess-uuid", sandbox: "read-only", schemaJson: null, model: null });
  assert.ok(resume.includes("--resume") && resume[resume.indexOf("--resume") + 1] === "sess-uuid");
  // every fresh flag survives on resume
  for (const f of fresh.filter((a) => a.startsWith("--"))) {
    assert.ok(resume.includes(f), `resume lost flag ${f}`);
  }
});

test("spawnWindow parses init/result events: session, usage mapping, structured_output", async () => {
  const dir = tmp();
  const stub = join(dir, "claude-stub.mjs");
  writeStubScript(stub, {
    events: [
      { type: "system", subtype: "init", session_id: "uuid-1", tools: [] },
      { type: "assistant", message: { content: [] } },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        num_turns: 3,
        result: "",
        structured_output: { a: 1 },
        session_id: "uuid-1",
        usage: { input_tokens: 100, cache_read_input_tokens: 40, cache_creation_input_tokens: 10, output_tokens: 7 },
      },
    ],
  });
  const res = await spawnWindow({ prompt: "x", cwd: dir, binary: stub, logPath: join(dir, "w.log") });
  assert.equal(res.ok, true);
  assert.equal(res.sessionId, "uuid-1");
  assert.deepEqual(res.lastJson, { a: 1 }, "structured_output wins over result text");
  assert.equal(res.usage.input_tokens, 100);
  assert.equal(res.usage.cached_input_tokens, 40, "cache_read_input_tokens maps to cached_input_tokens");
  assert.equal(res.usage.output_tokens, 7);
  assert.equal(res.usage.turns, 3);
});

test("spawnWindow: result text fallback when no structured_output", async () => {
  const dir = tmp();
  const stub = join(dir, "stub.mjs");
  writeStubScript(stub, {
    events: [
      { type: "system", subtype: "init", session_id: "uuid-2" },
      { type: "result", subtype: "success", is_error: false, num_turns: 1, result: '{"b":2}', session_id: "uuid-2", usage: { input_tokens: 1, output_tokens: 1 } },
    ],
  });
  const res = await spawnWindow({ prompt: "x", cwd: dir, binary: stub });
  assert.deepEqual(res.lastJson, { b: 2 });
  assert.equal(res.lastMessage, '{"b":2}');
});

test("spawnWindow: is_error result means NOT ok even on exit 0", async () => {
  const dir = tmp();
  const stub = join(dir, "stub.mjs");
  writeStubScript(stub, {
    events: [
      { type: "system", subtype: "init", session_id: "uuid-3" },
      { type: "result", subtype: "error_during_execution", is_error: true, num_turns: 1, result: "", session_id: "uuid-3", usage: {} },
    ],
    exitCode: 0,
  });
  const res = await spawnWindow({ prompt: "x", cwd: dir, binary: stub });
  assert.equal(res.ok, false, "is_error:true must fail the window");
});

test("spawnWindow reports nonzero exit", async () => {
  const dir = tmp();
  const stub = join(dir, "stub.mjs");
  writeStubScript(stub, { events: [], exitCode: 2 });
  const res = await spawnWindow({ prompt: "x", cwd: dir, binary: stub });
  assert.equal(res.ok, false);
  assert.equal(res.exitCode, 2);
});

test("adapter registry: policy-only selection, unknown name throws", () => {
  assert.equal(getAdapter({ windows: { adapter: "claude" } }).ADAPTER_NAME, ADAPTER_NAME);
  assert.equal(getAdapter({ windows: { adapter: "codex" } }).ADAPTER_NAME, "codex-exec");
  assert.equal(getAdapter({}).ADAPTER_NAME, "codex-exec", "default stays codex (decision #4)");
  assert.throws(() => getAdapter({ windows: { adapter: "gpt-cli" } }), /unknown window adapter/);
});
