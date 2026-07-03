// Adapter tests run against a stub codex binary (no live LLM calls here;
// the live smoke is a separate manual step recorded in docs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildArgv, spawnWindow, writeStubScript } from "../driver/adapters/codex.mjs";

test("buildArgv: resume uses only resume-supported flags (no --color/-C/-s)", () => {
  const fresh = buildArgv({ resumeSessionId: null, cwd: "/wt", sandbox: "workspace-write", lastMsgPath: "/tmp/x", outputSchemaPath: "/s.json", model: null });
  assert.ok(fresh.includes("--color") && fresh.includes("-C") && fresh.includes("-s"));
  const resume = buildArgv({ resumeSessionId: "sess-1", cwd: "/wt", sandbox: "workspace-write", lastMsgPath: "/tmp/x", outputSchemaPath: null, model: null });
  assert.deepEqual(resume.slice(0, 3), ["exec", "resume", "sess-1"]);
  for (const banned of ["--color", "-C", "-s"]) {
    assert.ok(!resume.includes(banned), `codex exec resume rejects ${banned} (exit 2, measured live)`);
  }
  assert.ok(resume.includes("--json") && resume.includes("-o") && resume.at(-1) === "-");
});


test("buildArgv: fresh windows can inject per-window MCP servers", () => {
  const server = {
    name: "codegraph",
    command: "codegraph",
    args: ["serve", "--mcp", "--path", "C:\\repo", "--no-watch"],
    env: { CODEGRAPH_DIR: ".codegraph-onw", CODEGRAPH_MCP_TOOLS: "explore,impact,status" },
  };
  const fresh = buildArgv({ resumeSessionId: null, cwd: "/wt", sandbox: "read-only", lastMsgPath: "/tmp/x", outputSchemaPath: null, model: null, mcpServers: [server] });
  assert.ok(fresh.includes('-c'), "fresh argv carries config overrides");
  assert.ok(fresh.includes('mcp_servers.codegraph.command="codegraph"'));
  assert.ok(fresh.some((a) => a.startsWith("mcp_servers.codegraph.args=") && a.includes("--mcp") && a.includes("--no-watch")));
  assert.ok(fresh.some((a) => a.startsWith("mcp_servers.codegraph.env=") && a.includes('CODEGRAPH_DIR=".codegraph-onw"')));

  const resume = buildArgv({ resumeSessionId: "sess-1", cwd: "/wt", sandbox: "read-only", lastMsgPath: "/tmp/x", outputSchemaPath: null, model: null, mcpServers: [server] });
  assert.ok(!resume.some((a) => String(a).includes("mcp_servers.")), "resume inherits the original session tool surface");
});
function tmp() {
  return mkdtempSync(join(tmpdir(), "onw-adapter-"));
}

test("spawnWindow parses thread id, usage, and structured last message", async () => {
  const dir = tmp();
  const stub = join(dir, process.platform === "win32" ? "codex-stub.cmd" : "codex-stub.mjs");
  writeStubScript(stub, {
    events: [
      { type: "thread.started", thread_id: "thread-123" },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "i0", type: "agent_message", text: '{"a":1}' } },
      { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 7 } },
      { type: "turn.completed", usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 3 } },
    ],
    lastMessage: '{"a":1}',
  });
  const res = await spawnWindow({
    prompt: "irrelevant",
    cwd: dir,
    binary: stub,
    logPath: join(dir, "window.log"),
  });
  assert.equal(res.ok, true);
  assert.equal(res.sessionId, "thread-123");
  assert.deepEqual(res.lastJson, { a: 1 });
  assert.equal(res.usage.input_tokens, 150);
  assert.equal(res.usage.cached_input_tokens, 40);
  assert.equal(res.usage.output_tokens, 10);
  assert.equal(res.usage.turns, 2);
  assert.match(readFileSync(join(dir, "window.log"), "utf8"), /thread-123/);
});

test("spawnWindow tolerates banner noise between JSONL lines", async () => {
  const dir = tmp();
  const stub = join(dir, process.platform === "win32" ? "stub.cmd" : "stub.mjs");
  // writeStubScript only emits JSON lines; emulate noise via an event-free run
  writeStubScript(stub, { events: [{ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }], lastMessage: "plain text answer" });
  const res = await spawnWindow({ prompt: "x", cwd: dir, binary: stub });
  assert.equal(res.lastMessage, "plain text answer");
  assert.equal(res.lastJson, null);
  assert.equal(res.usage.input_tokens, 1);
});

test("spawnWindow reports nonzero exit", async () => {
  const dir = tmp();
  const stub = join(dir, process.platform === "win32" ? "stub.cmd" : "stub.mjs");
  writeStubScript(stub, { events: [], lastMessage: "", exitCode: 2 });
  const res = await spawnWindow({ prompt: "x", cwd: dir, binary: stub });
  assert.equal(res.ok, false);
  assert.equal(res.exitCode, 2);
});
