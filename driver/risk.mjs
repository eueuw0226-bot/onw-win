// ONW2 risk scoring (blueprint §4). risk.json = f(machine facts): a pure
// function whose load-bearing inputs are machine-derived, not agent self-
// assessment. The change-file count and the feature/contract blast radius are
// counted by the driver from the existence-verified impact-map entries[]; the
// protected-path hits are paths × policy globs; the actual size is the P4 git
// diff. The only inputs that remain agent estimates are predicted_diff_lines
// and tests_planned (a line count and a plan intention cannot be derived before
// the build) and the scoped baseline-trust judgement — these are deliberately
// backstopped by the P4 actual-diff re-judge + monotonic upgrade, never trusted
// to talk a run DOWN a track. (B3 grill R1 closed the earlier gap where these
// counts were read straight from the agent's risk_inputs summary, letting an
// agent under-state its own surface onto a cheaper track.)
//
// B0: the track could be forced to M by policy (tracks.forced); the score is
// still computed and logged on every change so B2/B3 have calibration data.
// Track transitions are monotonic: only upgrades, never downgrades.

import { matchGlob } from "./worktree.mjs";

const ORDER = { S: 0, M: 1, L: 2 };

// Machine-derived change surface from the existence-verified impact-map
// entries[] (B3 grill R1/G1). changeFiles counts only files actually changed
// (modify|create — reads are context, not blast radius); features/contracts are
// the de-duped surface; touched (incl. reads) is the set scanned for protected
// paths. Single source of the derivation so scoreRisk AND the P2 explorer
// trigger agree on the surface — neither reads the agent's risk_inputs summary.
export function impactSurface(impactMap) {
  const changeFiles = new Set();
  const features = new Set();
  const contracts = new Set();
  const touched = new Set();
  for (const entry of impactMap?.entries ?? []) {
    for (const f of entry.files ?? []) {
      touched.add(f.path);
      if (f.action === "modify" || f.action === "create") changeFiles.add(f.path);
    }
    for (const t of entry.tests ?? []) touched.add(t.path);
    for (const ft of entry.features ?? []) features.add(ft);
    for (const c of entry.contracts ?? []) contracts.add(c);
  }
  return { changeFiles, features, contracts, touched };
}

export function scoreRisk({ impactMap, policy, actualDiff = null, packageFacts = null, explorerGaps = null, processFacts = null }) {
  // R1 (B3 grill): the change-file count and feature/contract blast radius are
  // machine-counted from the existence-verified entries[] (via impactSurface,
  // shared with the explorer trigger), so an agent cannot under-report its own
  // surface to score onto a cheaper track. allTouched (+ the P4 diff below) is
  // scanned for protected-path hits.
  const { changeFiles, features, contracts, touched: allTouched } = impactSurface(impactMap);

  const inputs = {
    // agent estimate: a pre-build line count cannot be machine-derived (P4
    // actual diff supersedes it and re-judges the track).
    predicted_diff_lines: impactMap?.risk_inputs?.predicted_diff_lines ?? 0,
    predicted_files: changeFiles.size,
    feature_count: features.size,
    contract_count: contracts.size,
    // agent estimate: a plan intention, not yet a fact (P5 hard-gates the
    // FAIL→PASS evidence the plan promised).
    tests_planned: impactMap?.risk_inputs?.tests_planned ?? 0,
    baseline_trusted: impactMap?.baseline_trust?.trusted ?? false,
    trust_gaps_blocking: (impactMap?.baseline_trust?.gaps ?? []).filter((g) => g.severity === "block").length,
    protected_path_hits: [],
    actual_diff_lines: actualDiff ? actualDiff.insertions + actualDiff.deletions : null,
    actual_files: actualDiff ? actualDiff.files.length : null,
    // B2 (grill #5): the P3 package is the second of the three judgement
    // points — task/delta counts reveal scale the P2 estimate could not.
    package_tasks: packageFacts?.tasks ?? null,
    package_delta_files: packageFacts?.delta_files ?? null,
    // B2 探勘: blocking trust gaps surfaced by explorer windows (null = no
    // explorers ran; 0 = ran and found the ground clean).
    explorer_gaps_blocking: explorerGaps,
    // B3 D2: process signals (blueprint §4: openspec validate / 驗鏈 / 自修次數).
    // Only 自修次數 (self-fix churn) is a *soft* risk input here — a change that
    // churned to green (many P4 checkpoint reds, or a P5→P4 bounce) is riskier
    // than a clean one-pass change of equal size, so it should be likelier to
    // cross into L's human gate. validate + chain are NOT in this list because
    // ONW2 made them HARD gates (validate failure aborts at P3; a broken chain
    // is T4) — strictly stronger than the blueprint's soft-input intent.
    // null = pre-build judge (P2/P3); a number = the post-build judge (P4).
    build_reds: processFacts?.build_reds ?? null,
    prove_bounces: processFacts?.prove_bounces ?? null,
  };

  if (actualDiff) for (const f of actualDiff.files) allTouched.add(f.path);
  for (const p of allTouched) {
    if ((policy.risk_protected_paths ?? []).some((g) => matchGlob(p, g))) {
      inputs.protected_path_hits.push(p);
    }
  }

  // Weights/thresholds live in policy.json (B1) — pinned by the framework
  // tree-hash, calibrated against trial data (B0 reference: CR-001 scored 5
  // = mid-M on an 11-file +228/−56 change; defaults reproduce that). Every
  // fired weight is recorded as a reason — a score must be auditable, not
  // just a number.
  const w = {
    lines_gt_80: 1,
    lines_gt_400: 2,
    files_gt_5: 1,
    files_gt_15: 2,
    contract_excess_cap: 2,
    feature_excess_cap: 2,
    baseline_untrusted: 2,
    trust_gap_block: 2,
    tests_planned_zero: 2,
    package_tasks_gt_8: 1,
    package_tasks_gt_16: 2,
    explorer_gap_block: 2,
    // B3 D2 process-signal weights (conservative defaults; Stage-3 calibration
    // targets — the pilot reveals whether churn over- or under-escalates).
    build_reds_gt_3: 1,
    build_reds_gt_8: 2,
    prove_bounce: 2,
    ...(policy.risk?.weights ?? {}),
  };
  const th = { M: 3, L: 7, ...(policy.risk?.thresholds ?? {}) };

  let score = 0;
  const reasons = [];
  const add = (points, why) => {
    if (points > 0) {
      score += points;
      reasons.push(`+${points} ${why}`);
    }
  };

  const lines = inputs.actual_diff_lines ?? inputs.predicted_diff_lines;
  const files = inputs.actual_files ?? inputs.predicted_files;
  const basis = inputs.actual_diff_lines !== null ? "actual" : "predicted";
  if (lines > 80) add(w.lines_gt_80, `${basis} diff ${lines} lines > 80`);
  if (lines > 400) add(w.lines_gt_400, `${basis} diff ${lines} lines > 400`);
  if (files > 5) add(w.files_gt_5, `${basis} ${files} files > 5`);
  if (files > 15) add(w.files_gt_15, `${basis} ${files} files > 15`);
  add(Math.min(w.contract_excess_cap, Math.max(0, inputs.contract_count - 1)), `contract surfaces beyond 1 (${inputs.contract_count})`);
  add(Math.min(w.feature_excess_cap, Math.max(0, inputs.feature_count - 2)), `features beyond 2 (${inputs.feature_count})`);
  if (!inputs.baseline_trusted) add(w.baseline_untrusted, "scoped baseline not trusted");
  add(inputs.trust_gaps_blocking * w.trust_gap_block, `${inputs.trust_gaps_blocking} blocking trust gap(s)`);
  if (inputs.tests_planned === 0) add(w.tests_planned_zero, "zero tests planned");
  if (inputs.package_tasks !== null && inputs.package_tasks > 8) add(w.package_tasks_gt_8, `package has ${inputs.package_tasks} tasks > 8`);
  if (inputs.package_tasks !== null && inputs.package_tasks > 16) add(w.package_tasks_gt_16, `package has ${inputs.package_tasks} tasks > 16`);
  if (inputs.explorer_gaps_blocking !== null) {
    add(inputs.explorer_gaps_blocking * w.explorer_gap_block, `${inputs.explorer_gaps_blocking} blocking explorer gap(s)`);
  }
  // process signals (post-build judge only — null before P4)
  if (inputs.build_reds !== null && inputs.build_reds > 3) add(w.build_reds_gt_3, `build churned: ${inputs.build_reds} checkpoint reds > 3`);
  if (inputs.build_reds !== null && inputs.build_reds > 8) add(w.build_reds_gt_8, `build churned hard: ${inputs.build_reds} checkpoint reds > 8`);
  if (inputs.prove_bounces) add(inputs.prove_bounces * w.prove_bounce, `${inputs.prove_bounces} prove→build bounce(s) — verifier caught real failures`);

  let computed = "S";
  if (score >= th.M) computed = "M";
  if (score >= th.L) computed = "L";
  if (inputs.protected_path_hits.length > 0) {
    computed = "L"; // protected hit ⇒ at least L (Apiiro/Endor dimensions, blueprint §4)
    reasons.push(`protected path hit ⇒ L: ${inputs.protected_path_hits.slice(0, 3).join(", ")}`);
  }

  return { inputs, score, reasons, computed_track: computed };
}

// Monotonic: returns the higher of current and proposed.
export function upgradeOnly(currentTrack, proposedTrack) {
  return ORDER[proposedTrack] > ORDER[currentTrack] ? proposedTrack : currentTrack;
}

export function decideTrack({ impactMap, policy, currentTrack = null, actualDiff = null, packageFacts = null, explorerGaps = null, processFacts = null }) {
  const result = scoreRisk({ impactMap, policy, actualDiff, packageFacts, explorerGaps, processFacts });
  const forced = policy.tracks?.forced ?? null;
  let track = forced ?? result.computed_track;
  if (currentTrack) track = upgradeOnly(currentTrack, track);
  return { ...result, forced_track: forced, track };
}
