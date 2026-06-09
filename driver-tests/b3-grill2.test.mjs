// B3 grill round 2 (blueprint-vs-code, 2026-06-09). Two findings in the
// differentiating core (§4 risk model) get locked here:
//   R1 — the score's blast-radius/file counts are MACHINE-DERIVED from the
//        existence-verified impact-map entries[], not read from the agent's
//        risk_inputs summary. An agent cannot under-state its own surface to
//        score onto a cheaper track.
//   R6 — every one of §4's seven protected families forces at least L. The
//        earlier policy only covered four; crypto keys / API contract / shared
//        DTO had no glob, so "命中即至少 L" silently never fired for them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

import { decideTrack, scoreRisk } from "../driver/risk.mjs";
import { readJson } from "../driver/util.mjs";
import { FRAMEWORK_ROOT } from "./helpers/scratch.mjs";

// minimal policy: default weights/thresholds (M:3, L:7), no protected paths —
// isolates the count logic from protected-path forcing.
const BARE = { risk: {}, tracks: {}, risk_protected_paths: [] };

// --- R1: counts come from entries[], never the self-report ------------------

test("R1: an agent that under-reports feature/contract counts cannot lower its track", () => {
  // risk_inputs claims a trivial 0/0/0 surface; entries[] declare 5 features +
  // 3 contracts. If the self-report were trusted the score is 0 (S). The
  // machine count must drive it to M.
  const impactMap = {
    risk_inputs: { predicted_diff_lines: 5, predicted_files: 0, feature_count: 0, contract_count: 0, tests_planned: 1, notes: "" },
    baseline_trust: { trusted: true, gaps: [] },
    entries: [
      {
        rq_id: "RQ-01",
        files: [{ path: "src/a.mjs", action: "modify", reason: "r" }],
        features: ["f1", "f2", "f3", "f4", "f5"],
        contracts: ["c1", "c2", "c3"],
        tests: [],
      },
    ],
  };

  const r = decideTrack({ impactMap, policy: BARE });
  assert.equal(r.inputs.feature_count, 5, "feature_count counted from entries, not the self-reported 0");
  assert.equal(r.inputs.contract_count, 3, "contract_count counted from entries, not the self-reported 0");
  assert.equal(r.score, 4, JSON.stringify(r.reasons)); // +2 feature excess (cap) +2 contract excess (cap)
  assert.equal(r.track, "M", "machine counts push it to M; the self-report would have left it S");
});

test("R1: predicted_files counts only changed files (modify|create), not reads, and ignores the self-report", () => {
  const impactMap = {
    risk_inputs: { predicted_diff_lines: 5, predicted_files: 99, feature_count: 0, contract_count: 0, tests_planned: 1, notes: "" },
    baseline_trust: { trusted: true, gaps: [] },
    entries: [
      {
        rq_id: "RQ-01",
        files: [
          { path: "src/a.mjs", action: "modify", reason: "r" },
          { path: "src/b.mjs", action: "create", reason: "r" },
          { path: "src/c.mjs", action: "read", reason: "context only" },
        ],
        features: [],
        contracts: [],
        tests: [],
      },
    ],
  };

  const r = scoreRisk({ impactMap, policy: BARE });
  assert.equal(r.inputs.predicted_files, 2, "modify+create count; the read is context, the self-reported 99 is ignored");
});

test("R1: duplicate file paths across RQ entries are de-duped in the change-file count", () => {
  const impactMap = {
    risk_inputs: { predicted_diff_lines: 5, predicted_files: 0, feature_count: 0, contract_count: 0, tests_planned: 1, notes: "" },
    baseline_trust: { trusted: true, gaps: [] },
    entries: [
      { rq_id: "RQ-01", files: [{ path: "src/shared.mjs", action: "modify", reason: "r" }], features: ["x"], contracts: [], tests: [] },
      { rq_id: "RQ-02", files: [{ path: "src/shared.mjs", action: "modify", reason: "r" }], features: ["x"], contracts: [], tests: [] },
    ],
  };
  const r = scoreRisk({ impactMap, policy: BARE });
  assert.equal(r.inputs.predicted_files, 1, "the same file touched by two RQs is one changed file");
  assert.equal(r.inputs.feature_count, 1, "the same feature named by two RQs is one feature");
});

// --- R6: all seven §4 protected families force at least L -------------------

test("R6: the real policy.json forces L for every §4 protected family", () => {
  const policy = readJson(join(FRAMEWORK_ROOT, "policy.json"));
  assert.equal(policy.tracks?.forced ?? null, null, "real policy runs unforced tracks");

  const mapTouching = (path) => ({
    risk_inputs: { predicted_diff_lines: 5, predicted_files: 0, feature_count: 0, contract_count: 0, tests_planned: 1, notes: "" },
    baseline_trust: { trusted: true, gaps: [] },
    entries: [{ rq_id: "RQ-01", files: [{ path, action: "modify", reason: "r" }], features: [], contracts: [], tests: [] }],
  });

  // blueprint §4: auth/authz, crypto keys, migration, payment, CI config,
  // API contract, shared DTO — each, on its own, must compute at least L.
  const families = [
    ["auth", "src/auth/login.mjs"],
    ["authz", "src/authz/policy.mjs"],
    ["migration (dir)", "db/migrations/001_init.sql"],
    ["migration (file)", "db/migration.sql"],
    ["payment (dir)", "src/payment/charge.mjs"],
    ["payment (file)", "billing/payment.ts"],
    ["CI config", ".github/workflows/ci.yml"],
    ["crypto key (.pem)", "config/secrets/db.pem"],
    ["crypto key (.key)", "certs/server.key"],
    ["API contract (openapi)", "api/openapi.yaml"],
    ["API contract (.proto)", "proto/user.proto"],
    ["API contract (.graphql)", "schema/schema.graphql"],
    ["shared DTO (dir)", "src/dto/user.mjs"],
    ["shared DTO (suffix)", "src/models/user.dto.ts"],
  ];

  for (const [family, path] of families) {
    const r = decideTrack({ impactMap: mapTouching(path), policy });
    assert.equal(r.computed_track, "L", `${family} (${path}) must force computed L`);
    assert.ok(r.inputs.protected_path_hits.includes(path), `${family} (${path}) must be recorded as a protected hit`);
  }
});

test("R6: a protected hit forces L even when the size score alone would be S", () => {
  const policy = readJson(join(FRAMEWORK_ROOT, "policy.json"));
  const impactMap = {
    // tiny additive change — size score 0 — but it touches a DTO
    risk_inputs: { predicted_diff_lines: 3, predicted_files: 0, feature_count: 0, contract_count: 0, tests_planned: 1, notes: "" },
    baseline_trust: { trusted: true, gaps: [] },
    entries: [{ rq_id: "RQ-01", files: [{ path: "src/dto/order.mjs", action: "modify", reason: "r" }], features: ["order"], contracts: [], tests: [] }],
  };
  const r = decideTrack({ impactMap, policy });
  assert.equal(r.score, 0, JSON.stringify(r.reasons));
  assert.equal(r.computed_track, "L", "protected hit overrides a low size score");
});
