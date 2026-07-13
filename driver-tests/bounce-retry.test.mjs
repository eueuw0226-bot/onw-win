// Bounce-quota retry (pilot run: us040-monthly-dashboard-cg4 could not land).
//
// A P5 bounce sets state.build.bounces; when it exceeds the ceiling, fixLoop's
// guard (which sits BEFORE the fix window, before drainHints) pauses T1
// bounce-quota. The old `retry` only reset consecutive_red/total_red and left
// `bounces` untouched — so resume re-tripped the same guard, re-ran the
// diagnostician, and NEVER ran a fix window: the authoritative human hint sat in
// pending_hints forever and the one-line fix was never applied (dead loop).
//
// Three fixes, all funnelled through the pure helpers exported from p4-build.mjs:
//   A1 — a bounce-quota retry grants ONE more fix round (bounce_grants raises the
//        ceiling) WITHOUT lowering `bounces` (it still feeds the P4-tail risk
//        re-judge + metrics).
//   A2 — the guard diagnoses ONCE per `bounces` value (last_bounce_diagnosed),
//        so re-tripping it does not pile up contradictory auto-hints.
//   A3 — a typed human reason is authoritative and REPLACES queued auto-hints.

import { test } from "node:test";
import assert from "node:assert/strict";

import { bounceCeiling, applyBuildQuotaRetry } from "../driver/stations/p4-build.mjs";

const POLICY = { quotas: { bounce_max: 2 } };

test("bounceCeiling = bounce_max + grants, with sane defaults", () => {
  assert.equal(bounceCeiling({}, POLICY), 2, "no grants → bounce_max");
  assert.equal(bounceCeiling({ bounce_grants: 1 }, POLICY), 3, "one grant lifts the ceiling by one");
  assert.equal(bounceCeiling({ bounce_grants: 3 }, POLICY), 5);
  assert.equal(bounceCeiling({}, {}), 2, "bounce_max defaults to 2 when policy omits it");
  assert.equal(bounceCeiling({ bounce_grants: 2 }, undefined), 4, "tolerates a missing policy");
});

test("A1: a bounce-quota retry admits a bounce that previously exceeded the ceiling", () => {
  const build = { bounces: 3, bounce_grants: 0, consecutive_red: 2, total_red: 5, pending_hints: [] };
  // pre-retry: this is exactly the dead-loop condition the guard trips on.
  assert.ok(build.bounces > bounceCeiling(build, POLICY), "3 > 2 → guard would pause (dead loop)");
  applyBuildQuotaRetry(build, { kind: "bounce-quota", reason: "" });
  assert.equal(build.bounce_grants, 1, "retry grants one more round");
  assert.equal(build.bounces, 3, "bounces is NEVER lowered (feeds risk re-judge + metrics)");
  assert.ok(!(build.bounces > bounceCeiling(build, POLICY)), "3 > 3 is false → guard now lets a fix round run");
});

test("A3: a typed reason on a bounce-quota retry REPLACES queued auto-hints", () => {
  const build = {
    bounces: 3,
    bounce_grants: 0,
    consecutive_red: 4,
    total_red: 9,
    pending_hints: ["auto: rework the mobile CSS", "auto: switch to Antd Row/Col"],
    last_auto_hint: "auto: switch to Antd Row/Col",
  };
  applyBuildQuotaRetry(build, { kind: "bounce-quota", reason: "  FIX: formatShare → Math.round  " });
  assert.deepEqual(build.pending_hints, ["FIX: formatShare → Math.round"], "human hint replaces the machine guesses, trimmed");
  assert.equal(build.last_auto_hint, null, "stale auto hint cleared");
  assert.equal(build.consecutive_red, 0);
  assert.equal(build.total_red, 0);
  assert.equal(build.bounce_grants, 1);
});

test("a bounce-quota retry WITHOUT a reason keeps the (single, deduped) queued auto-hint", () => {
  const build = { bounces: 3, bounce_grants: 0, consecutive_red: 3, total_red: 6, pending_hints: ["auto: the one queued diagnosis"] };
  applyBuildQuotaRetry(build, { kind: "bounce-quota", reason: "" });
  assert.deepEqual(build.pending_hints, ["auto: the one queued diagnosis"], "no reason → apply the queued auto-diagnosis as-is");
  assert.equal(build.bounce_grants, 1, "still grants a round so the guard passes");
});

test("checkpoint-quota retry appends (does not replace) and never grants a bounce", () => {
  const build = { bounces: 1, bounce_grants: 0, consecutive_red: 3, total_red: 10, pending_hints: ["auto: already-tried checkpoint hint"] };
  applyBuildQuotaRetry(build, { kind: "checkpoint-quota", reason: "human: a different root cause" });
  assert.deepEqual(
    build.pending_hints,
    ["auto: already-tried checkpoint hint", "human: a different root cause"],
    "checkpoint keeps the alongside-append contract",
  );
  assert.equal(build.bounce_grants, 0, "checkpoint retry does not lift the bounce ceiling");
  assert.equal(build.consecutive_red, 0);
  assert.equal(build.total_red, 0);
});

test("applyBuildQuotaRetry tolerates a null build state", () => {
  assert.doesNotThrow(() => applyBuildQuotaRetry(null, { kind: "bounce-quota", reason: "x" }));
  assert.equal(applyBuildQuotaRetry(undefined, { kind: "bounce-quota", reason: "x" }), undefined);
});
