// ONW2 per-change context: canonical paths, policy, ledger, run-state IO.

import { join } from "node:path";
import { existsSync } from "node:fs";
import { Ledger } from "./ledger.mjs";
import { ensureDir, loadOrCreateKey, loadKeyIfPresent, nowIso, readJson, writeJson } from "./util.mjs";

export const STATIONS = ["p0", "p1", "p2", "p3", "p4", "p5", "p6"];

export function loadCtx(repoRoot, changeId, { createKey = true } = {}) {
  const owRoot = join(repoRoot, "one-n-workflow");
  const evidenceDir = join(owRoot, "evidence", changeId);
  const policyPath = join(owRoot, "policy.json");
  const policy = readJson(policyPath);
  // Resolve {ow}/{repo} placeholders in the project test argv(s) to absolute
  // paths — so policy.project.test can point at a framework-shipped wrapper
  // (e.g. "{ow}/tools/fast-test/run.mjs") that runs from ANY cwd (the worktree
  // at P4/P5, the main tree at P0/P6). This mirrors codegraph's {ow} convention
  // (codegraph.mjs) but is applied once here so every station's `test.argv`
  // consumer gets the resolved form. In-memory only: the on-disk policy keeps
  // the raw placeholder, so the P0 tree-hash pin is unaffected.
  const subPlaceholders = (argv) =>
    Array.isArray(argv) ? argv.map((a) => String(a).replaceAll("{ow}", owRoot).replaceAll("{repo}", repoRoot)) : argv;
  if (policy?.project) {
    for (const k of ["test", "test_targeted", "e2e"]) {
      if (policy.project[k]?.argv) policy.project[k].argv = subPlaceholders(policy.project[k].argv);
    }
    // conventions.path is a single path string (not an argv) — resolve {ow}/{repo}
    // so the project-conventions file can live anywhere and load from any cwd.
    if (typeof policy.project.conventions?.path === "string") {
      policy.project.conventions.path = policy.project.conventions.path
        .replaceAll("{ow}", owRoot)
        .replaceAll("{repo}", repoRoot);
    }
  }
  const key = createKey ? loadOrCreateKey(repoRoot, changeId) : loadKeyIfPresent(repoRoot, changeId);
  const ledger = key ? new Ledger(join(evidenceDir, "ledger.jsonl"), key) : null;
  return {
    repoRoot,
    owRoot,
    changeId,
    evidenceDir,
    policy,
    policyPath,
    key,
    ledger,
    schemasDir: join(owRoot, "schemas"),
    briefsDir: join(owRoot, "runtime", "briefs"),
    rolesDir: join(owRoot, "runtime", "roles"),
    paths: {
      ledger: join(evidenceDir, "ledger.jsonl"),
      runState: join(evidenceDir, "run-state.json"),
      preflight: join(evidenceDir, "preflight.json"),
      artifactsDir: join(evidenceDir, "artifacts"),
      systemSpec: join(evidenceDir, "artifacts", "system-spec.json"),
      impactMap: join(evidenceDir, "artifacts", "impact-map.json"),
      codeGraph: join(evidenceDir, "artifacts", "code-graph.json"),
      risk: join(evidenceDir, "artifacts", "risk.json"),
      rqLedger: join(evidenceDir, "artifacts", "rq-ledger.json"),
      explorerReports: join(evidenceDir, "artifacts", "explorer-reports.json"),
      digestsDir: join(evidenceDir, "digests"),
      reportsDir: join(evidenceDir, "reports"),
      windowsDir: join(evidenceDir, "windows"),
      pauseReport: join(evidenceDir, "reports", "pause-report.md"),
      approvalBrief: join(evidenceDir, "reports", "approval-brief.md"),
      landReport: join(evidenceDir, "reports", "land-report.md"),
      metrics: join(evidenceDir, "metrics.json"),
    },
  };
}

export function newRunState(ctx, storyPath) {
  return {
    schema: 2, // B2: windows[] removed — window facts live in ledger events
    change_id: ctx.changeId,
    story_path: storyPath,
    run_status: "running",
    station: "p0",
    station_attempt: 0,
    track: null,
    window_plan: null, // B2 prejudge: "merged" (P1+P2 one window) | "split"
    pause: null,
    answers: [],
    worktree: null,
    build: {
      session_id: null,
      consecutive_red: 0,
      total_red: 0,
      bounces: 0,
      bounce_grants: 0, // A1: human-authorized extra fix rounds — raises the bounce ceiling without lowering `bounces`
      fix_notes: [],
      fix_round: 0,
      pending_reds: [],
      risk_flags: [],
      weak_test_bounced: [], // P4 (L track): [test] ids already bounced once for a green-on-arrival weak leg
      last_feedback: null,
      blocked_count: 0, // consecutive "blocked" reports (B1: distinct from reds; quota ⇒ T3)
      answers_consumed: 0, // how many state.answers the builder has already seen
      approved_protected_paths: [], // B2: protected-path T2 approvals (decide)
      pending_hints: [], // human hints from a T1 build-quota retry (decide reason) → injected into the builder's next window
      last_auto_hint: null, // the auto-diagnosis tried THIS red streak (shown on T1 escalation so the human gives a different root-cause); cleared at the start of each streak
      last_bounce_diagnosed: null, // A2: the `bounces` value already auto-diagnosed at the bounce-quota guard — dedups so re-tripping the guard does not pile up contradictory hints
    },
    baseline: { run_id: null, head_sha: null },
    p6: { merge_commit: null, final_run_id: null, archived: false, spec_index: null },
    created_at: nowIso(),
    updated_at: null,
    ledger_head: { seq: 0, hash: null },
  };
}

export function saveState(ctx, state) {
  state.updated_at = nowIso();
  if (ctx.ledger) state.ledger_head = ctx.ledger.head();
  ensureDir(ctx.evidenceDir);
  writeJson(ctx.paths.runState, state);
}

export function loadState(ctx) {
  if (!existsSync(ctx.paths.runState)) return null;
  return readJson(ctx.paths.runState);
}

// B2 (grill #4): per-window usage used to be duplicated into run-state
// (windows[] — 23 entries blew CR-001's run-state to 272 lines against a
// ≤100-line recovery promise). Protocol 2 made every window a ledger event;
// the ledger is now the single source — metrics/status derive from it.
