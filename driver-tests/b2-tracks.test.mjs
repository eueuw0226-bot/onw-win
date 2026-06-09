// B2 track-engine tests: prejudge merged topology (S economy: P1+P2 one
// window, no P2 window event), three-point track decision (P3 package-size
// re-judgement), and the protected-path immediate T2 with approval memory +
// instant L upgrade.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import {
  makeScratchRepo,
  writeQueue,
  setupStubEnv,
  sMergedResponses,
  protectedPathResponses,
  CHANGE_ID,
} from "./helpers/scratch.mjs";
import { loadCtx, newRunState, saveState } from "../driver/context.mjs";
import { runLoop } from "../driver/machine.mjs";
import { decideTrack } from "../driver/risk.mjs";
import { loadPack, runBattery, renderBattery } from "../driver/gates/index.mjs";
import { readJson } from "../driver/util.mjs";

test("S prejudge: merged P1+P2 window, slim package, S track end-to-end", { timeout: 180000 }, async () => {
  const root = makeScratchRepo({ policy: { tracks: { forced: null, prejudge: { s_max_story_lines: 30 } } } });
  const { queue } = setupStubEnv(root);
  writeQueue(queue, sMergedResponses());

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);

  assert.equal(state.run_status, "landed", JSON.stringify(state.pause ?? state, null, 2).slice(0, 2000));
  assert.equal(state.track, "S");
  assert.equal(state.window_plan, "merged");

  const events = ctx.ledger.readAll();

  // the prejudge is chain-visible as a driver claim
  const planClaim = events.find((e) => e.type === "claim" && e.payload.kind === "window_plan");
  assert.equal(planClaim.payload.plan, "merged");

  // topology: ONE merged window at p1, NO p2 window — S = 4 logical windows
  const windows = events.filter((e) => e.type === "window");
  assert.ok(windows.some((w) => /^p1p2-frame-map/.test(w.payload.label)), "merged window event missing");
  assert.ok(!windows.some((w) => w.payload.station === "p2"), "P2 must not open a window under the merged plan");
  assert.deepEqual([...new Set(windows.map((w) => w.payload.station))].sort(), ["p1", "p3", "p4", "p5"]);

  // the track still locks at P2 (deterministic half) and stays S; risk was
  // judged at all three points (p2 initial, p3 package, p4 actual diff)
  const trackEvents = events.filter((e) => e.type === "track");
  assert.equal(trackEvents[0].payload.stage, "p2-initial");
  assert.equal(trackEvents[0].payload.track, "S");
  assert.equal(trackEvents[0].payload.forced, false);
  assert.equal(trackEvents.length, 1, "S run must never upgrade here");
  const riskStations = events.filter((e) => e.type === "risk").map((e) => e.payload.station);
  assert.deepEqual([...new Set(riskStations)].sort(), ["p2", "p3", "p4"]);

  // S slim profile: the archived package has no design.md
  const archiveRoot = join(root, "openspec", "changes", "archive");
  const archived = readdirSync(archiveRoot).find((d) => d.endsWith(CHANGE_ID));
  assert.ok(archived, "package must be archived");
  assert.ok(!existsSync(join(archiveRoot, archived, "design.md")), "S slim profile must not carry design.md");
  assert.ok(existsSync(join(archiveRoot, archived, "proposal.md")));

  // both artifacts exist and the full battery (incl. track-aware
  // plan-package + risk three-point checks) passes
  assert.equal(readJson(ctx.paths.systemSpec).change_id, CHANGE_ID);
  assert.equal(readJson(ctx.paths.impactMap).change_id, CHANGE_ID);
  const battery = runBattery(loadPack(ctx, { mode: "audit" }));
  assert.equal(battery.ok, true, renderBattery(battery));

  // metrics: no P2 window usage; 5 spawns total (p1p2, p3, T1, T2, p5)
  const metrics = readJson(ctx.paths.metrics);
  assert.equal(metrics.stations.find((s) => s.station === "p2").llm_windows, 0);
  assert.equal(metrics.totals.llm_windows, 5);
});

test("three-point decision: P3 package size upgrades the track (pure scorer)", () => {
  const policy = { risk: {}, tracks: {}, risk_protected_paths: [] };
  // R1 (B3 grill): counts are machine-derived from entries[], so the fixture
  // declares the 6-file / 1-feature / 1-contract surface it wants scored. The
  // risk_inputs summary deliberately under-reports (0/0/0) — the score must
  // ignore the self-report and count the real entries.
  const impactMap = {
    risk_inputs: { predicted_diff_lines: 90, predicted_files: 0, feature_count: 0, contract_count: 0, tests_planned: 1 },
    baseline_trust: { trusted: true, gaps: [] },
    entries: [
      {
        rq_id: "RQ-01",
        files: Array.from({ length: 6 }, (_, i) => ({ path: `src/m${i}.mjs`, action: "modify", reason: "r" })),
        features: ["f1"],
        contracts: ["c1"],
        tests: [],
      },
    ],
  };

  const p2 = decideTrack({ impactMap, policy });
  assert.equal(p2.inputs.predicted_files, 6, "machine count overrides the self-reported 0");
  assert.equal(p2.track, "S", JSON.stringify(p2.reasons)); // 90 lines (+1) + 6 files (+1) = 2 < M(3)
  assert.equal(p2.score, 2);

  const p3 = decideTrack({ impactMap, policy, currentTrack: p2.track, packageFacts: { tasks: 9, delta_files: 2 } });
  assert.equal(p3.track, "M", JSON.stringify(p3.reasons)); // +1 package_tasks_gt_8 ⇒ 3
  assert.ok(p3.reasons.some((r) => r.includes("package has 9 tasks")));
  assert.equal(p3.inputs.package_tasks, 9);

  const big = decideTrack({ impactMap, policy, currentTrack: p2.track, packageFacts: { tasks: 17, delta_files: 2 } });
  assert.equal(big.score, 5); // +1 (>8) +2 (>16)

  // monotonic: a small package never downgrades an upgraded track
  const down = decideTrack({ impactMap, policy, currentTrack: "M", packageFacts: { tasks: 1, delta_files: 1 } });
  assert.equal(down.track, "M");
});

test("protected path in the worktree: immediate T2 before any checkpoint; approval upgrades to L", { timeout: 180000 }, async () => {
  const root = makeScratchRepo(); // forced M, prejudge off (legacy pinning)
  const { queue } = setupStubEnv(root);
  writeQueue(queue, protectedPathResponses());

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);

  // immediate stop: T2/protected-path at p4, BEFORE the checkpoint ran
  assert.equal(state.run_status, "paused");
  assert.equal(state.pause.trigger, "T2", JSON.stringify(state.pause, null, 2).slice(0, 1500));
  assert.equal(state.pause.kind, "protected-path");
  assert.deepEqual(state.pause.data.paths, ["src/auth/token.mjs"]);
  let events = ctx.ledger.readAll();
  assert.ok(!events.some((e) => e.type === "run" && e.payload.label === "checkpoint-T1"),
    "the checkpoint must NOT have run — 即停 means before evidence, not after");

  // mirror `onw decide` approve (the TTY channel itself is human-only; tests
  // apply the same mutations through the driver's own ledger)
  ctx.ledger.append("decision", {
    trigger: "T2",
    pause_kind: "protected-path",
    station: "p4",
    choice: "approve",
    reason: "auth touch reviewed and accepted",
    answers: [],
    decided_via: "tty",
  });
  state.build.approved_protected_paths = [...state.pause.data.paths];
  ctx.ledger.append("track", { track: "L", forced: false, stage: "p4-protected-path" });
  state.track = "L";
  state.pause = null;
  state.run_status = "running";
  saveState(ctx, state);

  await runLoop(ctx, state);
  assert.equal(state.run_status, "landed", JSON.stringify(state.pause ?? state, null, 2).slice(0, 2000));
  assert.equal(state.track, "L");

  events = ctx.ledger.readAll();
  const stages = events.filter((e) => e.type === "track").map((e) => `${e.payload.track}@${e.payload.stage}`);
  assert.deepEqual(stages, ["M@p2-initial", "L@p4-protected-path"]);

  // the same approved path must not have re-paused: exactly one protected pause
  const protectedPauses = events.filter((e) => e.type === "pause" && e.payload.pause_kind === "protected-path");
  assert.equal(protectedPauses.length, 1);

  // battery: kind-matched L approval + protected-hits-imply-L all hold
  const battery = runBattery(loadPack(ctx, { mode: "audit" }));
  assert.equal(battery.ok, true, renderBattery(battery));
  const lastRisk = events.filter((e) => e.type === "risk").pop();
  assert.equal(lastRisk.payload.computed_track, "L");
  assert.ok(lastRisk.payload.inputs.protected_path_hits.includes("src/auth/token.mjs"));
});
