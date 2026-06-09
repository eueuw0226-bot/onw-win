// B2 (grill #7): the L-track standing gate renders a dedicated ≤200-line
// approval brief — the one human decision input the blueprint promises (§3 P3).
// A protected-path impact map drives the run to L; the run pauses at P3 with
// the brief on disk; approving lands it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { makeScratchRepo, writeQueue, setupStubEnv, lTrackResponses, CHANGE_ID } from "./helpers/scratch.mjs";
import { loadCtx, newRunState, saveState } from "../driver/context.mjs";
import { runLoop } from "../driver/machine.mjs";
import { loadPack, runBattery, renderBattery } from "../driver/gates/index.mjs";

test("L track: P3 renders a ≤200-line approval brief and pauses l-gate; approval lands", { timeout: 180000 }, async () => {
  // real tracks (forced:null) so the protected hit computes L at P2; prejudge
  // stays off (split topology). Explorers off so this test isolates the L-gate
  // brief (the protected-path explorer trigger lives in b2-explorers.test.mjs).
  const root = makeScratchRepo({
    policy: {
      tracks: { forced: null },
      explorers: { enable_when: { min_predicted_files: 999, min_contract_count: 999, any_trust_gap: false, any_protected_hit: false } },
    },
  });
  const { queue } = setupStubEnv(root);
  writeQueue(queue, lTrackResponses());

  const ctx = loadCtx(root, CHANGE_ID);
  const state = newRunState(ctx, "change-requests/story.md");
  saveState(ctx, state);
  await runLoop(ctx, state);

  // protected path in the impact map ⇒ computed L overrides forced M
  assert.equal(state.run_status, "paused", JSON.stringify(state.pause ?? state, null, 2).slice(0, 1500));
  assert.equal(state.pause.trigger, "T2");
  assert.equal(state.pause.kind, "l-gate");
  assert.equal(state.pause.station, "p3");
  assert.equal(state.track, "L");

  // the brief exists, is the promised content, and is ≤200 lines
  const briefPath = state.pause.data.approval_brief;
  const brief = readFileSync(briefPath, "utf8");
  const n = brief.split("\n").length;
  assert.ok(n <= 200, `approval brief is ${n} lines (> 200)`);
  assert.match(brief, /# L-track approval brief/);
  assert.match(brief, /Requirements \(verbatim story quotes\)/);
  assert.match(brief, /Why L \(risk reasons\)/);
  assert.match(brief, /Protected paths in scope/);
  assert.match(brief, /src\/auth\/scope\.mjs/);
  assert.match(brief, /Package summary/);
  // it carries the actual story quote, not a paraphrase
  assert.match(brief, /multiply function that returns the product/);

  // approve via the ledger (the TTY decide channel is human-only); the gate
  // matches pause_kind, so the decision must carry it
  ctx.ledger.append("decision", {
    trigger: "T2", pause_kind: "l-gate", station: "p3", choice: "approve",
    reason: "scope reviewed", answers: [], decided_via: "tty",
  });
  state.pause = null;
  state.run_status = "running";
  saveState(ctx, state);
  await runLoop(ctx, state);

  assert.equal(state.run_status, "landed", JSON.stringify(state.pause ?? state, null, 2).slice(0, 2000));
  assert.equal(state.track, "L");

  // battery passes: L gate kind-matched, FAIL→PASS present on the L track
  const battery = runBattery(loadPack(ctx, { mode: "audit" }));
  assert.equal(battery.ok, true, renderBattery(battery));
});
