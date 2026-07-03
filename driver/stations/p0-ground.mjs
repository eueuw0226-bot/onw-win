// P0 Ground — pure driver, no LLM window (blueprint §3).
// Readiness probes, openspec workspace bootstrap, baseline freeze (the
// PASS→PASS reference run), integrity pins.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { recordRun } from "../recorder.mjs";
import { treeHash, writeJson, isDir, readTextOr, FRAMEWORK_PIN_EXCLUDE } from "../util.mjs";
import { git } from "../worktree.mjs";
import { saveState } from "../context.mjs";
import { CURRENT_PROTOCOL } from "../gates/pack.mjs";
import { buildCodeGraph, codegraphEnabled, codegraphMode, prepareCodeGraphMcp } from "../codegraph.mjs";
import { acceptArtifact, appendVerdict, pauseRun, writeDigest } from "./common.mjs";

export async function run(ctx, state) {
  // Integrity pins FIRST (ledger's opening events, blueprint §6.4): freeze the
  // framework (gates/policy/schemas/briefs) and the specs baseline before any
  // gate executes. Idempotent across resume: pin once per scope.
  if (!ctx.ledger.byType("pin").some((e) => e.payload.scope === "one-n-workflow")) {
    const owPin = treeHash(ctx.owRoot, { exclude: FRAMEWORK_PIN_EXCLUDE });
    // protocol marks what this evidence can be audited FOR (gates skip checks
    // the evidence's era cannot satisfy — explicitly, never silently)
    ctx.ledger.append("pin", { scope: "one-n-workflow", protocol: CURRENT_PROTOCOL, ...owPin });
    const specsDir = join(ctx.repoRoot, "specs");
    if (isDir(specsDir)) {
      ctx.ledger.append("pin", { scope: "specs-baseline", ...treeHash(specsDir) });
    }
  }

  const probes = {
    story_file: existsSync(join(ctx.repoRoot, state.story_path)),
    specs_index: existsSync(join(ctx.repoRoot, "specs", "onw-baseline", "spec-index.md")),
    openspec_workspace: isDir(join(ctx.repoRoot, "openspec")),
    git_clean_checked_at_start: true,
  };

  if (!probes.story_file) {
    return pauseRun(ctx, state, {
      trigger: "T3",
      kind: "readiness-gap",
      reason: `story file not found: ${state.story_path}`,
      options: [{ id: "abort", label: "abort; restart with a valid --story path" }],
    });
  }

  // B2 window-plan prejudge — machine facts only (story size). "merged" is the
  // S-economy topology (blueprint §3 P1: 小變更時 P1+P2 併一窗, §4: S = 4 窗);
  // the real track still locks at P2 from the impact map and only upgrades.
  // A forced track means topology experiments are off ⇒ split.
  if (!state.window_plan) {
    const storyLines = readTextOr(join(ctx.repoRoot, state.story_path), "").split("\n").length;
    const cap = ctx.policy.tracks?.prejudge?.s_max_story_lines ?? 0;
    state.window_plan = cap > 0 && storyLines <= cap && !ctx.policy.tracks?.forced ? "merged" : "split";
    ctx.ledger.append("claim", {
      station: "p0",
      kind: "window_plan",
      by: "driver",
      plan: state.window_plan,
      story_lines: storyLines,
      s_max_story_lines: cap,
    });
    saveState(ctx, state);
  }

  // openspec workspace bootstrap (driver-run, recorded)
  let openspecInit = null;
  if (!probes.openspec_workspace) {
    const initRun = recordRun(ctx.ledger, ctx.evidenceDir, {
      station: "p0",
      label: "openspec-init",
      argv: ["openspec", "init", "--tools", "none", "--force", "."],
      cwd: ctx.repoRoot,
      timeoutMs: 120000,
    });
    openspecInit = initRun.run_id;
    if (!initRun.ok || !isDir(join(ctx.repoRoot, "openspec"))) {
      return pauseRun(ctx, state, {
        trigger: "T3",
        kind: "readiness-gap",
        reason: "openspec init failed — readiness gap the driver cannot self-heal",
        evidence: [`run ${initRun.run_id} exit ${initRun.exit_code}`],
        details: initRun.output_tail.split("\n").slice(-15),
        options: [{ id: "abort", label: "abort; fix openspec CLI installation manually" }],
      });
    }
    probes.openspec_workspace = true;
  }

  // Baseline freeze: recorder runs the full suite — the PASS half of the
  // PASS→PASS invariant every later full-suite run is compared against.
  const test = ctx.policy.project.test;
  const baseline = recordRun(ctx.ledger, ctx.evidenceDir, {
    station: "p0",
    label: "baseline-fullsuite",
    argv: test.argv,
    cwd: ctx.repoRoot,
    timeoutMs: test.timeout_ms,
  });
  if (!baseline.ok) {
    appendVerdict(ctx.ledger, {
      station: "p0",
      subject_kind: "station",
      subject_id: "baseline",
      verdict: "fail",
      run_ids: [baseline.run_id],
      note: "red baseline — brownfield change on a red base is unsafe",
    });
    return pauseRun(ctx, state, {
      trigger: "T1",
      kind: "red-baseline",
      reason: "baseline test suite is RED — fix the base or explicitly accept the red baseline",
      evidence: [`run ${baseline.run_id} exit ${baseline.exit_code} (${baseline.log_path})`],
      details: baseline.output_tail.split("\n").slice(-20),
      options: [
        { id: "retry", label: "re-run the baseline (after fixing the base manually)" },
        { id: "abort", label: "abort the run" },
      ],
    });
  }
  appendVerdict(ctx.ledger, {
    station: "p0",
    subject_kind: "station",
    subject_id: "baseline",
    verdict: "pass",
    run_ids: [baseline.run_id],
  });

  state.baseline = {
    run_id: baseline.run_id,
    head_sha: git(ctx.repoRoot, "rev-parse", "HEAD").trim(),
  };

  // Code graph is advisory. decoded_json builds ONW's compact graph artifact;
  // mcp_native prepares CodeGraph's local DB and later exposes its MCP tools to
  // impact-discovery windows without injecting graph content into prompts.
  let codeGraph = null;
  if (codegraphEnabled(ctx)) {
    const mode = codegraphMode(ctx);
    if (mode === "mcp_native") {
      const ready = ctx.ledger.byType("claim").some((e) => e.payload.kind === "codegraph_mcp_ready");
      if (ready) {
        codeGraph = { status: "already-prepared", mode };
      } else {
        const r = prepareCodeGraphMcp(ctx, { station: "p0", repoRoot: ctx.repoRoot });
        if (r.ok) {
          ctx.ledger.append("claim", {
            station: "p0",
            kind: "codegraph_mcp_ready",
            mode,
            action: r.action,
            cache_dir: r.cacheDir,
            run_ids: [r.statusRun?.run_id, r.initRun?.run_id, r.syncRun?.run_id].filter(Boolean),
          });
          codeGraph = { status: "ok", mode, action: r.action, cache_dir: r.cacheDir, status_run: r.statusRun?.run_id ?? null, init_run: r.initRun?.run_id ?? null, sync_run: r.syncRun?.run_id ?? null };
        } else {
          codeGraph = { status: "degraded", mode, stage: r.stage, cache_dir: r.cacheDir, run: (r.syncRun ?? r.initRun ?? r.statusRun)?.run_id ?? null };
        }
      }
    } else {
      const built = ctx.ledger.byType("artifact_accept").some((e) => e.payload.artifact === "code-graph");
      if (built) {
        codeGraph = { status: "already-built", mode };
      } else {
        const outScip = join(ctx.paths.artifactsDir, "index.scip");
        const r = buildCodeGraph(ctx, { station: "p0", repoRoot: ctx.repoRoot, outScip, outJson: ctx.paths.codeGraph });
        if (r.ok) {
          acceptArtifact(ctx, { station: "p0", artifact: "code-graph", path: ctx.paths.codeGraph, value: r.graph });
          codeGraph = { status: "ok", mode, stats: r.graph.stats, index_run: r.indexRun.run_id, decode_run: r.decodeRun.run_id };
        } else {
          codeGraph = { status: "degraded", mode, stage: r.stage, run: (r.decodeRun ?? r.indexRun)?.run_id ?? null };
        }
      }
    }
  }
  writeJson(ctx.paths.preflight, {
    change_id: ctx.changeId,
    probes,
    openspec_init_run: openspecInit,
    baseline: state.baseline,
    code_graph: codeGraph,
    generated_by: "driver",
  });

  writeDigest(ctx, "p0", {
    station: "p0",
    change_id: ctx.changeId,
    status: "ok",
    decisions: [
      probes.openspec_workspace ? "openspec workspace ready" : "openspec workspace MISSING",
      `baseline frozen green (run ${baseline.run_id})`,
      ...(codeGraph?.status === "ok"
        ? [
            codeGraph.mode === "mcp_native"
              ? `code-graph: CodeGraph MCP ready (${codeGraph.action}; cache ${codeGraph.cache_dir})`
              : `code-graph: ${codeGraph.stats.symbols} symbols, ${codeGraph.stats.references} refs (index run ${codeGraph.index_run})`,
          ]
        : []),
    ],
    open_items: [],
    risk_flags: [
      ...(probes.specs_index ? [] : ["no specs/onw-baseline/spec-index.md — brownfield baseline thin"]),
      ...(codeGraph?.status === "degraded" ? [`code-graph degraded at ${codeGraph.stage} (advisory; run continued)`] : []),
    ],
    metrics: {
      baseline_duration_ms: baseline.duration_ms,
      ...(codeGraph?.status === "ok" && codeGraph.mode === "mcp_native" ? { code_graph_mode: "mcp_native" } : {}),
      ...(codeGraph?.status === "ok" && codeGraph.mode !== "mcp_native" ? { code_graph_symbols: codeGraph.stats.symbols, code_graph_refs: codeGraph.stats.references } : {}),
    },
  });

  return { advance: true };
}
