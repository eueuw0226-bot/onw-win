// B2 配給 tests: P5 blind-window injection ≤400 lines (measured, recorded),
// per-window token-budget verdicts on window events, P4 session retirement on
// cumulative-input breach, and the slimmed run-state (windows[] retired).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { makeScratchRepo, writeQueue, setupStubEnv, happyResponses, CHANGE_ID } from "./helpers/scratch.mjs";
import { loadCtx, newRunState, saveState } from "../driver/context.mjs";
import { runLoop } from "../driver/machine.mjs";
import { readJson } from "../driver/util.mjs";

test("P5 injection is budgeted: ≤400 lines, measured on the window event and claimed", { timeout: 180000 }, async () => {
  const root = makeScratchRepo();
  const { queue } = setupStubEnv(root);
  writeQueue(queue, happyResponses());

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);
  assert.equal(state.run_status, "landed");

  const events = ctx.ledger.readAll();
  const p5win = events.find((e) => e.type === "window" && e.payload.station === "p5");
  assert.ok(p5win.payload.prompt_lines !== null, "p5 window event must carry prompt_lines");
  assert.ok(p5win.payload.prompt_lines <= 400, `p5 injection ${p5win.payload.prompt_lines} lines > 400`);

  // the measurement is honest: the stub recorded the exact stdin it received
  const recorded = readFileSync(join(queue, "prompt-5.txt"), "utf8");
  assert.equal(recorded.split("\n").length, p5win.payload.prompt_lines);
  // and the dossier replaced the raw artifacts: no full system-spec JSON dump
  assert.ok(recorded.includes("rq-dossier"));
  assert.ok(!recorded.includes('"artifacts/system-spec.json"'), "P5 must not inject the raw system-spec file");

  const claim = events.find((e) => e.type === "claim" && e.payload.kind === "prove_inject");
  assert.equal(claim.payload.budget, 400);
  assert.equal(claim.payload.prompt_lines, p5win.payload.prompt_lines);
  assert.equal(claim.payload.deltas_truncated, false);

  // run-state slimmed (grill #4): no windows[], comfortably under 100 lines
  const rs = readFileSync(ctx.paths.runState, "utf8");
  assert.ok(!("windows" in JSON.parse(rs)), "run-state must not carry windows[] anymore");
  assert.ok(rs.split("\n").length <= 100, `run-state is ${rs.split("\n").length} lines (> 100)`);

  // no budget breaches under default ceilings
  const metrics = readJson(ctx.paths.metrics);
  assert.equal(metrics.totals.budget_breaches, 0);
  assert.equal(metrics.adapter, "codex-exec");
});

test("budget breaches are recorded facts; an over-budget P4 session is retired (fresh window)", { timeout: 180000 }, async () => {
  // stub windows report 1000 input tokens each; both ceilings sit below that
  const root = makeScratchRepo({
    policy: { windows: { budgets: { default_input_tokens: 500, p4_session_input_tokens: 500 } } },
  });
  const { queue } = setupStubEnv(root);
  writeQueue(queue, happyResponses());

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);
  assert.equal(state.run_status, "landed", JSON.stringify(state.pause ?? state, null, 2).slice(0, 1500));

  const events = ctx.ledger.readAll();

  // every window blew the 500-token ceiling — all recorded, none silent
  const windows = events.filter((e) => e.type === "window");
  assert.ok(windows.length >= 6);
  assert.ok(windows.every((w) => w.payload.budget_tokens === 500 && w.payload.budget_exceeded === true));
  assert.equal(readJson(ctx.paths.metrics).totals.budget_breaches, windows.length);

  // T1's session spent 1000 > 500 ⇒ the driver retired it before T2 and
  // chain-claimed the reset; T2's window started fresh (brief re-injected)
  const reset = events.find((e) => e.type === "claim" && e.payload.kind === "session_reset");
  assert.ok(reset, "session_reset claim missing");
  assert.ok(reset.payload.input_tokens > reset.payload.budget);
  const t1win = events.find((e) => e.type === "window" && /^p4-T1/.test(e.payload.label));
  assert.equal(reset.payload.session_id, t1win.payload.session_id);
  const t2prompt = readFileSync(join(queue, "prompt-4.txt"), "utf8");
  assert.ok(t2prompt.includes("<station-brief>"), "post-reset window must re-carry the brief (fresh session)");
});
