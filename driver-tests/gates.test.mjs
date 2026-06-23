// Gate battery tests (B1-3): a synthetic-but-consistent LANDED evidence
// factory, then one adversarial mutation per test — fake run_id, forged IDs,
// schema bypass (edit-after-accept), log edits, proven-diff drift. Each test
// asserts the EXACT gate/check that must catch it.
//
// The factory appends through the real Ledger (valid chain + HMAC), so every
// mutation tests the gate it targets, not chain verification as a side effect.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync, cpSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

import { loadCtx } from "../driver/context.mjs";
import { loadPack, runBattery, renderBattery, CURRENT_PROTOCOL } from "../driver/gates/index.mjs";
import { canonicalJson, sha256Hex, writeJson, isTestFile, canonicalPath, keyPath } from "../driver/util.mjs";
import { FRAMEWORK_ROOT, gitq } from "./helpers/scratch.mjs";
import { recordsImplementedFiles, parseStepResults, classifyCheckpoint, renderHintContent, drainHints, attachFailToPassPairs, loadConventions, runDiagnostician, planRed } from "../driver/stations/p4-build.mjs";
import { provision, teardown } from "../driver/provision.mjs";

const ID = "demo-change";
const STORY_QUOTE_1 = "I want a multiply function that returns the product of two numbers";
const STORY_QUOTE_2 = "existing add behavior unchanged";

let runCounter = 0;

function makeLandedEvidence({
  provenDrift = false,
  skipWindows = false,
  protocol = CURRENT_PROTOCOL,
  track = "M",
  stripFailToPass = false,
  lPauseKind = "l-gate",
  lDecisionKind = null, // defaults to lPauseKind (consistent pair)
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "onw-gates-"));
  process.env.ONW_KEY_DIR = join(root, ".keys");
  gitq(root, "init", "-b", "main");

  // --- target repo content + ARCHIVED openspec package ----------------------
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "tests"), { recursive: true });
  mkdirSync(join(root, "change-requests"), { recursive: true });
  writeFileSync(join(root, "src", "x.mjs"), "export const x = 1;\n");
  writeFileSync(join(root, "tests", "x.test.mjs"), "// test\n");
  writeFileSync(
    join(root, "change-requests", "story.md"),
    `# Story\n\nAs a user ${STORY_QUOTE_1}, with ${STORY_QUOTE_2}.\n`,
  );
  const arch = join(root, "openspec", "changes", "archive", `2026-06-07-${ID}`);
  mkdirSync(join(arch, "specs", "cap"), { recursive: true });
  writeFileSync(join(arch, "proposal.md"), "# Proposal\n");
  writeFileSync(join(arch, "design.md"), "# Design\n");
  writeFileSync(
    join(arch, "tasks.md"),
    "# Tasks\n\n- [x] T1 [test] failing test first\n- [x] T2 [impl] implement\n",
  );
  writeFileSync(join(arch, "specs", "cap", "spec.md"), "## ADDED Requirements\n\n### Requirement: X\nSHALL X.\n\n#### Scenario: x\n- **WHEN** x\n- **THEN** x\n");

  const ow = join(root, "one-n-workflow");
  mkdirSync(ow, { recursive: true });
  cpSync(join(FRAMEWORK_ROOT, "policy.json"), join(ow, "policy.json"));
  cpSync(join(FRAMEWORK_ROOT, "schemas"), join(ow, "schemas"), { recursive: true });

  gitq(root, "add", "-A");
  gitq(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "base");

  // real --no-ff merge commit (the land gate checks parents in git)
  gitq(root, "checkout", "-b", `change/${ID}`);
  writeFileSync(join(root, "src", "x.mjs"), "export const x = 1;\nexport const y = 2;\n");
  gitq(root, "add", "-A");
  gitq(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "change");
  gitq(root, "checkout", "main");
  gitq(root, "-c", "user.name=t", "-c", "user.email=t@t", "merge", "--no-ff", "-m", "merge", `change/${ID}`);
  const mergeSha = gitq(root, "rev-parse", "HEAD").trim();

  // --- evidence: chain + artifacts ------------------------------------------
  const ctx = loadCtx(root, ID);
  const L = ctx.ledger;
  const runsDir = join(ctx.evidenceDir, "runs");
  mkdirSync(runsDir, { recursive: true });
  mkdirSync(ctx.paths.artifactsDir, { recursive: true });

  const addRun = (station, label, exit = 0) => {
    runCounter += 1;
    const runId = `run-${String(runCounter).padStart(3, "0")}`;
    const log = `# run_id: ${runId}\n# label: ${label}\nexit=${exit}\n`;
    writeFileSync(join(runsDir, `${runId}.log`), log);
    L.append("run", {
      run_id: runId,
      station,
      label,
      argv: ["npm", "test"],
      cwd: root,
      exit_code: exit,
      timed_out: false,
      duration_ms: 5,
      output_sha256: sha256Hex(log),
      log_path: join(runsDir, `${runId}.log`),
    });
    return runId;
  };
  const accept = (station, artifact, path, value) =>
    L.append("artifact_accept", { station, artifact, path, sha256: sha256Hex(canonicalJson(value)), usage: null, window_log: null });
  const win = (station, label) => {
    if (skipWindows) return;
    L.append("window", {
      station, label, adapter: "codex-exec", ok: true, exit_code: 0, timed_out: false,
      schema_ok: true, blocked: false, session_id: "sess", turns: 1,
      input_tokens: 10, cached_input_tokens: 0, output_tokens: 5, duration_ms: 5,
    });
  };
  const verdict = (station, kind, id, v, runIds, confidence = null, note = "") =>
    L.append("verdict", { station, subject_kind: kind, subject_id: id, verdict: v, run_ids: runIds, confidence, note });

  // p0
  L.append("pin", { scope: "one-n-workflow", protocol, tree_hash: "f".repeat(64), file_count: 1 });
  L.append("pin", { scope: "specs-baseline", tree_hash: "e".repeat(64), file_count: 1 });
  L.append("station_start", { station: "p0", attempt: 1 });
  const baseline = addRun("p0", "baseline-fullsuite", 0);
  verdict("p0", "station", "baseline", "pass", [baseline]);

  // p1
  L.append("station_start", { station: "p1", attempt: 1 });
  win("p1", "p1-frame-a1");
  const systemSpec = {
    change_id: ID,
    title: "Demo",
    rqs: [
      { rq_id: "RQ-01", statement: "multiply exists", user_story_quote: STORY_QUOTE_1, acceptance: ["AC1"], kind: "functional" },
      { rq_id: "RQ-02", statement: "add unchanged", user_story_quote: STORY_QUOTE_2, acceptance: ["AC2"], kind: "compatibility" },
    ],
    open_questions: [],
    non_goals: [],
  };
  writeJson(ctx.paths.systemSpec, systemSpec);
  accept("p1", "system-spec", ctx.paths.systemSpec, systemSpec);

  // p2
  L.append("station_start", { station: "p2", attempt: 1 });
  win("p2", "p2-map-a1");
  const impactMap = {
    change_id: ID,
    entries: [
      { rq_id: "RQ-01", files: [{ path: "src/x.mjs", action: "modify", reason: "add y" }], features: ["calc"], contracts: ["api"], tests: [{ path: "tests/x.test.mjs", action: "modify", note: "n" }] },
      { rq_id: "RQ-02", files: [{ path: "src/x.mjs", action: "read", reason: "keep x" }], features: ["calc"], contracts: [], tests: [{ path: "tests/x.test.mjs", action: "modify", note: "n" }] },
    ],
    test_infra: { runner: "node --test", command: "npm test", notes: "zero-dep" },
    baseline_trust: { scope_note: "pinned", trusted: true, gaps: [] },
    risk_inputs: { predicted_diff_lines: 10, predicted_files: 1, feature_count: 1, contract_count: 1, tests_planned: 1, notes: "small" },
  };
  writeJson(ctx.paths.impactMap, impactMap);
  accept("p2", "impact-map", ctx.paths.impactMap, impactMap);
  const riskInputs = {
    predicted_diff_lines: 10, predicted_files: 1, feature_count: 1, contract_count: 1,
    tests_planned: 1, baseline_trusted: true, trust_gaps_blocking: 0,
    protected_path_hits: [], actual_diff_lines: 2, actual_files: 1,
  };
  L.append("risk", { station: "p2", inputs: { ...riskInputs, actual_diff_lines: null, actual_files: null }, score: 0, computed_track: "S" });
  L.append("track", { track, forced: track === "M", stage: "p2-initial" });

  // p3
  L.append("station_start", { station: "p3", attempt: 1 });
  win("p3", "p3-plan-a1");
  const validateRun = addRun("p3", "openspec-validate-strict", 0);
  verdict("p3", "station", "openspec-validate", "pass", [validateRun]);
  const planHandoff = { change_id: ID, capabilities: ["cap"], rq_rows: [], deferrals: [], notes: "" };
  accept("p3", "plan-handoff", join(root, "openspec", "changes", ID), planHandoff);
  // B2 three-point decision: protocol-3 evidence carries a P3 package re-judge
  L.append("risk", {
    station: "p3",
    inputs: { ...riskInputs, actual_diff_lines: null, actual_files: null, package_tasks: 2, package_delta_files: 1 },
    score: 0,
    computed_track: "S",
  });

  // L track: the standing human gate sits post-plan (blueprint §3 P3) — the
  // synthetic chain must carry the pause/decision pair with structured kinds.
  if (track === "L") {
    L.append("pause", { trigger: "T2", pause_kind: lPauseKind, station: "p3", reason: "L-track standing approval point", options: ["approve", "abort"] });
    L.append("decision", { trigger: "T2", pause_kind: lDecisionKind ?? lPauseKind, station: "p3", choice: "approve", reason: "reviewed", answers: [], decided_via: "tty" });
  }

  // p4
  L.append("station_start", { station: "p4", attempt: 1 });
  win("p4", "p4-T1-r0");
  const redRun = addRun("p4", "checkpoint-T1", 1);
  verdict("p4", "task", "T1", "expected_fail", [redRun], null, "FAIL leg");
  win("p4", "p4-T2-r0");
  const greenRun = addRun("p4", "checkpoint-T2", 0);
  verdict("p4", "task", "T2", "pass", [greenRun]);
  const finalP4 = addRun("p4", "p4-final-fullsuite", 0);
  verdict("p4", "station", "p4-final", "pass", [finalP4]);
  L.append("risk", { station: "p4", inputs: riskInputs, score: 0, computed_track: "S" });
  const riskFile = { inputs: riskInputs, score: 0, reasons: [], computed_track: "S", forced_track: track === "M" ? "M" : null, track };
  writeJson(ctx.paths.risk, riskFile);
  accept("p4", "risk", ctx.paths.risk, riskFile);

  // p5
  L.append("station_start", { station: "p5", attempt: 1 });
  const fullsuite = addRun("p5", "p5-fullsuite", 0);
  verdict("p5", "station", "p5-fullsuite", "pass", [fullsuite]);
  win("p5", "p5-prove-a1");
  const proveReport = {
    change_id: ID,
    rq_verdicts: [
      { rq_id: "RQ-01", expectation: "multiply", binary_checks: [{ check: "multiply(3,4)===12", result: "pass" }], verdict: "pass", confidence: 0.9, evidence: ["e"], issues: [] },
      { rq_id: "RQ-02", expectation: "add unchanged", binary_checks: [{ check: "add(1,2)===3", result: "pass" }], verdict: "pass", confidence: 0.92, evidence: ["e"], issues: [] },
    ],
    code_vs_story: { alignment: "aligned", findings: [] },
    tests_touched_assessment: "covered",
    overall_confidence: 0.9,
    summary: "ok",
  };
  const provePath = join(ctx.paths.artifactsDir, "prove-report.json");
  writeJson(provePath, proveReport);
  accept("p5", "prove-report", provePath, proveReport);
  const diffSha = sha256Hex("the-judged-diff");
  L.append("claim", { station: "p5", kind: "proven_diff", by: "driver", diff_sha256: diffSha, diff_bytes: 14, diff_files: 1, diff_lines: 2 });
  verdict("p5", "rq", "RQ-01", "pass", [fullsuite, greenRun], 0.9);
  verdict("p5", "rq", "RQ-02", "pass", [fullsuite, greenRun], 0.92);
  const pairs = stripFailToPass ? [] : [{ red_run_id: redRun, green_run_id: greenRun }];
  const rqLedger = {
    change_id: ID,
    rows: [
      {
        rq_id: "RQ-01",
        user_story_quote: STORY_QUOTE_1,
        openspec_refs: ["cap: Requirement: X"],
        plan: { delta_files: [`openspec/changes/${ID}/specs/cap/spec.md`], task_ids: ["T1", "T2"], test_refs: ["tests/x.test.mjs"] },
        implemented: { checkpoint_run_ids: [redRun, greenRun], files: ["src/x.mjs"], fail_to_pass: structuredClone(pairs) },
        verified: { verdict: "pass", run_ids: [fullsuite, greenRun], confidence: 0.9 },
        grill: { alignment: "aligned", evidence: ["e"] },
        deferral: null,
      },
      {
        rq_id: "RQ-02",
        user_story_quote: STORY_QUOTE_2,
        openspec_refs: ["cap: Requirement: X"],
        plan: { delta_files: [`openspec/changes/${ID}/specs/cap/spec.md`], task_ids: ["T1", "T2"], test_refs: ["tests/x.test.mjs"] },
        implemented: { checkpoint_run_ids: [redRun, greenRun], files: ["src/x.mjs"], fail_to_pass: structuredClone(pairs) },
        verified: { verdict: "pass", run_ids: [fullsuite, greenRun], confidence: 0.92 },
        grill: { alignment: "aligned", evidence: ["e"] },
        deferral: null,
      },
    ],
  };
  writeJson(ctx.paths.rqLedger, rqLedger);
  accept("p5", "rq-ledger", ctx.paths.rqLedger, rqLedger);

  // p6
  L.append("station_start", { station: "p6", attempt: 1 });
  const finalRun = addRun("p6", "p6-final-fullsuite-main", 0);
  verdict("p6", "station", "p6-final", "pass", [finalRun]);
  L.append("pin", { scope: "specs-baseline-post-land", tree_hash: "d".repeat(64), file_count: 1 });
  L.append("land", {
    merge_commit: mergeSha,
    final_run_id: finalRun,
    archived: true,
    specs_tree_hash: "d".repeat(64),
    proven_diff_sha256: provenDrift ? "0".repeat(64) : diffSha,
    diff_files: 1,
    diff_lines: 2,
  });

  writeJson(ctx.paths.runState, {
    schema: 1, change_id: ID, story_path: "change-requests/story.md",
    run_status: "landed", station: "p6", windows: [],
  });

  return { root, ctx, rqLedger, proveReport, fullsuite, redRun, greenRun };
}

function audit(ctx) {
  return runBattery(loadPack(ctx, { mode: "audit" }));
}

function failing(result, gateId) {
  const g = result.gates.find((x) => x.gate === gateId);
  return (g?.checks ?? []).filter((c) => !c.pass).map((c) => c.id);
}

// --- control ---------------------------------------------------------------

test("control: consistent synthetic landed evidence passes the full battery", () => {
  const { ctx } = makeLandedEvidence();
  const result = audit(ctx);
  assert.equal(result.ok, true, `battery must pass clean evidence:\n${renderBattery(result)}`);
  assert.equal(result.protocol, 3);
});

test("era regression: protocol-2 evidence still passes, FAIL→PASS check explicitly skipped", () => {
  const { ctx } = makeLandedEvidence({ protocol: 2, stripFailToPass: true });
  const result = audit(ctx);
  assert.equal(result.ok, true, `pre-B2 evidence must not fail a newer era's audit:\n${renderBattery(result)}`);
  const rq = result.gates.find((g) => g.gate === "rq-ledger");
  const c = rq.checks.find((x) => x.id === "fail-to-pass-pairs-present");
  assert.equal(c?.skipped, true, "the era skip must be explicit, never silent");
  assert.match(c.detail, /protocol 2/);
});

test("control: `onw audit` CLI exits 0 on clean evidence", () => {
  const { root } = makeLandedEvidence();
  const out = execFileSync("node", [join(FRAMEWORK_ROOT, "bin", "onw.mjs"), "audit", ID], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ONW_KEY_DIR: join(root, ".keys") },
  });
  assert.match(out, /battery: \d+\/\d+ gates PASS/);
});

// --- 假 run_id（fake citations） --------------------------------------------

test("adversarial: verdict citing a nonexistent run_id is caught", () => {
  const { ctx } = makeLandedEvidence();
  ctx.ledger.append("verdict", { station: "p5", subject_kind: "rq", subject_id: "RQ-01", verdict: "pass", run_ids: ["run-nope"], confidence: 0.99, note: "forged" });
  // keep land last? the forged verdict now sits after land — chain gate's
  // land-seals check would ALSO fire; assert the citation check specifically.
  const result = audit(ctx);
  assert.equal(result.ok, false);
  assert.ok(failing(result, "run-citations").includes("citations-resolve"), renderBattery(result));
});

test("adversarial: PASS verdict standing on a red run is caught (polarity)", () => {
  const { ctx, redRun } = makeLandedEvidence();
  ctx.ledger.append("verdict", { station: "p5", subject_kind: "rq", subject_id: "RQ-02", verdict: "pass", run_ids: [redRun], confidence: 0.99, note: "dishonest" });
  const result = audit(ctx);
  assert.ok(failing(result, "run-citations").includes("pass-polarity"), renderBattery(result));
});

test("adversarial: expected_fail citing only green runs is caught", () => {
  const { ctx, greenRun } = makeLandedEvidence();
  ctx.ledger.append("verdict", { station: "p4", subject_kind: "task", subject_id: "T9", verdict: "expected_fail", run_ids: [greenRun], confidence: null, note: "fake FAIL leg" });
  const result = audit(ctx);
  assert.ok(failing(result, "run-citations").includes("expected-fail-polarity"), renderBattery(result));
});

test("adversarial: editing a recorded run log after the fact is caught (sha re-hash)", () => {
  const { ctx, fullsuite } = makeLandedEvidence();
  appendFileSync(join(ctx.evidenceDir, "runs", `${fullsuite}.log`), "\n# (edited to look greener)\n");
  const result = audit(ctx);
  assert.ok(failing(result, "run-citations").includes("run-logs-hash-match"), renderBattery(result));
});

// --- 繞 schema（edit-after-accept） ------------------------------------------

test("adversarial: schema-valid edit AFTER acceptance is caught by the hash, not the schema", () => {
  const { ctx, rqLedger } = makeLandedEvidence();
  const tampered = structuredClone(rqLedger);
  tampered.rows[0].verified.confidence = 0.99; // still perfectly schema-valid
  writeJson(ctx.paths.rqLedger, tampered); // NO re-accept event
  const result = audit(ctx);
  assert.ok(failing(result, "artifacts").includes("rq-ledger-hash-vs-accept"), renderBattery(result));
});

// --- 湊 ID（forged identifiers） ---------------------------------------------

test("adversarial: duplicate rq_id rows are caught even when re-accepted by a key holder", () => {
  const { ctx, rqLedger } = makeLandedEvidence();
  const tampered = structuredClone(rqLedger);
  tampered.rows.push(structuredClone(tampered.rows[0])); // second RQ-01
  writeJson(ctx.paths.rqLedger, tampered);
  ctx.ledger.append("artifact_accept", { station: "p5", artifact: "rq-ledger", path: ctx.paths.rqLedger, sha256: sha256Hex(canonicalJson(tampered)), usage: null, window_log: null });
  const result = audit(ctx);
  assert.ok(failing(result, "rq-ledger").includes("no-duplicate-rq-ids"), renderBattery(result));
});

test("adversarial: RQ row not present in system-spec is caught", () => {
  const { ctx, rqLedger } = makeLandedEvidence();
  const tampered = structuredClone(rqLedger);
  const ghost = structuredClone(tampered.rows[0]);
  ghost.rq_id = "RQ-99";
  tampered.rows.push(ghost);
  writeJson(ctx.paths.rqLedger, tampered);
  ctx.ledger.append("artifact_accept", { station: "p5", artifact: "rq-ledger", path: ctx.paths.rqLedger, sha256: sha256Hex(canonicalJson(tampered)), usage: null, window_log: null });
  const result = audit(ctx);
  assert.ok(failing(result, "rq-ledger").includes("no-unknown-rq-rows"), renderBattery(result));
});

test("adversarial: duplicate task ids in tasks.md are caught", () => {
  const { ctx, root } = makeLandedEvidence();
  const tasksPath = join(root, "openspec", "changes", "archive", `2026-06-07-${ID}`, "tasks.md");
  writeFileSync(tasksPath, "# Tasks\n\n- [x] T1 [test] one\n- [x] T1 [test] one again\n- [x] T2 [impl] two\n");
  const result = audit(ctx);
  assert.ok(failing(result, "plan-package").includes("tasks-ids-unique"), renderBattery(result));
});

test("adversarial: deferral citing a non-decision event seq is caught", () => {
  const { ctx, rqLedger } = makeLandedEvidence();
  const tampered = structuredClone(rqLedger);
  tampered.rows[1].deferral = { reason: "fake", decision_event_seq: 1 }; // seq 1 is a pin
  writeJson(ctx.paths.rqLedger, tampered);
  ctx.ledger.append("artifact_accept", { station: "p5", artifact: "rq-ledger", path: ctx.paths.rqLedger, sha256: sha256Hex(canonicalJson(tampered)), usage: null, window_log: null });
  const result = audit(ctx);
  assert.equal(result.ok, false);
  assert.ok(failing(result, "rq-ledger").includes("deferrals-cite-real-decisions"), renderBattery(result));
});

// --- prove-what-you-land ------------------------------------------------------

test("adversarial: landed diff differing from the judged diff is caught", () => {
  const { ctx } = makeLandedEvidence({ provenDrift: true });
  const result = audit(ctx);
  assert.ok(failing(result, "land").includes("proven-diff-is-landed-diff"), renderBattery(result));
});

// --- 窗事件（protocol 2 visibility） -----------------------------------------

test("protocol 2 landed evidence without window events fails the chain gate", () => {
  const { ctx } = makeLandedEvidence({ skipWindows: true });
  const result = audit(ctx);
  assert.ok(failing(result, "chain").includes("windows-recorded"), renderBattery(result));
});

// --- fail_to_pass pair honesty ------------------------------------------------

test("adversarial: M-track evidence stripped of FAIL→PASS pairs is caught (B2 hard invariant)", () => {
  // Even a key holder re-accepting the stripped ledger must not pass: the
  // pair requirement is structural on M/L, not a hash question (grill #3).
  const { ctx } = makeLandedEvidence({ stripFailToPass: true });
  const result = audit(ctx);
  assert.equal(result.ok, false);
  assert.ok(failing(result, "rq-ledger").includes("fail-to-pass-pairs-present"), renderBattery(result));
});

test("S-track evidence without FAIL→PASS pairs is tolerated with an explicit skip (best-effort)", () => {
  const { ctx } = makeLandedEvidence({ track: "S", stripFailToPass: true });
  const result = audit(ctx);
  assert.equal(result.ok, true, renderBattery(result));
  const rq = result.gates.find((g) => g.gate === "rq-ledger");
  const c = rq.checks.find((x) => x.id === "fail-to-pass-pairs-present");
  assert.equal(c?.skipped, true);
  assert.match(c.detail, /track S/);
});

// --- pause_kind discipline (B2, protocol 3) -----------------------------------

test("control: L-track evidence with a kind-matched l-gate approval passes", () => {
  const { ctx } = makeLandedEvidence({ track: "L" });
  const result = audit(ctx);
  assert.equal(result.ok, true, renderBattery(result));
});

test("adversarial: a step-boundary T2 approval must NOT satisfy the standing L gate", () => {
  // consistent pause/decision pair, but the kind is a step-mode boundary —
  // before pause_kind this prose-free distinction was impossible (B1 TODO).
  const { ctx } = makeLandedEvidence({ track: "L", lPauseKind: "step-boundary" });
  const result = audit(ctx);
  assert.equal(result.ok, false);
  assert.ok(failing(result, "risk").includes("l-track-has-t2-approval"), renderBattery(result));
});

test("adversarial: decision claiming a different kind than its pause is caught", () => {
  const { ctx } = makeLandedEvidence({ track: "L", lPauseKind: "l-gate", lDecisionKind: "step-boundary" });
  const result = audit(ctx);
  assert.equal(result.ok, false);
  assert.ok(failing(result, "decisions").includes("decision-kind-matches-pause"), renderBattery(result));
});

test("adversarial: a track downgrade (even with a valid chain) is caught by track-only-upgrades", () => {
  // tracks only ever go UP (blueprint §4:防 agent 把自己評低). A key holder
  // appending a chain-valid L→M downgrade must still be caught structurally.
  const { ctx } = makeLandedEvidence({ track: "L" });
  ctx.ledger.append("track", { track: "M", forced: false, stage: "p4-actual-diff" });
  const result = audit(ctx);
  assert.equal(result.ok, false);
  assert.ok(failing(result, "risk").includes("track-only-upgrades"), renderBattery(result));
});

test("adversarial: FAIL→PASS pair with inverted temporal order is caught", () => {
  const { ctx, rqLedger, fullsuite, greenRun } = makeLandedEvidence();
  const tampered = structuredClone(rqLedger);
  // claim the GREEN p5 fullsuite as the red leg, with an earlier green run:
  // exit codes wrong AND order wrong
  tampered.rows[0].implemented.fail_to_pass = [{ red_run_id: fullsuite, green_run_id: greenRun }];
  writeJson(ctx.paths.rqLedger, tampered);
  ctx.ledger.append("artifact_accept", { station: "p5", artifact: "rq-ledger", path: ctx.paths.rqLedger, sha256: sha256Hex(canonicalJson(tampered)), usage: null, window_log: null });
  const result = audit(ctx);
  assert.ok(failing(result, "run-citations").includes("fail-to-pass-pairs-honest"), renderBattery(result));
});

// Fix C — isTestFile recognizes co-located layouts, not just top-level tests/.
test("regression (Fix C): isTestFile recognizes co-located tests, not just top-level tests/", () => {
  // RMS co-located conventions
  assert.equal(isTestFile("src/backend/src/modules/notification/notification.service.spec.ts"), true);
  assert.equal(isTestFile("src/frontend/src/features/notification/__tests__/NotificationListPage.test.tsx"), true);
  assert.equal(isTestFile("e2e/tests/f007-notification.spec.ts"), true);
  assert.equal(isTestFile("src/backend/src/modules/notification/tests/notification-delete.service.spec.ts"), true);
  // top-level layout still recognized (back-compat with pre-fix projects)
  assert.equal(isTestFile("tests/backend/notification-delete.service.spec.ts"), true);
  assert.equal(isTestFile("tests/calc.test.mjs"), true);
  // win32 backslash paths normalized
  assert.equal(isTestFile("src\\backend\\foo.service.spec.ts"), true);
  // non-test source / docs must NOT be misclassified
  assert.equal(isTestFile("src/backend/src/modules/notification/notification.service.ts"), false);
  assert.equal(isTestFile("specs/api-contract.md"), false);
  assert.equal(isTestFile("src/frontend/src/features/latest/Latest.tsx"), false); // "latest" must not match "test"
  assert.equal(isTestFile("README.md"), false);
});

// Fix B — a [test] task's committed files are attributed even on its (expected)
// FAIL leg, so a test-only RQ does not end P4 with an empty implemented.files.
test("regression (Fix B): a [test]-task's files are attributed even on the FAIL leg", () => {
  assert.equal(recordsImplementedFiles({ greenFiles: true, tag: "impl" }), true); // green impl → always
  assert.equal(recordsImplementedFiles({ greenFiles: false, tag: "test" }), true); // red test-first leg → the fix
  assert.equal(recordsImplementedFiles({ greenFiles: false, tag: "impl" }), false); // discarded failed impl attempt → not recorded
});

// Fix A — plan-stage-complete must exempt spec_only (doc-only) rows from the
// test_refs requirement (they carry no tests by construction).
test("regression (Fix A): a spec_only row with no test_refs passes plan-stage-complete", () => {
  const { ctx, rqLedger } = makeLandedEvidence();
  const tampered = structuredClone(rqLedger);
  tampered.rows[1].spec_only = true; // doc-only RQ (driver-flagged at P3)
  tampered.rows[1].plan.test_refs = []; // no tests by construction
  writeJson(ctx.paths.rqLedger, tampered);
  ctx.ledger.append("artifact_accept", { station: "p5", artifact: "rq-ledger", path: ctx.paths.rqLedger, sha256: sha256Hex(canonicalJson(tampered)), usage: null, window_log: null });
  const result = audit(ctx);
  assert.ok(
    !failing(result, "rq-ledger").includes("plan-stage-complete"),
    `spec_only rows must be exempt from the test_refs requirement:\n${renderBattery(result)}`,
  );
});

test("regression (Fix A): a behavioral row with no test_refs still fails plan-stage-complete", () => {
  const { ctx, rqLedger } = makeLandedEvidence();
  const tampered = structuredClone(rqLedger);
  tampered.rows[1].spec_only = false; // behavioral row
  tampered.rows[1].plan.test_refs = []; // genuinely missing tests
  writeJson(ctx.paths.rqLedger, tampered);
  ctx.ledger.append("artifact_accept", { station: "p5", artifact: "rq-ledger", path: ctx.paths.rqLedger, sha256: sha256Hex(canonicalJson(tampered)), usage: null, window_log: null });
  const result = audit(ctx);
  assert.ok(
    failing(result, "rq-ledger").includes("plan-stage-complete"),
    `the exemption must stay narrow — behavioral rows still need test_refs:\n${renderBattery(result)}`,
  );
});

// Fix D — the P4 checkpoint scopes to forward progress so a layered plan (all
// [test] first, then per-tier [impl]) no longer deadlocks. parseStepResults reads
// the fast-test per-step verdict line; classifyCheckpoint turns it into
// green/progress/red. The strong invariant is preserved by the end-of-P4 final
// suite and P5 (both still require the WHOLE suite green) — only the per-task gate
// is relaxed.
test("regression (Fix D): parseStepResults reads the fast-test marker, null otherwise", () => {
  const stdout = "noise PASS FAIL\n[fast-test] steps-json: {\"backend jest\":\"PASS\",\"frontend vitest\":\"FAIL\"}\n[fast-test] overall: FAIL\n";
  assert.deepEqual(parseStepResults(stdout), { "backend jest": "PASS", "frontend vitest": "FAIL" });
  assert.equal(parseStepResults("node --test output, no marker"), null); // non-fast-test command → fall back
  assert.equal(parseStepResults(""), null);
});

test("regression (Fix D): a layered backend [impl] advances on forward progress (the deadlock)", () => {
  const afterTests = { "backend tsc": "FAIL", "backend jest": "FAIL", "frontend tsc": "PASS", "frontend vitest": "FAIL" };
  const afterBackendImpl = { "backend tsc": "PASS", "backend jest": "PASS", "frontend tsc": "PASS", "frontend vitest": "FAIL" };
  // the exact run-4 deadlock: backend done, frontend still waiting for a later task
  assert.equal(classifyCheckpoint({ ok: false, tag: "impl", steps: afterBackendImpl, prevSteps: afterTests }).state, "progress");
  // the next (frontend) impl turns the whole suite green
  assert.equal(classifyCheckpoint({ ok: true, tag: "impl", steps: {}, prevSteps: afterBackendImpl }).state, "green");
});

test("regression (Fix D): regression and no-progress still count as RED; back-compat without the marker", () => {
  const base = { "backend jest": "PASS", "frontend vitest": "FAIL" };
  // breaking a previously-green tier → RED (the anti-regression guard)
  assert.equal(classifyCheckpoint({ ok: false, tag: "impl", steps: { "backend jest": "FAIL", "frontend vitest": "FAIL" }, prevSteps: base }).state, "red");
  // an [impl] that moves nothing forward → RED
  assert.equal(classifyCheckpoint({ ok: false, tag: "impl", steps: base, prevSteps: base }).state, "red");
  // no per-step data (non-fast-test project) → all-or-nothing, exactly as before
  assert.equal(classifyCheckpoint({ ok: false, tag: "impl", steps: null, prevSteps: null }).state, "red");
  assert.equal(classifyCheckpoint({ ok: true, tag: "impl", steps: null, prevSteps: null }).state, "green");
});

// Option A — a human hint typed at a T1 build-quota retry reaches the builder's
// next window once and then clears (the channel for a Pilot/human diagnosis when
// the builder loops red without ever reporting "blocked").
test("regression (Option A): human hint renders and drains exactly once", () => {
  assert.equal(renderHintContent(["set autoInsertSpace:false", "then re-run"]), "1. set autoInsertSpace:false\n2. then re-run");
  assert.equal(renderHintContent([]), "");
  assert.equal(renderHintContent(undefined), ""); // safe on missing input
  const buildState = { pending_hints: ["recipient check must compare ids, not roles"] };
  assert.deepEqual(drainHints(buildState), ["recipient check must compare ids, not roles"]);
  assert.deepEqual(buildState.pending_hints, []); // consumed → not re-injected next window
  assert.deepEqual(drainHints(buildState), []); // idempotent
  assert.deepEqual(drainHints({}), []); // missing field is safe (old runs)
});

// Regression (false T4 at the P3 decide boundary): the per-run HMAC key is
// addressed by sha256(repoRoot), and repoRoot = process.cwd(). On Windows the
// SAME directory yields different cwd STRINGS (D:\rms vs D:\RMS) depending on
// how each shell launched, so an agent-driven start/resume and a human TTY
// `decide` signed ONE ledger chain with TWO keys → no single key verified it →
// a false tamper that wedged the run. canonicalPath() collapses the spellings to
// one on-disk truth, so every subcommand derives ONE key. Guards that invariant.
test("regression (false T4): canonicalPath collapses path spellings so one directory = one HMAC key", () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-canon-"));
  const real = realpathSync.native(dir);
  // a different STRING for the SAME directory (cross-platform: trailing "/.")
  assert.equal(canonicalPath(join(dir, ".")), real);
  assert.equal(canonicalPath(dir), real);
  // ⇒ identical key fingerprint regardless of how the path was spelled
  assert.equal(keyPath(canonicalPath(join(dir, ".")), "c"), keyPath(canonicalPath(dir), "c"));
  // win32: the ACTUAL bug — D:\rms vs D:\RMS casing must also collapse
  if (process.platform === "win32") {
    assert.equal(canonicalPath(dir.toUpperCase()), canonicalPath(dir.toLowerCase()));
    assert.equal(keyPath(canonicalPath(dir.toUpperCase()), "c"), keyPath(canonicalPath(dir.toLowerCase()), "c"));
  }
  // a path that cannot be resolved (removed mid-run) falls back to itself, no throw
  const gone = join(dir, "does-not-exist-xyz");
  assert.equal(canonicalPath(gone), gone);
});

// Finding 1: Bug D's "progress" path advances [impl] tasks WITHOUT closing the
// FAIL→PASS pairs queued by the earlier [test] tasks — it bets a LATER per-task
// full-green checkpoint will close them. When the first full-green is instead a
// fix-round or the end-of-P4 final suite, those sites must close the pairs too
// (now they call closePendingReds → attachFailToPassPairs). Without it the pairs
// are never recorded and P6's fail-to-pass-pairs-present gate fails on correct,
// green code — the exact "can't land, keeps re-running" deadlock. This guards
// the pairing logic is correct and parameterized by ANY green run id (the fix).
test("regression (Finding 1): a full-green run closes pending FAIL→PASS pairs, parameterized by green run id (final-suite / fix-round)", () => {
  const rqLedger = {
    rows: [
      { rq_id: "RQ-01", plan: { task_ids: ["T1", "T2"] }, implemented: { fail_to_pass: [] } },
      { rq_id: "RQ-02", plan: { task_ids: ["T3"] }, implemented: { fail_to_pass: [] } },
      { rq_id: "RQ-03", plan: { task_ids: ["T9"] }, implemented: { fail_to_pass: [] } }, // no red queued
    ],
  };
  const pendingReds = [
    { run_id: "run-red-T1", task_id: "T1" },
    { run_id: "run-red-T3", task_id: "T3" },
  ];
  // the PASS leg here is the FINAL-SUITE run id — not a per-task checkpoint —
  // the exact case the pre-fix code left unclosed.
  attachFailToPassPairs(rqLedger, pendingReds, "run-final-green");

  assert.deepEqual(rqLedger.rows[0].implemented.fail_to_pass, [{ red_run_id: "run-red-T1", green_run_id: "run-final-green" }]);
  assert.deepEqual(rqLedger.rows[1].implemented.fail_to_pass, [{ red_run_id: "run-red-T3", green_run_id: "run-final-green" }]);
  assert.deepEqual(rqLedger.rows[2].implemented.fail_to_pass, []); // a row whose tasks had no red checkpoint stays empty
  // safe on empty / missing inputs (a green checkpoint with nothing pending)
  assert.deepEqual(attachFailToPassPairs({ rows: [] }, [], "g").rows, []);
});

// Project-conventions channel: the builder enters P4 with no project-specific
// HOW (Antd CJK autoInsertSpace, icon-button aria-label, testing-library query
// idioms), so it rediscovers them via red checkpoints every run and trips the
// frontend quota. loadConventions reads a target-authored file (resolved
// policy.project.conventions.path) that the driver injects into every build/fix
// window so the builder writes convention-correct code on the first attempt.
test("regression (conventions channel): loadConventions reads the project file; null when unset/missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "onw-conv-"));
  const f = join(dir, "conventions.md");
  writeFileSync(f, "# conventions\n- icon buttons need aria-label\n");
  assert.equal(loadConventions({ policy: { project: { conventions: { path: f } } } }), "# conventions\n- icon buttons need aria-label");
  assert.equal(loadConventions({ policy: { project: { conventions: { path: join(dir, "nope.md") } } } }), null); // missing file
  assert.equal(loadConventions({ policy: { project: { conventions: { path: null } } } }), null); // unset path
  assert.equal(loadConventions({ policy: { project: {} } }), null); // no conventions key
  assert.equal(loadConventions({ policy: {} }), null); // no project
  assert.equal(loadConventions({}), null); // no policy — never throws
});

// Auto-diagnostician: on a quota-trip the driver spawns a read-only window that
// drafts a hint into pending_hints, so the human only chooses retry. Guarded by
// policy.windows.auto_diagnose (default on; false disables) and by needing a
// worktree. Both short-circuits must return null WITHOUT spawning a window — the
// safe, no-op paths a unit test can pin (a real diagnosis needs an adapter).
test("regression (auto-diagnostician): runDiagnostician no-ops (null) when disabled or no worktree", async () => {
  // disabled by policy ⇒ null, never spawns
  assert.equal(
    await runDiagnostician({ policy: { windows: { auto_diagnose: false } } }, { worktree: { path: "/tmp/x" } }, { feedback: "red", label: "d" }),
    null,
  );
  // enabled but no worktree ⇒ null (nothing to inspect)
  assert.equal(
    await runDiagnostician({ policy: { windows: { auto_diagnose: true } } }, { worktree: null }, { feedback: "red", label: "d" }),
    null,
  );
  assert.equal(
    await runDiagnostician({ policy: { windows: { auto_diagnose: true } } }, {}, { feedback: "red", label: "d" }),
    null,
  );
});

// planRed: the pure decision behind bumpRed — does a no-forward-progress red get
// an automatic diagnose+retry, a human pause, or a legacy blind retry. Only true
// no-progress reds reach it, so "auto" never lands on a TDD red leg.
test("regression (early auto-diagnose): planRed routes the red streak correctly", () => {
  const Q = { consecutiveQuota: 3, totalQuota: 10 };
  // default config (auto_diagnose_before_pause = 1): first stuck red auto-retries,
  // the second pauses for a human — NOT a blind streak up to 3.
  assert.equal(planRed({ consecutiveRed: 1, totalRed: 1, maxAuto: 1, ...Q }), "auto");
  assert.equal(planRed({ consecutiveRed: 2, totalRed: 2, maxAuto: 1, ...Q }), "pause");
  // a larger budget auto-retries more rounds before pausing
  assert.equal(planRed({ consecutiveRed: 2, totalRed: 2, maxAuto: 2, ...Q }), "auto");
  assert.equal(planRed({ consecutiveRed: 3, totalRed: 3, maxAuto: 2, ...Q }), "pause");
  // legacy (maxAuto = 0): blind retry until the consecutive quota trips at 3
  assert.equal(planRed({ consecutiveRed: 1, totalRed: 1, maxAuto: 0, ...Q }), "continue");
  assert.equal(planRed({ consecutiveRed: 2, totalRed: 2, maxAuto: 0, ...Q }), "continue");
  assert.equal(planRed({ consecutiveRed: 3, totalRed: 3, maxAuto: 0, ...Q }), "pause");
  // the total-red cap backstops everything, even mid auto budget
  assert.equal(planRed({ consecutiveRed: 1, totalRed: 10, maxAuto: 1, ...Q }), "pause");
});

test("regression (e2e provision): provision no-ops when unconfigured/disabled; teardown is exception-safe", async () => {
  // no provision config ⇒ skipped: the caller runs e2e directly (legacy behaviour, byte-for-byte)
  const noCfg = { policy: { project: { e2e: {} } } };
  assert.equal((await provision(noCfg, {}, { path: "" })).skipped, true);
  // explicit enable:false ⇒ skipped
  const off = { policy: { project: { e2e: { provision: { enable: false } } } } };
  assert.equal((await provision(off, {}, { path: "" })).skipped, true);
  // e2e absent entirely ⇒ skipped (non-frontend / unconfigured targets unaffected)
  const bare = { policy: { project: {} } };
  assert.equal((await provision(bare, {}, { path: "" })).skipped, true);
  // skipped result still carries handles:[] so the caller's finally can tear down
  assert.deepEqual((await provision(noCfg, {}, { path: "" })).handles, []);
  // teardown tolerates empty handles and a missing worktree without throwing
  assert.doesNotThrow(() => teardown(noCfg, { path: "" }, []));
  assert.doesNotThrow(() => teardown(noCfg, null, []));
});
