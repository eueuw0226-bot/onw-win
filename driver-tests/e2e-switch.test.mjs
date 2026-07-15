// Per-run e2e switch (P2). `onw start --e2e / --no-e2e` writes state.e2eOverride;
// e2eEnabledForRun resolves it against the policy default. A per-run override wins;
// absent (undefined) ⇒ the policy default stands, so a bare `onw start` is
// unchanged. Consumed by p5-prove (whether to RUN e2e) and p3-plan (whose negation
// decides whether to AUTHOR e2e tasks — no --no-e2e run should leave a dead spec).
//
// Motivation: the pilot chose "don't run e2e" at preflight but e2e still ran,
// because the only real switch was the global policy and nothing per-run fed it.

import { test } from "node:test";
import assert from "node:assert/strict";

import { e2eEnabledForRun } from "../driver/util.mjs";

const policyOn = { project: { e2e: { enable: true, argv: ["x"] } } };
const policyOff = { project: { e2e: { enable: false, argv: ["x"] } } };
const policyNoKey = { project: {} };

test("no override ⇒ follow the policy default (backward compatible)", () => {
  assert.equal(e2eEnabledForRun({}, policyOn), true, "policy on, no flag → on");
  assert.equal(e2eEnabledForRun({}, policyOff), false, "policy off, no flag → off");
  assert.equal(e2eEnabledForRun({ e2eOverride: undefined }, policyOn), true);
  assert.equal(e2eEnabledForRun({}, policyNoKey), false, "no e2e config ⇒ off");
});

test("--no-e2e (override=false) forces OFF even when policy is on", () => {
  assert.equal(e2eEnabledForRun({ e2eOverride: false }, policyOn), false);
});

test("--e2e (override=true) forces ON even when policy is off / absent", () => {
  assert.equal(e2eEnabledForRun({ e2eOverride: true }, policyOff), true);
  assert.equal(e2eEnabledForRun({ e2eOverride: true }, policyNoKey), true);
});

test("p3 'author e2e?' is exactly the negation of the run decision", () => {
  // p3-plan computes `e2eOffThisRun = !e2eEnabledForRun(...)`.
  assert.equal(!e2eEnabledForRun({ e2eOverride: false }, policyOn), true, "no-e2e run ⇒ do not author e2e");
  assert.equal(!e2eEnabledForRun({ e2eOverride: true }, policyOff), false, "forced-e2e run ⇒ author e2e");
  assert.equal(!e2eEnabledForRun({}, policyOff), true, "policy-off default ⇒ do not author e2e");
});

test("tolerates missing state / policy", () => {
  assert.equal(e2eEnabledForRun(undefined, policyOn), true);
  assert.equal(e2eEnabledForRun({}, undefined), false);
  assert.equal(e2eEnabledForRun(undefined, undefined), false);
});
