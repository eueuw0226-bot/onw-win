// P6 Land — pure driver, no LLM window (blueprint §3).
// Merge worktree → final full suite on the MAIN tree (last PASS→PASS leg) →
// openspec archive --yes (K13) → re-pin specs baseline → metrics.json →
// land-report.md → land event seals the chain. Idempotent across kill/resume
// via state.p6 progress flags.

import { join } from "node:path";
import { readdirSync } from "node:fs";
import { recordRun, extractJson } from "../recorder.mjs";
import { atomicWriteFile, ensureDir, isDir, treeHash, writeJson } from "../util.mjs";
import { diffShaVsBase, diffVsBase, git, mergeChangeBranch, removeWorktree, uncommittedFiles } from "../worktree.mjs";
import { assembleMetrics } from "../metrics.mjs";
import { renderLandReport } from "../render.mjs";
import { saveState } from "../context.mjs";
import { loadPack, runBattery, renderBattery } from "../gates/index.mjs";
import { appendVerdict, assertPinFresh, pauseRun, tamperPause, writeDigest } from "./common.mjs";

export async function run(ctx, state) {
  const test = ctx.policy.project.test;
  const wt = state.worktree;
  const diff = diffVsBase(wt.path, wt.base_sha);

  // --- pre-merge hardening (B1) — all BEFORE the irreversible step ---------
  if (!state.p6.merge_commit) {
    // 1) full gate battery over the evidence as it stands: the same code a
    //    human auditor runs offline (`onw audit`) must pass before we land.
    assertPinFresh(ctx); // B2 (grill #2): literally "before every gate execution"
    const pack = loadPack(ctx, { mode: "live", station: "p6" });
    const battery = runBattery(pack);
    if (!battery.ok) {
      return tamperPause(
        ctx,
        state,
        `pre-land self-audit failed: ${battery.failed_gates.join(", ")}`,
        renderBattery(battery).split("\n").slice(0, 20),
      );
    }

    // 2) the worktree must be fully committed — uncommitted dirt at P6 means
    //    changes no checkpoint commit attributes.
    const dirt = uncommittedFiles(wt.path);
    if (dirt.length) {
      return tamperPause(
        ctx,
        state,
        "worktree has uncommitted changes at P6 — every change must be a driver-attributed commit",
        dirt.map((f) => `${f.status} ${f.path}`).slice(0, 15),
      );
    }

    // 3) prove-what-you-land: the diff being merged must be byte-identical to
    //    the diff P5 judged (claim kind "proven_diff").
    const provenClaim = ctx.ledger
      .byType("claim")
      .filter((e) => e.payload.kind === "proven_diff")
      .pop();
    const landingDiff = diffShaVsBase(wt.path, wt.base_sha);
    if (!provenClaim) {
      return tamperPause(ctx, state, "no proven_diff claim from P5 — refusing to merge an unjudged diff");
    }
    if (provenClaim.payload.diff_sha256 !== landingDiff.diff_sha256) {
      return tamperPause(ctx, state, "diff drifted after P5 judged it (post-prove drift)", [
        `judged: ${provenClaim.payload.diff_sha256} (seq ${provenClaim.seq})`,
        `now:    ${landingDiff.diff_sha256}`,
      ]);
    }
    state.p6.proven_diff_sha256 = landingDiff.diff_sha256;
    saveState(ctx, state);
  }

  // --- merge (idempotent) -------------------------------------------------
  if (!state.p6.merge_commit) {
    try {
      // message deliberately distinct from the post-land station commit
      // (B0 backlog #2: the two were indistinguishable in history)
      const mergeSha = mergeChangeBranch(
        ctx.repoRoot,
        ctx.changeId,
        `onw(p6): merge change/${ctx.changeId} — proven ${state.p6.proven_diff_sha256.slice(0, 12)}`,
      );
      state.p6.merge_commit = mergeSha;
      saveState(ctx, state);
    } catch (err) {
      try {
        git(ctx.repoRoot, "merge", "--abort");
      } catch {
        // no merge in progress
      }
      return pauseRun(ctx, state, {
        trigger: "T1",
        kind: "merge-conflict",
        reason: "merge of the change branch conflicted — human resolution needed",
        details: String(err).split("\n").slice(0, 15),
        options: [
          { id: "retry", label: "retry the merge (after resolving manually)" },
          { id: "abort", label: "abort; worktree kept for inspection" },
        ],
      });
    }
  }

  // --- final full suite on the merged MAIN tree ---------------------------
  if (!state.p6.final_run_id) {
    const fin = recordRun(ctx.ledger, ctx.evidenceDir, {
      station: "p6",
      label: "p6-final-fullsuite-main",
      argv: test.argv,
      cwd: ctx.repoRoot,
      timeoutMs: test.timeout_ms,
    });
    if (!fin.ok) {
      appendVerdict(ctx.ledger, {
        station: "p6",
        subject_kind: "station",
        subject_id: "p6-final",
        verdict: "fail",
        run_ids: [fin.run_id],
      });
      return pauseRun(ctx, state, {
        trigger: "T1",
        kind: "final-suite-red",
        reason: `post-merge full suite RED on the main tree (run ${fin.run_id}) — merge kept, human decides`,
        details: fin.output_tail.split("\n").slice(-20),
        options: [
          { id: "retry", label: "re-run the suite (after manual fix)" },
          { id: "abort", label: "abort (merge commit remains; revert manually if desired)" },
        ],
      });
    }
    appendVerdict(ctx.ledger, {
      station: "p6",
      subject_kind: "station",
      subject_id: "p6-final",
      verdict: "pass",
      run_ids: [fin.run_id],
      note: `PASS→PASS vs baseline ${state.baseline.run_id}`,
    });
    state.p6.final_run_id = fin.run_id;
    saveState(ctx, state);
  }

  // --- openspec archive (idempotent) ---------------------------------------
  if (!state.p6.archived) {
    const arc = recordRun(ctx.ledger, ctx.evidenceDir, {
      station: "p6",
      label: "openspec-archive",
      argv: ["openspec", "archive", ctx.changeId, "--yes"],
      cwd: ctx.repoRoot,
      timeoutMs: 60000,
    });
    if (!arc.ok) {
      return pauseRun(ctx, state, {
        trigger: "T1",
        kind: "archive-failed",
        reason: `openspec archive failed (run ${arc.run_id})`,
        details: arc.output_tail.split("\n").slice(-15),
        options: [
          { id: "retry", label: "retry archive" },
          { id: "abort", label: "abort; archive manually later" },
        ],
      });
    }
    // defensive confirmation: the change should no longer be active
    const list = recordRun(ctx.ledger, ctx.evidenceDir, {
      station: "p6",
      label: "openspec-list",
      argv: ["openspec", "list", "--json"],
      cwd: ctx.repoRoot,
      timeoutMs: 30000,
    });
    const listJson = extractJson(list.stdout);
    const stillActive = Array.isArray(listJson)
      ? listJson.some((c) => (c.id ?? c.name) === ctx.changeId)
      : Array.isArray(listJson?.changes)
        ? listJson.changes.some((c) => (c.id ?? c.name) === ctx.changeId)
        : false;
    if (stillActive) {
      return pauseRun(ctx, state, {
        trigger: "T1",
        kind: "archive-failed",
        reason: "archive reported success but the change is still listed active",
        options: [
          { id: "retry", label: "retry archive" },
          { id: "abort", label: "abort; inspect openspec state manually" },
        ],
      });
    }
    state.p6.archived = true;
    saveState(ctx, state);
  }

  // --- baseline truth rolls forward (B3 D4) --------------------------------
  // blueprint §3 P6: 本次 delta 併入基線真相，下次變更的 P0/P1/P2 以此為準. P1 and P2
  // inject specs/spec-index.md + specs/spec-freeze/freeze-scope-latest.json as
  // brownfield baseline context, so a never-regenerated stub silently feeds
  // every later change a stale baseline. The old code only flipped a cosmetic
  // state.p6.freeze_updated flag — it claimed a freeze it never performed.
  // Idempotent across resume via state.p6.spec_index.
  if (!state.p6.spec_index) {
    // ONW2 owns specs/onw-baseline/ ONLY — never specs/spec-index.md or
    // specs/spec-freeze/, which on a 0-1-pipeline output hold the
    // spec-freeze-governor's BRD requirements registry. Writing there clobbered
    // it (B3 pilot: hc-4 overwrote a 547-row REQ freeze with a land stub). (B3 pilot fix)
    const baselineDir = join(ctx.repoRoot, "specs", "onw-baseline");
    const capabilities = listCapabilities(ctx.repoRoot);
    writeSpecIndex(baselineDir, ctx, state, capabilities);
    writeSpecFreeze(baselineDir, ctx, state, capabilities);
    // re-pin AFTER writing both files so the pin covers the fresh baseline
    const specsPin = isDir(baselineDir) ? treeHash(baselineDir) : null;
    if (specsPin) ctx.ledger.append("pin", { scope: "specs-baseline-post-land", ...specsPin });
    state.p6.spec_index = {
      capabilities: capabilities.length,
      capability_ids: capabilities,
      specs_tree_hash: specsPin?.tree_hash ?? null,
    };
    saveState(ctx, state);
  }

  // --- metrics + land report + land event ----------------------------------
  const landEvent = ctx.ledger.append("land", {
    merge_commit: state.p6.merge_commit,
    final_run_id: state.p6.final_run_id,
    archived: state.p6.archived,
    specs_tree_hash: state.p6.spec_index?.specs_tree_hash ?? null,
    spec_index_capabilities: state.p6.spec_index?.capabilities ?? 0,
    proven_diff_sha256: state.p6.proven_diff_sha256 ?? null,
    diff_files: diff.files.length,
    diff_lines: diff.insertions + diff.deletions,
  });

  writeDigest(ctx, "p6", {
    station: "p6",
    change_id: ctx.changeId,
    status: "ok",
    decisions: [
      `merged ${state.p6.merge_commit.slice(0, 10)}; final suite ${state.p6.final_run_id} green; archived`,
      `spec-index regenerated: ${state.p6.spec_index?.capabilities ?? 0} capabilities frozen as baseline`,
    ],
    open_items: [],
    risk_flags: [],
    metrics: { land_seq: landEvent.seq },
  });

  state.run_status = "landed";
  saveState(ctx, state);

  const metrics = assembleMetrics(ctx, state);
  writeJson(ctx.paths.metrics, metrics);
  atomicWriteFile(
    ctx.paths.landReport,
    renderLandReport(ctx, state, {
      merge_commit: state.p6.merge_commit,
      final_run_id: state.p6.final_run_id,
      archived: state.p6.archived,
      diff,
    }),
  );

  removeWorktree(ctx.repoRoot, ctx.changeId, {
    deleteBranch: true,
    nodeModules: ctx.policy.worktree_provision?.node_modules ?? [],
  });
  state.worktree = null;
  saveState(ctx, state);

  return { landed: true };
}

// --- D4 baseline-truth helpers ----------------------------------------------

// Current capability surface = the directories under openspec/specs/ (OpenSpec's
// canonical post-archive location). Filesystem readdir, not the CLI: `openspec
// list --specs --json` emits a human "No specs found." line (not JSON) on the
// empty case, and listing capability directories is not parsing OpenSpec MD
// (§9's "直呼 CLI" governs operations like archive, which we still do). Sorted
// for deterministic, reproducible output.
function listCapabilities(repoRoot) {
  const specsRoot = join(repoRoot, "openspec", "specs");
  if (!isDir(specsRoot)) return [];
  return readdirSync(specsRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

function writeSpecIndex(baselineDir, ctx, state, capabilities) {
  ensureDir(baselineDir);
  const lines = [
    "# Spec index — baseline truth (generated by ONW2 driver; do not hand-edit)",
    "",
    "<!-- Regenerated at every P6 land. Source of truth: openspec/specs/ (OpenSpec",
    "     canonical capabilities). The next change's P0 probes this file; P1 and P2",
    "     inject it as brownfield baseline context (blueprint §3 P6). -->",
    "",
    `last landed change: ${ctx.changeId}`,
    `merge: ${state.p6.merge_commit.slice(0, 12)}    final suite: ${state.p6.final_run_id}`,
    "",
    "## Capabilities",
    "",
  ];
  if (capabilities.length === 0) {
    lines.push("_(none — brownfield baseline thin; no OpenSpec capabilities yet)_");
  } else {
    for (const cap of capabilities) lines.push(`- \`${cap}\` — openspec/specs/${cap}/spec.md`);
  }
  atomicWriteFile(join(baselineDir, "spec-index.md"), `${lines.join("\n")}\n`);
}

// The durable freeze record P1 reads. Content is deterministic (no wall-clock):
// the authoritative specs tree-hash is the ledger pin (scope
// specs-baseline-post-land), computed after this file is written; embedding it
// here would be self-referential since the file lives inside the hashed dir.
function writeSpecFreeze(baselineDir, ctx, state, capabilities) {
  ensureDir(baselineDir);
  writeJson(join(baselineDir, "freeze-scope-latest.json"), {
    frozen_at_change: ctx.changeId,
    merge_commit: state.p6.merge_commit,
    final_run_id: state.p6.final_run_id,
    proven_diff_sha256: state.p6.proven_diff_sha256 ?? null,
    capabilities,
    authoritative_hash: "ledger pin scope=specs-baseline-post-land",
  });
}
