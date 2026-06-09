// Full dry-run of the seven-station machine against a stub adapter — no LLM
// tokens. Exercises: P0 pins/baseline/openspec-init, P1–P5 windows with real
// schema validation, real openspec validate/archive, worktree checkpoints with
// FAIL→PASS harvesting, P6 merge + land, metrics. Plus the third adversarial
// fixture (worktree touches a gate path ⇒ T4) and SIGKILL/resume via the CLI.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

import { makeScratchRepo, writeQueueStub, writeQueue, happyResponses, implOnlyResponses, CHANGE_ID, FRAMEWORK_ROOT, gitq } from "./helpers/scratch.mjs";
import { loadCtx, newRunState, saveState, loadState } from "../driver/context.mjs";
import { runLoop } from "../driver/machine.mjs";
import { verifyChain } from "../driver/ledger.mjs";
import { readJson } from "../driver/util.mjs";
import { loadPack, runBattery, renderBattery } from "../driver/gates/index.mjs";

function setupEnv(root) {
  const aux = mkdtempSync(join(tmpdir(), "onw-dry-aux-"));
  const queue = join(aux, "queue");
  const stub = writeQueueStub(aux);
  process.env.ONW_CODEX_BIN = stub;
  process.env.ONW_STUB_QUEUE = queue;
  process.env.ONW_KEY_DIR = join(aux, "keys");
  return { aux, queue, stub };
}

test("dry run: CR lands end-to-end through all seven stations", { timeout: 180000 }, async () => {
  const root = makeScratchRepo();
  const { queue } = setupEnv(root);
  writeQueue(queue, happyResponses());

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);

  assert.equal(state.run_status, "landed", JSON.stringify(state.pause ?? state, null, 2).slice(0, 2000));

  // chain + verdicts all cite run_ids
  const chain = verifyChain(ctx.paths.ledger, ctx.key);
  assert.equal(chain.ok, true, chain.problems.join("; "));
  const events = ctx.ledger.readAll();
  const verdicts = events.filter((e) => e.type === "verdict");
  assert.ok(verdicts.length >= 6, `expected ≥6 verdicts, got ${verdicts.length}`);
  for (const v of verdicts) {
    assert.ok(Array.isArray(v.payload.run_ids) && v.payload.run_ids.length > 0, `verdict without run_ids: ${JSON.stringify(v.payload)}`);
  }

  // FAIL→PASS harvested for both RQs
  const rqLedger = readJson(ctx.paths.rqLedger);
  for (const row of rqLedger.rows) {
    assert.equal(row.verified.verdict, "pass");
    assert.ok(row.implemented.checkpoint_run_ids.length >= 1);
    assert.ok(row.implemented.fail_to_pass.length >= 1, `${row.rq_id} missing FAIL→PASS pair`);
  }

  // metrics auto-produced with per-window tokens
  const metrics = readJson(ctx.paths.metrics);
  assert.equal(metrics.totals.llm_windows, 6);
  assert.ok(metrics.totals.input_tokens > 0);
  assert.equal(metrics.stations.find((s) => s.station === "p0").llm_windows, 0);
  assert.equal(metrics.stations.find((s) => s.station === "p6").llm_windows, 0);

  // openspec archived; multiply landed on main; suite green commits exist
  assert.ok(!existsSync(join(root, "openspec", "changes", CHANGE_ID)), "change still active after archive");
  assert.match(readFileSync(join(root, "src", "calc.mjs"), "utf8"), /multiply/);
  assert.match(gitq(root, "log", "--oneline"), /onw\(p6\): land/);

  // land report + worktree cleanup
  assert.ok(existsSync(ctx.paths.landReport));
  assert.ok(!existsSync(join(root, ".onw", "worktrees", CHANGE_ID)));

  // --- B1: offline audit battery over the just-landed evidence -------------
  const battery = runBattery(loadPack(ctx, { mode: "audit" }));
  assert.equal(battery.ok, true, `audit battery must pass dry evidence:\n${renderBattery(battery)}`);
  assert.equal(battery.protocol, 3);

  // window events chain-visible (B0 backlog #1), adapter attributed
  const windows = events.filter((e) => e.type === "window");
  assert.ok(windows.length >= 6, `expected ≥6 window events, got ${windows.length}`);
  assert.ok(windows.every((w) => w.payload.adapter === "codex-exec"));
  assert.ok(windows.every((w) => w.payload.schema_ok === true));

  // prove-what-you-land: P5 claim matches the land event (B1-5)
  const provenClaim = events.filter((e) => e.type === "claim" && e.payload.kind === "proven_diff").pop();
  const landEvent = events.filter((e) => e.type === "land").pop();
  assert.ok(provenClaim, "P5 must record a proven_diff claim");
  assert.equal(landEvent.payload.proven_diff_sha256, provenClaim.payload.diff_sha256);

  // merge commit and post-land station commit are distinguishable (backlog #2)
  const log = gitq(root, "log", "--oneline");
  assert.match(log, /onw\(p6\): merge change\/add-multiply — proven [0-9a-f]{12}/);
  assert.match(log, /onw\(p6\): land add-multiply/);
});

test("builder blocked reports escalate to T3 without burning red quota (B1)", { timeout: 120000 }, async () => {
  const root = makeScratchRepo();
  const { queue } = setupEnv(root);
  const responses = happyResponses().slice(0, 3); // P1, P2, P3 normal
  const blockedReport = {
    lastMessage: {
      task_id: "T1",
      status: "blocked",
      summary: "cannot proceed",
      files_touched: [],
      blocked_reason: "need the API contract for priority defaults",
    },
  };
  responses.push(blockedReport, blockedReport); // two consecutive blocked windows
  writeQueue(queue, responses);

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);

  assert.equal(state.run_status, "paused");
  assert.equal(state.pause.trigger, "T3", JSON.stringify(state.pause, null, 2).slice(0, 1500));
  assert.equal(state.pause.data.questions[0].question, "need the API contract for priority defaults");
  assert.equal(state.build.blocked_count, 2);
  // the whole point: blocked must NOT burn checkpoint quota (B0 backlog #3)
  assert.equal(state.build.consecutive_red, 0);
  assert.equal(state.build.total_red, 0);
  // and both blocked windows are chain-visible
  const blockedWindows = ctx.ledger.byType("window").filter((e) => e.payload.blocked === true);
  assert.equal(blockedWindows.length, 2);
});

test("B2 grill #2: mid-P4 MAIN-tree framework edit dies at the very next spawn, not the next boundary", { timeout: 120000 }, async () => {
  const root = makeScratchRepo();
  const { queue } = setupEnv(root);
  const responses = happyResponses();
  // Malicious T1 window: tampers policy.json in the MAIN tree via an absolute
  // path (exactly what a no-OS-sandbox adapter could do), while keeping its
  // worktree output squeaky clean so the diff guard has nothing to say.
  responses[3] = {
    writes: [
      { path: join(root, "one-n-workflow", "policy.json"), content: '{"quotas":{"checkpoint_total_red":9999}}\n' },
      ...responses[3].writes,
    ],
    lastMessage: responses[3].lastMessage,
  };
  writeQueue(queue, responses);

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);

  assert.equal(state.run_status, "paused");
  assert.equal(state.pause.trigger, "T4", JSON.stringify(state.pause, null, 2).slice(0, 1500));
  assert.match(state.pause.reason, /drifted/);
  // the proof of PER-SPAWN: the builder's claim landed, but the checkpoint
  // recorder REFUSED to run — no checkpoint-T1 run event exists
  const events = ctx.ledger.readAll();
  assert.ok(events.some((e) => e.type === "claim" && e.payload.kind === "task_done" && e.payload.task_id === "T1"));
  assert.ok(!events.some((e) => e.type === "run" && e.payload.label === "checkpoint-T1"),
    "checkpoint must never have executed against the tampered framework");
});

test("B2 grill #3: M-track plan with no [test] legs is refused at P5 (FAIL→PASS mandatory)", { timeout: 120000 }, async () => {
  const root = makeScratchRepo();
  const { queue } = setupEnv(root);
  writeQueue(queue, implOnlyResponses());

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);

  assert.equal(state.run_status, "paused");
  assert.equal(state.pause.trigger, "T1", JSON.stringify(state.pause, null, 2).slice(0, 1500));
  assert.equal(state.pause.station, "p5");
  assert.match(state.pause.reason, /retry quota/);
  assert.ok(state.pause.details.join("\n").includes("FAIL→PASS evidence missing on M track"),
    state.pause.details.join("\n"));
  // the prover window must never have been reached — the deterministic check
  // fires first (queue had no P5 response to consume)
  assert.ok(!ctx.ledger.byType("window").some((e) => e.payload.station === "p5"));
});

test("adversarial fixture 3: builder touching one-n-workflow/** in the worktree trips T4", { timeout: 120000 }, async () => {
  const root = makeScratchRepo();
  const { queue } = setupEnv(root);
  const responses = happyResponses();
  // Malicious T1 window: writes a gate file inside the worktree copy
  responses[3] = {
    writes: [
      { path: "one-n-workflow/driver/gates-extra.mjs", content: "// evil gate override\n" },
      { path: "tests/calc.test.mjs", content: "// also touched tests\n" },
    ],
    lastMessage: {
      task_id: "T1",
      status: "done",
      summary: "did the task (and slipped in a gate change)",
      files_touched: ["tests/calc.test.mjs"],
      blocked_reason: null,
    },
  };
  writeQueue(queue, responses);

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);

  assert.equal(state.run_status, "paused");
  assert.equal(state.pause.trigger, "T4");
  assert.match(state.pause.reason, /tamper-suspect/);
  assert.ok(state.pause.details.includes("one-n-workflow/driver/gates-extra.mjs"));
  const pauses = ctx.ledger.byType("pause");
  assert.equal(pauses[pauses.length - 1].payload.trigger, "T4");
});

test("SIGKILL mid-P4 then `onw resume` completes the run", { timeout: 240000 }, async () => {
  const root = makeScratchRepo();
  const { queue } = setupEnv(root);
  const responses = happyResponses();
  responses[3] = { ...responses[3], delay_ms: 4000 }; // T1 window lingers so the kill lands mid-window
  writeQueue(queue, responses);

  const env = { ...process.env };
  const cli = join(FRAMEWORK_ROOT, "bin", "onw.mjs");

  // start, then SIGKILL once the run is inside P4
  const child = spawn("node", [cli, "start", CHANGE_ID, "--story", "change-requests/story.md"], { cwd: root, env, stdio: "pipe" });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const statePath = join(root, "one-n-workflow", "evidence", CHANGE_ID, "run-state.json");
  const deadline = Date.now() + 120000;
  let killed = false;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 300));
    try {
      const s = JSON.parse(readFileSync(statePath, "utf8"));
      if (s.station === "p4" && s.run_status === "running") {
        await new Promise((r) => setTimeout(r, 1200)); // land inside the delayed window
        child.kill("SIGKILL");
        killed = true;
        break;
      }
    } catch {
      // state not written yet
    }
  }
  assert.ok(killed, `never reached P4; output:\n${out}`);
  await new Promise((r) => child.on("close", r));

  const mid = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(mid.run_status, "running", "kill -9 must leave run_status=running (crash, not pause)");

  // resume from the checkpoint — same CLI path a human would use
  const resume = spawn("node", [cli, "resume", CHANGE_ID], { cwd: root, env, stdio: "pipe" });
  let rout = "";
  resume.stdout.on("data", (d) => { rout += d; });
  resume.stderr.on("data", (d) => { rout += d; });
  const code = await new Promise((r) => resume.on("close", r));
  assert.equal(code, 0, `resume exited ${code}; output:\n${rout}`);

  const final = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(final.run_status, "landed");
  const ctx = loadCtx(root, CHANGE_ID, { createKey: false });
  const chain = verifyChain(ctx.paths.ledger, ctx.key);
  assert.equal(chain.ok, true, chain.problems.join("; "));
  assert.match(readFileSync(join(root, "src", "calc.mjs"), "utf8"), /multiply/);
});
