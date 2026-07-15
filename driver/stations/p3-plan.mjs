// P3 Plan — LLM window (workspace-write in the MAIN tree, the only station
// allowed to write there, and only under openspec/**; the driver checks the
// actual git status afterwards — protected paths hit ⇒ T4).
// Produces the OpenSpec change package by calling the CLI directly (K1, #863)
// and hands back RQ traceability rows for the rq-ledger.
//
// tasks.md grammar (machine-parsed, drives P4 checkpoints):
//   - [ ] T<n>[.<m>] [test|impl|spec|chore] <text>
// Test-first ordering gives P4 its FAIL→PASS evidence hooks.

import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { recordRun, extractJson } from "../recorder.mjs";
import { readJson, writeJson, atomicWriteFile, ensureDir, e2eEnabledForRun } from "../util.mjs";
import { git, isBuildCacheArtifact } from "../worktree.mjs";
import { matchGlob } from "../worktree.mjs";
import { decideTrack } from "../risk.mjs";
import { saveState } from "../context.mjs";
import { renderApprovalBrief } from "../render.mjs";
import { projectSpecAndImpact } from "../project.mjs";
import { acceptArtifact, appendVerdict, pauseRun, runWindow, tamperPause, writeDigest, writeTrustArtifact } from "./common.mjs";

// Task grammar lives in driver/tasks.mjs (B1: gates parse tasks too, without
// the station dependency chain). Imported for local use AND re-exported for
// existing importers — a bare `export ... from` would not bind locally.
import { TASK_RX, parseTasks, e2eOnlyTestTasks } from "../tasks.mjs";
export { TASK_RX, parseTasks };

export async function run(ctx, state) {
  // L-gate resume: the standing approval pauses at the END of P3 (package
  // already built, validated, accepted). On resume the machine re-enters P3 —
  // there is nothing left to plan, so advance without re-spawning the window
  // (a re-spawn would consume the next queued window and write outside
  // openspec). Deferral re-plans pause BEFORE accept, so they are unaffected.
  if (state.p3_lgate_pending) {
    state.p3_lgate_pending = false;
    saveState(ctx, state);
    return { advance: true };
  }

  const systemSpec = readJson(ctx.paths.systemSpec);
  const impactMap = readJson(ctx.paths.impactMap);
  const changeDir = join("openspec", "changes", ctx.changeId);

  // S-track slim profile (blueprint §4): proposal + tasks + deltas, design.md
  // skipped — ceremony reduction is a different artifact graph, not a skipped
  // station.
  const slim = state.track === "S";
  const packageFiles = slim
    ? `proposal.md, tasks.md, specs/<capability>/spec.md deltas — S-track slim profile: do NOT create design.md`
    : `proposal.md, design.md, tasks.md, specs/<capability>/spec.md deltas`;

  // P2: when e2e is OFF for THIS run, tell the planner not to author e2e coverage.
  // Otherwise P3 plans a Playwright task, P4 writes the spec, and P5 never runs it
  // → a committed spec that bit-rots and gives false confidence. Coverage is not
  // lost: e2e never gates and the fast suite carries every FAIL→PASS leg anyway.
  const e2eOffThisRun = !e2eEnabledForRun(state, ctx.policy);

  const { res, json, problems } = await runWindow(ctx, state, {
    station: "p3",
    label: `p3-plan-a${state.station_attempt}`,
    briefName: "plan",
    files: [
      // B3 D1: lean projection (spec ⋈ impact), not the raw full JSON — the
      // digest-handoff principle (§7). Full artifacts remain readable on disk.
      { label: "spec-impact-digest.md", content: projectSpecAndImpact(systemSpec, impactMap) },
    ],
    sections: [],
    directive: [
      `change_id: ${ctx.changeId}`,
      `track: ${state.track}`,
      `Create the OpenSpec change package at ${changeDir}/ (${packageFiles}).`,
      "Use the openspec CLI directly; the OpenSpec conventions (workspace layout, delta format, task grammar) are in your brief. Validate with: openspec validate " + ctx.changeId + " --strict --no-interactive",
      "tasks.md MUST use the task grammar from your brief, ordered test-first.",
      ...(e2eOffThisRun
        ? [
            "e2e is OFF for this run: do NOT author Playwright / e2e-only tasks or specs. Cover EVERY requirement — including visual / responsive / mobile — with a jest/vitest FAIL→PASS leg in the fast suite (see the project-conventions rule on responsive tests). Writing an e2e spec that will not run only produces dead, bit-rotting test code.",
          ]
        : []),
      "The spec-impact-digest above is your plan basis; the full system-spec.json and impact-map.json are on disk under one-n-workflow/evidence/" + ctx.changeId + "/artifacts/ if you need a field it omits.",
      "Write ONLY under openspec/ — the driver diffs the tree afterwards.",
      "Finish with the plan-handoff JSON (your output schema).",
    ].join("\n"),
    schemaFile: "plan-handoff.schema.json",
    sandbox: "workspace-write",
    cwd: ctx.repoRoot,
  });

  // Main-tree write guard — runs regardless of handoff quality.
  const status = git(ctx.repoRoot, "status", "--porcelain")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      let p = l.slice(3).trim();
      if (p.includes(" -> ")) p = p.split(" -> ")[1];
      if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
      return p;
    })
    .filter((p) => !p.startsWith("one-n-workflow/evidence/"))
    // The P0 baseline ran the suite in the MAIN tree; an incremental tsc may have
    // left a *.tsbuildinfo stray. It is build cache, not a P3-window write — drop
    // it so it can't false-trip this "openspec-only" guard (a fresh clean tree at
    // start means any other non-openspec path here really did come from P3).
    .filter((p) => !isBuildCacheArtifact(p));
  const tamper = status.filter((p) => (ctx.policy.protected_globs ?? []).some((g) => matchGlob(p, g)) && !matchGlob(p, "openspec/changes/**"));
  if (tamper.length) {
    return tamperPause(ctx, state, "P3 window wrote protected paths in the main tree", tamper);
  }
  const outside = status.filter((p) => !(ctx.policy.p3_allow_globs ?? ["openspec/**"]).some((g) => matchGlob(p, g)));
  if (outside.length) {
    // Clean tree was required at start, so anything outside openspec/** came
    // from this window: revert tracked, drop untracked.
    for (const p of outside) {
      try {
        git(ctx.repoRoot, "checkout", "--", p);
      } catch {
        try {
          git(ctx.repoRoot, "clean", "-f", "--", p);
        } catch {
          // leave it; surfaced below
        }
      }
    }
    return { stationFail: `plan window wrote outside openspec/**: ${outside.join(", ")} (reverted)` };
  }

  if (!json) {
    return { stationFail: `plan window produced no schema-valid handoff: ${problems.join("; ")}` };
  }

  // openspec validate --strict via recorder (defensive JSON parse, §9)
  const validateRun = recordRun(ctx.ledger, ctx.evidenceDir, {
    station: "p3",
    label: "openspec-validate-strict",
    argv: ["openspec", "validate", ctx.changeId, "--strict", "--json", "--no-interactive"],
    cwd: ctx.repoRoot,
    timeoutMs: 60000,
  });
  const validateJson = extractJson(validateRun.stdout) ?? {};
  if (!validateRun.ok) {
    appendVerdict(ctx.ledger, {
      station: "p3",
      subject_kind: "station",
      subject_id: "openspec-validate",
      verdict: "fail",
      run_ids: [validateRun.run_id],
    });
    return { stationFail: `openspec validate --strict failed (run ${validateRun.run_id}): ${validateRun.output_tail.split("\n").slice(-8).join(" | ")}` };
  }

  // Package shape + RQ closure (driver-side, deterministic; track-aware)
  const issues = [];
  const absChangeDir = join(ctx.repoRoot, changeDir);
  const required = slim ? ["proposal.md", "tasks.md"] : ["proposal.md", "tasks.md", "design.md"];
  for (const f of required) {
    if (!existsSync(join(absChangeDir, f))) issues.push(`missing ${changeDir}/${f}`);
  }
  let tasks = [];
  const tasksPath = join(absChangeDir, "tasks.md");
  if (existsSync(tasksPath)) {
    tasks = parseTasks(readFileSync(tasksPath, "utf8"));
    if (!tasks.length) issues.push("tasks.md has no lines matching the task grammar");
    const ids = new Set(tasks.map((t) => t.id));
    if (ids.size !== tasks.length) issues.push("duplicate task ids in tasks.md");
    for (const row of json.rq_rows) {
      for (const tid of row.task_ids) {
        if (!ids.has(tid)) issues.push(`${row.rq_id} references unknown task ${tid}`);
      }
    }
  }
  const specRqs = new Set(readJson(ctx.paths.systemSpec).rqs.map((r) => r.rq_id));
  const planned = new Set(json.rq_rows.map((r) => r.rq_id));
  const deferred = new Set(json.deferrals.map((d) => d.rq_id));
  for (const rq of specRqs) {
    if (!planned.has(rq) && !deferred.has(rq)) issues.push(`RQ neither planned nor deferred: ${rq}`);
  }
  for (const row of json.rq_rows) {
    for (const df of row.delta_files) {
      if (!existsSync(join(ctx.repoRoot, df))) issues.push(`${row.rq_id}: delta file missing: ${df}`);
    }
  }
  const firstImpl = tasks.findIndex((t) => t.tag === "impl");
  const firstTest = tasks.findIndex((t) => t.tag === "test");
  const testFirst = firstTest !== -1 && (firstImpl === -1 || firstTest < firstImpl);
  if (issues.length) {
    return { stationFail: `plan rejected by driver checks: ${issues.join("; ")}` };
  }

  appendVerdict(ctx.ledger, {
    station: "p3",
    subject_kind: "station",
    subject_id: "openspec-validate",
    verdict: "pass",
    run_ids: [validateRun.run_id],
    note: JSON.stringify(validateJson).slice(0, 200),
  });

  // Deferrals demand a human decision (structured field only, G5).
  // Re-entry after `onw decide` approve-deferrals carries the decision seq.
  if (json.deferrals.length && !state.p3_deferral_approved_seq) {
    return pauseRun(ctx, state, {
      trigger: "T3",
      kind: "deferral-signoff",
      reason: `plan defers ${json.deferrals.length} RQ(s) — deferral needs human sign-off`,
      details: json.deferrals.map((d) => `${d.rq_id}: ${d.reason}`),
      data: { deferrals: json.deferrals },
      options: [
        { id: "approve-deferrals", label: "accept the deferrals as scoped" },
        { id: "abort", label: "abort; replan with full scope" },
      ],
    });
  }

  // Merge plan into rq-ledger
  const rqLedger = readJson(ctx.paths.rqLedger);
  for (const row of rqLedger.rows) {
    const planRow = json.rq_rows.find((r) => r.rq_id === row.rq_id);
    if (planRow) {
      row.openspec_refs = planRow.openspec_refs;
      row.plan = { delta_files: planRow.delta_files, task_ids: planRow.task_ids, test_refs: planRow.test_refs };
      // spec_only: an RQ whose planned tasks are ALL [spec]/[chore] (no [test],
      // no [impl]) is non-behavioral by construction (e.g. "update api-contract.md")
      // and cannot produce a FAIL→PASS pair. Driver-computed here from the REAL
      // tasks.md tags (task_ids were already validated to resolve, above), not an
      // agent-declared label — so the M/L FAIL→PASS mandate can exempt it without
      // opening a hole: any [test]/[impl] task ⇒ behavioral ⇒ pair still required.
      // (Pilot finding: a doc-only RQ permanently stalled P5 with no recourse.)
      const planTasks = tasks.filter((t) => planRow.task_ids.includes(t.id));
      row.spec_only = planTasks.length > 0 && !planTasks.some((t) => t.tag === "test" || t.tag === "impl");
    }
    const deferral = json.deferrals.find((d) => d.rq_id === row.rq_id);
    if (deferral) {
      row.deferral = { reason: deferral.reason, decision_event_seq: state.p3_deferral_approved_seq ?? null };
    }
  }
  writeTrustArtifact(ctx, "p3", "rq-ledger", ctx.paths.rqLedger, rqLedger);
  state.p3_deferral_approved_seq = null;

  acceptArtifact(ctx, {
    station: "p3",
    artifact: "plan-handoff",
    path: changeDir,
    value: json,
    usage: res.usage,
    windowLog: join(ctx.paths.windowsDir, `p3-plan-a${state.station_attempt}.log`),
  });

  // B2 (grill #5): package-size re-judgement — the second of the THREE track
  // judgement points (blueprint §4: P2 初判 → P3 規模復判 → P4 終判). The
  // package reveals scale the P2 estimate could not; tracks only upgrade, and
  // an upgrade into L lands exactly on the standing gate just below.
  const deltaCount = new Set(json.rq_rows.flatMap((r) => r.delta_files)).size;
  const risk = decideTrack({
    impactMap,
    policy: ctx.policy,
    currentTrack: state.track,
    packageFacts: { tasks: tasks.length, delta_files: deltaCount },
  });
  writeTrustArtifact(ctx, "p3", "risk", ctx.paths.risk, risk);
  ctx.ledger.append("risk", { station: "p3", inputs: risk.inputs, score: risk.score, computed_track: risk.computed_track });
  if (risk.track !== state.track) {
    ctx.ledger.append("track", { track: risk.track, forced: false, stage: "p3-package" });
    state.track = risk.track;
    saveState(ctx, state);
  }

  // A [test] task that covers its requirement with e2e ONLY (no unit/vitest leg)
  // cannot supply an L-track FAIL→PASS red leg (see e2eOnlyTestTasks). Surface it
  // here — digest risk_flags render into the L-track approval brief — so the gap is
  // visible at the plan gate, BEFORE the build is spent, instead of only failing P5
  // after the fact.
  const weakLegFlags = e2eOnlyTestTasks(tasks).map(
    (t) => `${t.id} is e2e-only — e2e never gates and never runs in the fast-suite, so this requirement will lack an L-track FAIL→PASS leg; plan a vitest test for it`,
  );

  writeDigest(ctx, "p3", {
    station: "p3",
    change_id: ctx.changeId,
    status: "ok",
    decisions: [
      `OpenSpec package validated --strict (run ${validateRun.run_id})`,
      `${tasks.length} tasks, test-first=${testFirst}`,
      `track after package re-judge: ${state.track} (score ${risk.score})`,
    ],
    open_items: [],
    risk_flags: [
      ...(testFirst ? [] : ["tasks are not test-first — FAIL→PASS evidence will be weak"]),
      ...weakLegFlags,
    ],
    metrics: { tasks: tasks.length, deltas: json.rq_rows.flatMap((r) => r.delta_files).length },
  });

  // L-track: the single standing human gate sits here (post-plan, pre-build).
  // The package re-judge above may have JUST upgraded the track into L — this
  // is the highest-leverage point: full plan visible, nothing irreversible yet.
  if (state.track === "L") {
    ensureDir(ctx.paths.reportsDir);
    const reason = "L-track standing approval point: review the plan before construction starts";
    atomicWriteFile(ctx.paths.approvalBrief, renderApprovalBrief(ctx, state, { reason }));
    state.p3_lgate_pending = true; // resume after approval advances, never re-plans
    saveState(ctx, state);
    return pauseRun(ctx, state, {
      trigger: "T2",
      kind: "l-gate",
      reason,
      details: ["approval brief rendered (see report path)", `brief: ${ctx.paths.approvalBrief}`],
      data: { approval_brief: ctx.paths.approvalBrief },
      options: [
        { id: "approve", label: "approve the package; proceed to P4" },
        { id: "abort", label: "abort the run" },
      ],
    });
  }

  return { advance: true };
}
