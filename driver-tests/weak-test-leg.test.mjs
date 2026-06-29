// Weak test legs on the L track (pilot fix: us040-monthly-dashboard RQ-24).
//
// A [test] task whose fast-suite checkpoint is GREEN on arrival added no failing
// assertion, so it can never form the L-track FAIL→PASS red leg (classic cause:
// the test was written e2e-only — Playwright never runs in the fast-suite). The
// pilot run only discovered this at P5, after the whole build was spent.
//
// Two layers are tested here:
//   - P3 surfaces it (e2eOnlyTestTasks → digest risk_flag → approval brief).
//   - P4 fail-fast self-heals it: bounce ONCE with a hint to rewrite as a failing
//     vitest test; if still green on arrival after the bounce, pause T1.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { makeScratchRepo, writeQueue, setupStubEnv, lTrackResponses, CHANGE_ID } from "./helpers/scratch.mjs";
import { loadCtx, newRunState, saveState } from "../driver/context.mjs";
import { runLoop } from "../driver/machine.mjs";
import { parseTasks, e2eOnlyTestTasks } from "../driver/tasks.mjs";

// ---- 修補 2: P3 detection (pure heuristic) ------------------------------

test("e2eOnlyTestTasks flags an e2e-only [test] task and spares ones with a unit leg", () => {
  // Mirrors the real us040 tasks.md: every functional [test] task pairs unit +
  // e2e, but the viewport task (T13) is e2e-only.
  const tasks = parseTasks(
    [
      "- [ ] T1 [test] Add OverviewPage unit tests and dashboard E2E coverage for default totals",
      "- [ ] T2 [impl] Implement selected-month dashboard",
      "- [ ] T13 [test] Add dashboard E2E coverage for mobile viewport readability and non-overlapping sections",
      "- [ ] T14 [impl] Implement responsive overview layout",
    ].join("\n"),
  );
  const flagged = e2eOnlyTestTasks(tasks);
  assert.deepEqual(flagged.map((t) => t.id), ["T13"], "only the e2e-only viewport [test] task is flagged");
});

test("e2eOnlyTestTasks ignores [impl] tasks and Playwright tasks that also have a vitest leg", () => {
  const tasks = parseTasks(
    [
      "- [ ] T1 [impl] Implement an e2e Playwright harness", // impl, not a test leg
      "- [ ] T2 [test] Add a vitest component test plus a Playwright e2e flow", // has vitest → fine
      "- [ ] T3 [test] Add unit tests for the reducer", // no e2e → not a concern here
    ].join("\n"),
  );
  assert.deepEqual(e2eOnlyTestTasks(tasks), []);
});

// ---- 修補 1: P4 fail-fast self-heal -------------------------------------

// An L-track plan (auth-scoped ⇒ protected ⇒ computed L) whose T1 [test] window
// writes a test that is GREEN on arrival. `bounceGreen` controls whether the
// rewrite after the bounce finally produces the failing leg (self-heal) or stays
// green (escalate to T1).
function weakLTrackResponses({ bounceGreen }) {
  const base = lTrackResponses(); // [frame, map, plan, t1test, t2impl, prove]
  const GREEN = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from '../src/calc.mjs';",
    "test('add', () => assert.equal(add(1, 2), 3));",
    "",
  ].join("\n");
  const FAILING = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from '../src/calc.mjs';",
    "import { scope } from '../src/auth/scope.mjs';",
    "test('add', () => assert.equal(add(1, 2), 3));",
    "test('scope', () => assert.equal(scope('x'), 'x:ok'));",
    "",
  ].join("\n");
  const t1Green = {
    writes: [{ path: "tests/calc.test.mjs", content: GREEN }],
    lastMessage: { task_id: "T1", status: "done", summary: "wrote a passing test — no failing-first leg", files_touched: ["tests/calc.test.mjs"], blocked_reason: null },
  };
  const t1Bounce = {
    writes: [{ path: "tests/calc.test.mjs", content: bounceGreen ? GREEN : FAILING }],
    lastMessage: { task_id: "T1", status: "done", summary: bounceGreen ? "still no failing leg" : "rewrote as a failing-first vitest leg", files_touched: ["tests/calc.test.mjs"], blocked_reason: null },
  };
  // base[4] = T2 impl (writes src/auth/scope.mjs), base[5] = P5 prove
  return [base[0], base[1], base[2], t1Green, t1Bounce, base[4], base[5]];
}

function lTrackScratch() {
  return makeScratchRepo({
    policy: {
      tracks: { forced: null },
      explorers: { enable_when: { min_predicted_files: 999, min_contract_count: 999, any_trust_gap: false, any_protected_hit: false } },
    },
  });
}

// Drive to the L-gate, approve it (the TTY decide channel is human-only — the
// gate matches pause_kind), and resume.
function approveLGateAndResume(ctx, state) {
  assert.equal(state.pause?.kind, "l-gate", JSON.stringify(state.pause ?? state, null, 2).slice(0, 1200));
  ctx.ledger.append("decision", {
    trigger: "T2", pause_kind: "l-gate", station: "p3", choice: "approve",
    reason: "reviewed", answers: [], decided_via: "tty",
  });
  state.pause = null;
  state.run_status = "running";
  saveState(ctx, state);
}

test("P4 bounces an L-track [test] that is green on arrival, then the rewritten failing leg lands the run", { timeout: 180000 }, async () => {
  const root = lTrackScratch();
  const { queue } = setupStubEnv(root);
  writeQueue(queue, weakLTrackResponses({ bounceGreen: false }));

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state); // → pauses at the L-gate

  approveLGateAndResume(ctx, state);
  await runLoop(ctx, state); // → P4 bounce → red leg → impl → prove → land

  assert.equal(state.run_status, "landed", JSON.stringify(state.pause ?? state, null, 2).slice(0, 2000));

  // the weak leg was bounced exactly once, recorded as a verdict
  const verdicts = ctx.ledger.byType("verdict").map((e) => e.payload);
  const bounces = verdicts.filter((v) => v.verdict === "bounce" && v.subject_id === "T1");
  assert.equal(bounces.length, 1, "T1 bounced exactly once");

  // the rewrite window actually received the authoritative hint
  const prompts = readdirSync(queue).filter((f) => f.startsWith("prompt-"));
  const hinted = prompts.map((f) => readFileSync(join(queue, f), "utf8")).filter((p) => p.includes("green on arrival"));
  assert.ok(hinted.length >= 1, "a build window was given the weak-test hint");
  assert.match(hinted.join("\n"), /vitest/, "the hint steers the builder to a vitest leg");
});

test("P4 pauses T1 (weak-test-leg) when an L-track [test] is STILL green on arrival after the bounce", { timeout: 180000 }, async () => {
  const root = lTrackScratch();
  const { queue } = setupStubEnv(root);
  writeQueue(queue, weakLTrackResponses({ bounceGreen: true }));

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state); // → L-gate

  approveLGateAndResume(ctx, state);
  await runLoop(ctx, state); // → P4 bounce, still green → T1 pause

  assert.equal(state.run_status, "paused", JSON.stringify(state.pause ?? state, null, 2).slice(0, 2000));
  assert.equal(state.pause.trigger, "T1");
  assert.equal(state.pause.kind, "weak-test-leg");
  assert.equal(state.pause.station, "p4");
  assert.match(state.pause.reason, /green on arrival/);
  // it bounced once before giving up
  const bounces = ctx.ledger.byType("verdict").map((e) => e.payload).filter((v) => v.verdict === "bounce" && v.subject_id === "T1");
  assert.equal(bounces.length, 1);
});
