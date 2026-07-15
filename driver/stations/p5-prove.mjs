// P5 Prove — deterministic checks by the driver first, then a BLIND semantic
// window: the prover's input deliberately contains zero builder narrative
// (scorer/scored separation). Verdicts below the confidence threshold ⇒ T5;
// verified failures bounce back to P4 within quota.

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { recordRun } from "../recorder.mjs";
import { provision, teardown } from "../provision.mjs";
import { readJson, writeJson, isTestFile, e2eEnabledForRun } from "../util.mjs";
import { diffVsBase, diffShaVsBase, diffTextVsBase, cleanAdvisoryOutputs } from "../worktree.mjs";
import { verifyChain } from "../ledger.mjs";
import { buildPrompt, loadBrief } from "../manifest.mjs";
import { acceptArtifact, appendVerdict, pauseRun, runWindow, tamperPause, writeDigest, writeTrustArtifact } from "./common.mjs";

export async function run(ctx, state) {
  const wt = state.worktree;
  // S track (blueprint §4): targeted suite when the policy provides one;
  // P6 still runs the FULL suite on the merged main tree — the final
  // PASS→PASS net is untouched by the S economy.
  const lite = state.track === "S";
  const test = lite && ctx.policy.project.test_targeted ? ctx.policy.project.test_targeted : ctx.policy.project.test;

  // T5-accept re-entry: a human accepted the residual risk via `onw decide`;
  // finalize from the already-accepted prove-report without a new window.
  if (state.t5_accepted) {
    return finalizeFromExistingReport(ctx, state);
  }

  // --- deterministic part -------------------------------------------------
  const chain = verifyChain(ctx.paths.ledger, ctx.key);
  if (!chain.ok) {
    return tamperPause(ctx, state, "ledger chain verification failed at P5 entry", chain.problems.slice(0, 10));
  }

  const fullsuite = recordRun(ctx.ledger, ctx.evidenceDir, {
    station: "p5",
    label: "p5-fullsuite",
    argv: test.argv,
    cwd: wt.path,
    timeoutMs: test.timeout_ms,
  });
  if (!fullsuite.ok) {
    appendVerdict(ctx.ledger, {
      station: "p5",
      subject_kind: "station",
      subject_id: "p5-fullsuite",
      verdict: "fail",
      run_ids: [fullsuite.run_id],
    });
    state.build.fix_notes.push(`P5 full suite red (run ${fullsuite.run_id})`);
    state.build.bounces += 1;
    return { goto: "p4", reason: "P5 full suite red — bounce to P4" };
  }
  appendVerdict(ctx.ledger, {
    station: "p5",
    subject_kind: "station",
    subject_id: "p5-fullsuite",
    verdict: "pass",
    run_ids: [fullsuite.run_id],
    note: `PASS→PASS vs baseline ${state.baseline.run_id}${lite && ctx.policy.project.test_targeted ? " (S targeted suite; P6 reruns the full suite on main)" : ""}`,
  });

  // --- e2e advisory tier (MVP) -------------------------------------------
  // Non-gating evidence: provision the full stack in the worktree just-in-time,
  // run the project's Playwright suite, then tear the stack down. On M/L only.
  // We record a `run` event but append NO verdict — the gate battery
  // (run-citations / report-coherence) never sees it, so a red / flaky e2e can
  // never bounce P5, burn the red quota, or block P6.
  // A blocked provision (db/seed failed, servers never healthy) is recorded
  // ONLY as advisory evidence in artifacts/environment-ready.json — it is NOT a
  // test failure: no run event, no verdict, no confidence ding. That keeps
  // "the environment never came up" honestly distinct from "e2e ran and failed".
  // The DB/Redis daemon stays the human's preflight job (PILOT.md §2); this
  // brings up the app's own backend/frontend + db push/seed (see provision.mjs).
  const e2e = ctx.policy.project.e2e;
  // P2: a per-run override (onw start --e2e/--no-e2e) wins over the policy default.
  // The M/L-track gate is unchanged — e2e stays an M/L economic tier, so even
  // `--e2e` never runs it on S. A `--no-e2e` skip is logged so "did it run?" is
  // never a mystery again (this run's original confusion).
  const e2eOn = e2eEnabledForRun(state, ctx.policy);
  if (state.e2eOverride === false && (state.track === "M" || state.track === "L")) {
    console.log("[onw]   p5 e2e: skipped this run (onw start --no-e2e)");
  }
  if (e2e && e2eOn && (state.track === "M" || state.track === "L")) {
    let handles = [];
    try {
      const prov = await provision(ctx, state, wt);
      handles = prov.handles ?? [];
      if (prov.skipped || prov.ready) {
        const er = recordRun(ctx.ledger, ctx.evidenceDir, {
          station: "p5",
          label: "p5-e2e-advisory",
          argv: e2e.argv,
          cwd: wt.path,
          timeoutMs: e2e.timeout_ms,
          env: e2e.env,
        });
        console.log(`[onw]   p5 e2e (advisory): ${er.ok ? "green" : "RED (non-gating)"} (run ${er.run_id}, ${Math.round(er.duration_ms / 1000)}s)`);
      } else {
        console.log(`[onw]   p5 e2e (advisory): BLOCKED — ${prov.blocked_reason} (non-gating; see artifacts/environment-ready.json)`);
      }
    } finally {
      // Always tear down: kill the servers + remove the copied .env BEFORE P6
      // removes the worktree (a live server would hold file locks).
      teardown(ctx, wt, handles);
      // Fix F: clean the advisory e2e's disposable output so it can't trip the
      // P6 clean-tree check as a phantom untracked change. The run_id + log are
      // already recorded as evidence; the HTML report is not ledger data.
      const cleaned = cleanAdvisoryOutputs(wt.path, e2e.cleanup_dirs);
      if (cleaned.length) console.log(`[onw]   p5 e2e: removed disposable output (${cleaned.join(", ")})`);
    }
  }

  const osValidate = recordRun(ctx.ledger, ctx.evidenceDir, {
    station: "p5",
    label: "openspec-validate-strict",
    argv: ["openspec", "validate", ctx.changeId, "--strict", "--json", "--no-interactive"],
    cwd: ctx.repoRoot,
    timeoutMs: 60000,
  });
  if (!osValidate.ok) {
    return { stationFail: `openspec validate failed at P5 (run ${osValidate.run_id})` };
  }

  // RQ evidence completeness (driver-side)
  const rqLedger = readJson(ctx.paths.rqLedger);
  const evidenceGaps = [];
  const noPairRqs = [];
  for (const row of rqLedger.rows) {
    if (row.deferral) continue;
    if (!row.implemented.checkpoint_run_ids.length) {
      evidenceGaps.push(`${row.rq_id}: no checkpoint run ids`);
    }
    if (!row.implemented.fail_to_pass.length) {
      // spec/doc-only RQs (driver-flagged at P3: all [spec]/[chore] tasks) are
      // non-behavioral and exempt from the M/L FAIL→PASS mandate — they cannot
      // produce a pair by construction. Absent flag ⇒ behavioral ⇒ still counted.
      if (row.spec_only) {
        evidenceGaps.push(`${row.rq_id}: no FAIL→PASS pair (spec-only RQ — exempt)`);
      } else {
        evidenceGaps.push(`${row.rq_id}: no FAIL→PASS pair (weak invariant)`);
        noPairRqs.push(row.rq_id);
      }
    }
  }
  if (evidenceGaps.some((g) => g.includes("no checkpoint run ids"))) {
    return { stationFail: `RQ evidence incomplete: ${evidenceGaps.join("; ")}` };
  }
  // B2 (grill #3): FAIL→PASS is the other half of the double invariant and
  // MANDATORY on M/L (blueprint §3 P4) — a plan that never produced a red leg
  // must not sail through the prove station. S stays best-effort: the weak-
  // invariant note above still reaches the digest.
  if (noPairRqs.length && (state.track === "M" || state.track === "L")) {
    return {
      stationFail:
        `FAIL→PASS evidence missing on ${state.track} track for: ${noPairRqs.join(", ")} — ` +
        "the plan needs [test] tasks whose checkpoint goes red before the implementation turns it green " +
        "(tracks never downgrade; replan with test-first legs)",
    };
  }

  const diff = diffVsBase(wt.path, wt.base_sha);
  const testsTouched = diff.files.filter((f) => isTestFile(f.path)).length;

  // --- blind semantic window: budgeted injection (B2 配給; G7: ≤400 行) ----
  // The prover gets a compact dossier, not raw artifacts: story quotes +
  // plan/implemented summaries replace the full system-spec and rq-ledger
  // JSON; the run index is totals + recent; deltas and diff absorb whatever
  // the budget leaves. The prover has read access to the whole workspace —
  // a truncated injection is a pointer, never a wall.
  const systemSpec = readJson(ctx.paths.systemSpec);
  const budget = ctx.policy.prover?.max_inject_lines ?? 400;

  const rqDossier = rqLedger.rows
    .map((r) => {
      const rq = systemSpec.rqs.find((x) => x.rq_id === r.rq_id);
      return [
        `${r.rq_id} "${r.user_story_quote}"`,
        `  statement: ${rq?.statement ?? "(see deltas)"}`,
        `  acceptance: ${(rq?.acceptance ?? []).join(" | ")}`,
        `  plan: tasks=[${r.plan.task_ids.join(",")}] tests=[${r.plan.test_refs.join(",")}]`,
        `  implemented: checkpoints=${r.implemented.checkpoint_run_ids.length}, fail_to_pass=${r.implemented.fail_to_pass.length}, files=[${r.implemented.files.join(",")}]`,
        ...(r.deferral ? ["  DEFERRED — out of scope for this change"] : []),
      ].join("\n");
    })
    .join("\n");

  const runEvents = ctx.ledger.byType("run");
  const runIndex = [
    `${runEvents.length} driver-recorded runs, ${runEvents.filter((e) => e.payload.exit_code !== 0).length} red. Most recent:`,
    ...runEvents.slice(-12).map((e) => `${e.payload.run_id}  ${e.payload.station}/${e.payload.label}  exit=${e.payload.exit_code}`),
  ].join("\n");

  const testsNote = `${testsTouched} test file(s) changed in this diff. ${testsTouched === 0 ? "WARNING: source changed with zero test changes — treat green tests as weak evidence (59.4% of 'failures' are test defects; green ≠ correct)." : ""}`;

  const directive = [
    `change_id: ${ctx.changeId}`,
    "Re-derive acceptance expectations from the spec deltas and story quotes; judge each RQ pass/fail/uncertain with confidence.",
    "Grill the code against the STORY QUOTES (not any translation). You may read any file in this workspace.",
    "You received NO builder narrative by design. Trust only the diff, the deltas, and the driver-recorded run index.",
    ...(lite ? ["S track grill-lite: judge each RQ against its delta and the diff; skip the exhaustive repo-wide alignment sweep."] : []),
    "Reply with the prove-report JSON (your output schema).",
  ].join("\n");

  // deterministic budgeting: fixed parts first, deltas next, the diff
  // absorbs the remainder (floor 40 lines)
  const lineCount = (s) => s.split("\n").length;
  const SAFETY = 8; // wrapper lines for the sections added after the trial
  const DIFF_FLOOR = 40;
  const fixedTrial = buildPrompt({
    brief: loadBrief(ctx.briefsDir, "prove"),
    files: [],
    sections: [
      { name: "rq-dossier", content: rqDossier },
      { name: "run-index (driver-recorded evidence)", content: runIndex },
      { name: "tests-touched", content: testsNote },
    ],
    directive,
  });
  let remaining = budget - lineCount(fixedTrial) - SAFETY;

  const deltaFiles = [...new Set(rqLedger.rows.flatMap((r) => r.plan.delta_files))];
  let deltasTruncated = false;
  let deltaBudget = Math.max(0, remaining - DIFF_FLOOR);
  const deltas = [];
  for (const f of deltaFiles) {
    const lines = readFileSync(join(ctx.repoRoot, f), "utf8").split("\n");
    const cost = lines.length + 3; // file-block wrapper overhead
    if (cost <= deltaBudget) {
      deltas.push({ label: f, content: lines.join("\n") });
      deltaBudget -= cost;
    } else {
      const keep = Math.max(0, deltaBudget - 4);
      if (keep > 0) {
        deltas.push({ label: f, content: `${lines.slice(0, keep).join("\n")}\n[TRUNCATED at ${keep}/${lines.length} lines — read ${f} in the workspace]` });
      }
      deltasTruncated = true;
      deltaBudget = 0;
    }
  }
  remaining = DIFF_FLOOR + deltaBudget;
  const diffText = diffTextVsBase(wt.path, wt.base_sha, { maxLines: Math.max(DIFF_FLOOR, remaining - 3) });

  const { res, json, problems, promptLines } = await runWindow(ctx, state, {
    station: "p5",
    label: `p5-prove-a${state.station_attempt}`,
    briefName: "prove",
    files: deltas,
    sections: [
      { name: "rq-dossier", content: rqDossier },
      { name: "diff-vs-base", content: diffText.truncated ? `${diffText.text}\n[diff TRUNCATED: ${diffText.total_lines} total lines — read files in the workspace]` : diffText.text },
      { name: "run-index (driver-recorded evidence)", content: runIndex },
      { name: "tests-touched", content: testsNote },
    ],
    directive,
    schemaFile: "prove-report.schema.json",
    sandbox: "read-only",
    cwd: wt.path,
  });

  // the injection budget is a recorded fact (B2 acceptance: ≤400 lines)
  ctx.ledger.append("claim", {
    station: "p5",
    kind: "prove_inject",
    by: "driver",
    prompt_lines: promptLines ?? null,
    budget,
    deltas_truncated: deltasTruncated,
    diff_truncated: diffText.truncated,
  });

  if (!json) {
    return { stationFail: `prove window produced no schema-valid report: ${problems.join("; ")}` };
  }

  // coverage check: every active RQ judged
  const judged = new Set(json.rq_verdicts.map((v) => v.rq_id));
  const missing = rqLedger.rows.filter((r) => !r.deferral && !judged.has(r.rq_id));
  if (missing.length) {
    return { stationFail: `prover skipped RQs: ${missing.map((r) => r.rq_id).join(", ")}` };
  }

  // deterministic confidence cap when tests untouched (blueprint §3 P5)
  let overall = json.overall_confidence;
  const threshold = ctx.policy.thresholds?.prove_confidence_min ?? 0.8;
  if (testsTouched === 0 && diff.files.some((f) => f.path.startsWith("src/"))) {
    overall = Math.min(overall, threshold - 0.01);
  }

  const fails = json.rq_verdicts.filter((v) => v.verdict === "fail");
  // D5: binary sub-checks are the research-backed accuracy lever (objective
  // binary 89-95% vs semantic verdict 60-70%, §3.3). A `pass` verdict whose own
  // objective decomposition contains a failing sub-check is incoherent — the
  // prover's reliable signal contradicts its fuzzy one. Fold into uncertain so
  // it cannot ship without a human (T5) deciding which signal to trust.
  const failedChecks = (v) => (v.binary_checks ?? []).filter((c) => c.result === "fail");
  const incoherent = json.rq_verdicts.filter((v) => v.verdict === "pass" && failedChecks(v).length > 0);
  const uncertain = json.rq_verdicts.filter(
    (v) => v.verdict === "uncertain" || v.confidence < threshold || incoherent.includes(v),
  );

  acceptArtifact(ctx, {
    station: "p5",
    artifact: "prove-report",
    path: join(ctx.paths.artifactsDir, "prove-report.json"),
    value: json,
    usage: res.usage,
    windowLog: join(ctx.paths.windowsDir, `p5-prove-a${state.station_attempt}.log`),
  });
  writeJson(join(ctx.paths.artifactsDir, "prove-report.json"), json);

  // prove-what-you-land (B1): fingerprint the FULL diff the prover judged.
  // P6 recomputes before merge — any drift between judged and landed is a T4.
  const judgedDiff = diffShaVsBase(wt.path, wt.base_sha);
  ctx.ledger.append("claim", {
    station: "p5",
    kind: "proven_diff",
    by: "driver",
    diff_sha256: judgedDiff.diff_sha256,
    diff_bytes: judgedDiff.diff_bytes,
    diff_files: diff.files.length,
    diff_lines: diff.insertions + diff.deletions,
  });

  if (fails.length) {
    state.build.fix_notes.push(
      ...fails.map((v) => {
        const fc = failedChecks(v)
          .map((c) => `  ✗ ${c.check}`)
          .join("\n");
        return `${v.rq_id} VERIFIED FAIL: ${v.expectation}\nissues: ${v.issues.join("; ")}${fc ? `\nfailing checks:\n${fc}` : ""}`;
      }),
    );
    state.build.bounces += 1;
    for (const v of fails) {
      appendVerdict(ctx.ledger, {
        station: "p5",
        subject_kind: "rq",
        subject_id: v.rq_id,
        verdict: "fail",
        run_ids: [fullsuite.run_id],
        confidence: v.confidence,
        note: v.issues.join("; ").slice(0, 300),
      });
    }
    return { goto: "p4", reason: `prover verified ${fails.length} failing RQ(s) — bounce to P4` };
  }

  if (uncertain.length || overall < threshold || json.code_vs_story.alignment === "violation") {
    return pauseRun(ctx, state, {
      trigger: "T5",
      kind: "low-confidence",
      reason: `semantic confidence below bar (overall ${overall.toFixed(2)} / threshold ${threshold}); never ship on low confidence`,
      details: [
        ...uncertain.map((v) => {
          const fc = failedChecks(v);
          if (v.verdict === "pass" && fc.length) {
            return `${v.rq_id}: verdict=pass but ${fc.length} objective sub-check(s) FAIL (incoherent) — ${fc.map((c) => c.check).join("; ")}`;
          }
          return `${v.rq_id}: ${v.verdict} conf=${v.confidence} — ${v.issues.join("; ") || v.expectation}`;
        }),
        ...(json.code_vs_story.alignment !== "aligned" ? json.code_vs_story.findings : []),
        ...(testsTouched === 0 ? ["tests_touched=0 → confidence capped by driver"] : []),
      ],
      options: [
        { id: "accept", label: "accept the residual risk; proceed to P6 (recorded with your reason)" },
        { id: "bounce", label: "send findings back to P4 as fix notes" },
        { id: "abort", label: "abort the run" },
      ],
    });
  }

  // all pass & confident → write verified/grill into rq-ledger
  for (const row of rqLedger.rows) {
    const v = json.rq_verdicts.find((x) => x.rq_id === row.rq_id);
    if (!v) continue;
    const runIds = [fullsuite.run_id, ...row.implemented.fail_to_pass.map((p) => p.green_run_id)];
    row.verified = { verdict: "pass", run_ids: runIds, confidence: v.confidence };
    row.grill = { alignment: json.code_vs_story.alignment, evidence: v.evidence };
    appendVerdict(ctx.ledger, {
      station: "p5",
      subject_kind: "rq",
      subject_id: row.rq_id,
      verdict: "pass",
      run_ids: runIds,
      confidence: v.confidence,
    });
  }
  writeTrustArtifact(ctx, "p5", "rq-ledger", ctx.paths.rqLedger, rqLedger);

  writeDigest(ctx, "p5", {
    station: "p5",
    change_id: ctx.changeId,
    status: "ok",
    decisions: [
      `all ${json.rq_verdicts.length} RQs verified pass (overall confidence ${overall.toFixed(2)})`,
      `code-vs-story: ${json.code_vs_story.alignment}`,
    ],
    open_items: [],
    risk_flags: [
      ...evidenceGaps,
      ...(testsTouched === 0 ? ["tests_touched=0"] : []),
      ...json.code_vs_story.findings.map((f) => `grill: ${f}`),
    ],
    metrics: { overall_confidence: overall, tests_touched: testsTouched },
  });

  return { advance: true };
}

// Human accepted residual risk at T5: write verified/grill rows from the
// accepted report verbatim (uncertain stays uncertain — honest), cite the last
// driver full-suite run, and advance. No new prover window.
function finalizeFromExistingReport(ctx, state) {
  const report = readJson(join(ctx.paths.artifactsDir, "prove-report.json"));
  const rqLedger = readJson(ctx.paths.rqLedger);
  const lastFull = ctx.ledger
    .byType("run")
    .filter((e) => e.payload.label === "p5-fullsuite")
    .pop();
  if (!lastFull) {
    return { stationFail: "t5-accept re-entry without a recorded p5-fullsuite run" };
  }
  for (const row of rqLedger.rows) {
    const v = report.rq_verdicts.find((x) => x.rq_id === row.rq_id);
    if (!v) continue;
    const runIds = [lastFull.payload.run_id, ...row.implemented.fail_to_pass.map((p) => p.green_run_id)];
    row.verified = { verdict: v.verdict, run_ids: runIds, confidence: v.confidence };
    row.grill = { alignment: report.code_vs_story.alignment, evidence: v.evidence };
    appendVerdict(ctx.ledger, {
      station: "p5",
      subject_kind: "rq",
      subject_id: row.rq_id,
      verdict: v.verdict,
      run_ids: runIds,
      confidence: v.confidence,
      note: "residual risk accepted by human decision (T5)",
    });
  }
  writeTrustArtifact(ctx, "p5", "rq-ledger", ctx.paths.rqLedger, rqLedger);
  writeDigest(ctx, "p5", {
    station: "p5",
    change_id: ctx.changeId,
    status: "ok",
    decisions: [`T5 residual risk accepted by human; verdicts taken from accepted prove-report`],
    open_items: [],
    risk_flags: report.rq_verdicts.filter((v) => v.verdict !== "pass").map((v) => `${v.rq_id}: ${v.verdict} (accepted)`),
    metrics: { overall_confidence: report.overall_confidence, t5_accepted: true },
  });
  state.t5_accepted = false;
  return { advance: true };
}
